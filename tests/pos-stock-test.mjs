/**
 * Database checks for optional POS sale stock movements.
 *
 * Run against a development database:
 *   npm run test:pos-stock
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const { applyPosSaleStock, reversePosSaleStock } = require('../src/lib/posStock.js');

const suffix = `${Date.now()}`.slice(-8);
const created = { products: [], sales: [], location: null };

async function createProduct({ name, unit, stock, soldByWeight = 0, cost = 10 }) {
  const sku = `TST-POS-${suffix}-${created.products.length + 1}`;
  const result = await db.query(
    `INSERT INTO products (sku, name, unit, sold_by_weight, track_stock, stock_qty, cost_price)
     VALUES (?, ?, ?, ?, 1, ?, ?)`,
    [sku, name, unit, soldByWeight, stock, cost],
  );
  created.products.push(result.insertId);
  return result.insertId;
}

async function createSale({ ticketType = 'Ticket', items }) {
  const location = created.location;
  const result = await db.query(
    `INSERT INTO pos_sales
       (pos_id, ticket_type, ticket_number, sale_date, payment_method, subtotal, tax_total, total)
     VALUES (?, ?, ?, '2026-12-01 10:00:00', 'cash', 0, 0, 0)`,
    [location, ticketType, `TST-${suffix}-${created.sales.length + 1}`],
  );
  created.sales.push(result.insertId);
  for (const item of items) {
    await db.query(
      `INSERT INTO pos_sale_items
         (sale_id, product_id, description, quantity, unit_price, tax_rate, line_total)
       VALUES (?, ?, 'Test item', ?, 10, 21, ?)`,
      [result.insertId, item.productId, item.quantity, item.quantity * 10],
    );
  }
  return result.insertId;
}

async function stockOf(productId) {
  const row = await db.one('SELECT stock_qty FROM products WHERE id = ?', [productId]);
  return Number(row.stock_qty);
}

async function movementsFor(saleId) {
  return db.query(
    `SELECT product_id, movement_type, quantity, reference_type, reference_id, notes
       FROM stock_movements
      WHERE reference_type = 'pos_sale' AND reference_id = ?
      ORDER BY id`,
    [saleId],
  );
}

async function withConn(fn) {
  const conn = await db.getPool().getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (error) {
    await conn.rollback().catch(() => {});
    throw error;
  } finally {
    conn.release();
  }
}

const cleanup = async () => {
  if (created.sales.length) {
    await db.query(
      `DELETE FROM stock_movements
        WHERE reference_type = 'pos_sale'
          AND reference_id IN (${created.sales.map(() => '?').join(',')})`,
      created.sales,
    );
  }
  if (created.products.length) {
    await db.query(
      `DELETE FROM stock_movements WHERE product_id IN (${created.products.map(() => '?').join(',')})`,
      created.products,
    );
  }
  if (created.sales.length) {
    await db.query(`DELETE FROM pos_sales WHERE id IN (${created.sales.map(() => '?').join(',')})`, created.sales);
  }
  if (created.location) await db.query('DELETE FROM pos_locations WHERE id = ?', [created.location]);
  if (created.products.length) {
    await db.query(`DELETE FROM products WHERE id IN (${created.products.map(() => '?').join(',')})`, created.products);
  }
};

(async () => {
  await db.initDb();

  const location = await db.query(
    "INSERT INTO pos_locations (code, name, status) VALUES (?, 'POS stock test', 'active')",
    [`PS-${suffix}`],
  );
  created.location = location.insertId;

  const kg = await createProduct({ name: 'POS stock kg', unit: 'kg', stock: 100, soldByWeight: 1 });
  const units = await createProduct({ name: 'POS stock units', unit: 'unit', stock: 10 });
  const zero = await createProduct({ name: 'POS stock zero', unit: 'unit', stock: 0 });

  const sale = await createSale({
    items: [
      { productId: kg, quantity: 0.5 },
      { productId: units, quantity: 2 },
      { productId: zero, quantity: 1 },
    ],
  });

  const applied = await withConn((conn) => applyPosSaleStock(conn, {
    saleId: sale,
    ticketType: 'Ticket',
    ticketNumber: `TST-${suffix}-1`,
    userId: null,
  }));
  assert.equal(applied.posted, 3);
  assert.equal(applied.zero, 1);
  assert.equal(await stockOf(kg), 99.5);
  assert.equal(await stockOf(units), 8);
  assert.equal(await stockOf(zero), 0);

  const movements = await movementsFor(sale);
  assert.equal(movements.length, 3);
  assert.equal(Number(movements.find((row) => Number(row.product_id) === kg).quantity), -0.5);
  assert.equal(Number(movements.find((row) => Number(row.product_id) === units).quantity), -2);
  const zeroMovement = movements.find((row) => Number(row.product_id) === zero);
  assert.equal(Number(zeroMovement.quantity), 0);
  assert.match(zeroMovement.notes, /no stock available/i);

  // Applying twice must not deduct twice.
  const again = await withConn((conn) => applyPosSaleStock(conn, {
    saleId: sale,
    ticketType: 'Ticket',
    ticketNumber: `TST-${suffix}-1`,
    userId: null,
  }));
  assert.equal(again.skipped, true);
  assert.equal(await stockOf(kg), 99.5);

  // A credit note never changes stock.
  const credit = await createSale({
    ticketType: 'Devolución',
    items: [{ productId: kg, quantity: 1 }],
  });
  const creditResult = await withConn((conn) => applyPosSaleStock(conn, {
    saleId: credit,
    ticketType: 'Devolución',
    ticketNumber: `TST-${suffix}-2`,
    userId: null,
  }));
  assert.equal(creditResult.skipped, true);
  assert.equal(await stockOf(kg), 99.5);
  assert.equal((await movementsFor(credit)).length, 0);

  // Reversing a sale restores the actual posted quantities.
  await withConn((conn) => reversePosSaleStock(conn, {
    saleId: sale,
    ticketNumber: `TST-${suffix}-1`,
    userId: null,
    reason: 'updated',
  }));
  assert.equal(await stockOf(kg), 100);
  assert.equal(await stockOf(units), 10);
  assert.equal(await stockOf(zero), 0);
  const allMovements = await movementsFor(sale);
  assert.equal(allMovements.filter((row) => row.movement_type === 'adjustment').length, 2);

  console.log('POS stock checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup().catch((error) => console.error('cleanup failed:', error.message));
    await db.closeDb().catch(() => {});
  });
