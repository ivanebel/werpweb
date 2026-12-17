/**
 * Bulk stock update checks.
 *
 * Run after applying the schema:
 *   npm run test:bulk-stock
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const { parseStockValue, bulkUpdateStock } = require('../src/lib/bulkStock.js');

const suffix = `${Date.now()}`.slice(-8);
const createdIds = [];

async function createProduct(name, stock, cost) {
  const result = await db.query(
    `INSERT INTO products (sku, name, type, unit, stock_qty, cost_price, cost_gross_price)
     VALUES (?, ?, 'finished_good', 'unit', ?, ?, ?)`,
    [`TST-BULK-${suffix}-${createdIds.length + 1}`, name, stock, cost, cost],
  );
  const id = Number(result.insertId);
  createdIds.push(id);
  return id;
}

assert.deepEqual(parseStockValue(''), { blank: true });
assert.deepEqual(parseStockValue('   '), { blank: true });
assert.deepEqual(parseStockValue('12,5'), { value: 12.5 });
assert.deepEqual(parseStockValue('1.234,56'), { value: 1234.56 });
assert.deepEqual(parseStockValue('1,234.56'), { value: 1234.56 });
assert.deepEqual(parseStockValue('0'), { value: 0 });
assert.equal(parseStockValue('-1').error, 'Stock cannot be negative.');
assert.equal(parseStockValue('abc').error, 'Enter a valid stock quantity.');

(async () => {
  await db.initDb();
  const first = await createProduct(`Bulk ${suffix} first`, 5, 10);
  const blank = await createProduct(`Bulk ${suffix} blank`, 7, 20);
  const zero = await createProduct(`Bulk ${suffix} zero`, 3, 30);
  const same = await createProduct(`Bulk ${suffix} same`, 4, 40);

  const invalid = await bulkUpdateStock({
    entries: [
      { productId: first, rawValue: '-2' },
      { productId: zero, rawValue: '99' },
    ],
    userId: null,
  });
  assert.ok(invalid.errors[first]);
  assert.equal(invalid.updatedCount, 0);
  const unchangedRows = await db.query(
    `SELECT id, stock_qty FROM products WHERE id IN (?, ?) ORDER BY id`,
    [first, zero],
  );
  assert.equal(Number(unchangedRows.find((row) => Number(row.id) === first).stock_qty), 5);
  assert.equal(Number(unchangedRows.find((row) => Number(row.id) === zero).stock_qty), 3);

  const result = await bulkUpdateStock({
    entries: [
      { productId: first, rawValue: '12,5' },
      { productId: blank, rawValue: '' },
      { productId: zero, rawValue: '0' },
      { productId: same, rawValue: '4' },
    ],
    userId: null,
    note: 'Bulk stock test',
  });
  assert.deepEqual(result.errors, {});
  assert.equal(result.updatedCount, 2);
  assert.equal(result.unchangedCount, 1);

  const rows = await db.query(
    'SELECT id, stock_qty FROM products WHERE id IN (?, ?, ?, ?) ORDER BY id',
    [first, blank, zero, same],
  );
  const stockById = new Map(rows.map((row) => [Number(row.id), Number(row.stock_qty)]));
  assert.equal(stockById.get(first), 12.5);
  assert.equal(stockById.get(blank), 7);
  assert.equal(stockById.get(zero), 0);
  assert.equal(stockById.get(same), 4);

  const movements = await db.query(
    `SELECT product_id, quantity, movement_type, notes
       FROM stock_movements
      WHERE product_id IN (?, ?, ?, ?)
      ORDER BY id`,
    [first, blank, zero, same],
  );
  assert.equal(movements.length, 2);
  assert.equal(Number(movements.find((row) => Number(row.product_id) === first).quantity), 7.5);
  assert.equal(Number(movements.find((row) => Number(row.product_id) === zero).quantity), -3);
  assert.ok(movements.every((row) => row.movement_type === 'adjustment' && row.notes === 'Bulk stock test'));

  console.log('Bulk stock checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (createdIds.length) {
      await db.query(
        `DELETE FROM stock_movements WHERE product_id IN (${createdIds.map(() => '?').join(',')})`,
        createdIds,
      ).catch(() => {});
      await db.query(
        `DELETE FROM products WHERE id IN (${createdIds.map(() => '?').join(',')})`,
        createdIds,
      ).catch(() => {});
    }
    await db.closeDb().catch(() => {});
  });
