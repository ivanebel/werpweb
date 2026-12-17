/**
 * Scale record summary checks: totals must count each label once and ignore
 * repeated rows for the same label.
 *
 * Run after applying the schema:
 *   npm run test:scale-records-summary
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const {
  SCALE_STATS_SELECT,
  loadScaleUniqueStats,
} = require('../src/lib/scaleRecords.js');

const suffix = `${Date.now()}`.slice(-8);
let productId = 0;

async function addRecord({
  labelId,
  weight,
  printedWeight = weight,
  printedPrice = 0,
  inRange = 1,
  duplicate = 0,
  weighedAt,
}) {
  await db.query(
    `INSERT INTO scale_records
       (product_id, lot_number, weighed_at, in_range, real_weight, printed_weight,
        printed_price, label_id, duplicate_label)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      productId,
      `LOT-${suffix}`,
      weighedAt,
      inRange,
      weight,
      printedWeight,
      printedPrice,
      labelId,
      duplicate,
    ],
  );
}

(async () => {
  await db.initDb();

  const product = await db.query(
    `INSERT INTO products (sku, name, type, unit, status)
     VALUES (?, ?, 'finished_good', 'kg', 'active')`,
    [`TST-SUM-${suffix}`, `Summary test ${suffix}`],
  );
  productId = Number(product.insertId);

  // Duplicate label: both rows have duplicate_label=1; the latest in-range row wins.
  await addRecord({
    labelId: 'D1',
    weight: 0.25,
    printedPrice: 10,
    duplicate: 1,
    weighedAt: '2026-12-15 08:00:00',
  });
  await addRecord({
    labelId: 'D1',
    weight: 0.26,
    printedPrice: 0,
    duplicate: 1,
    weighedAt: '2026-12-15 08:01:00',
  });

  await addRecord({
    labelId: 'D2',
    weight: 0.31,
    printedPrice: 12,
    weighedAt: '2026-12-15 08:02:00',
  });

  // A later out-of-range tare row must not replace the valid weighing.
  await addRecord({
    labelId: 'D3',
    weight: 0.20,
    printedPrice: 8,
    weighedAt: '2026-12-15 08:03:00',
  });
  await addRecord({
    labelId: 'D3',
    weight: -0.002,
    printedPrice: 0,
    inRange: 0,
    duplicate: 1,
    weighedAt: '2026-12-15 08:04:00',
  });

  // Rows without a label remain individual records.
  await addRecord({
    labelId: null,
    weight: 0.10,
    printedPrice: 1,
    weighedAt: '2026-12-15 08:05:00',
  });

  const whereSql = 'WHERE sr.product_id = ?';
  const [raw, unique] = await Promise.all([
    db.one(`${SCALE_STATS_SELECT} ${whereSql}`, [productId]),
    loadScaleUniqueStats(whereSql, [productId]),
  ]);

  assert.equal(Number(raw.items), 6);
  assert.ok(Math.abs(Number(raw.total_real_weight) - 1.118) < 0.0001);

  assert.equal(Number(unique.items), 4);
  assert.ok(Math.abs(Number(unique.total_real_weight) - 0.87) < 0.0001);
  assert.ok(Math.abs(Number(unique.total_printed_weight) - 0.87) < 0.0001);
  assert.ok(Math.abs(Number(unique.total_printed_price) - 31) < 0.0001);
  assert.ok(Math.abs(Number(unique.average_weight) - 0.2175) < 0.0001);
  assert.ok(Math.abs(Number(unique.min_weight) - 0.10) < 0.0001);
  assert.ok(Math.abs(Number(unique.max_weight) - 0.31) < 0.0001);

  console.log('Scale records summary checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (productId) {
      await db.query('DELETE FROM scale_records WHERE product_id = ?', [productId]).catch(() => {});
      await db.query('DELETE FROM products WHERE id = ?', [productId]).catch(() => {});
    }
    await db.closeDb().catch(() => {});
  });
