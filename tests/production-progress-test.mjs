/**
 * Production progress checks against duplicate scale labels.
 *
 * Run after applying the schema:
 *   npm run test:production-progress
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const progress = require('../src/lib/productionProgress.js');

const suffix = `${Date.now()}`.slice(-8);
const lot = `LOT-TG-${suffix}`;
let productId = 0;
let bomId = 0;
let orderId = 0;

async function addScaleRecord({
  labelId,
  weight,
  inRange = 1,
  duplicate = 0,
  weighedAt,
  lotNumber = lot,
}) {
  await db.query(
    `INSERT INTO scale_records
       (product_id, lot_number, weighed_at, in_range, real_weight, label_id, duplicate_label)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [productId, lotNumber, weighedAt, inRange, weight, labelId, duplicate],
  );
}

(async () => {
  await db.initDb();

  const product = await db.query(
    `INSERT INTO products
       (sku, name, type, unit, weight_kg, sold_by_weight, track_stock, status)
     VALUES (?, ?, 'finished_good', 'kg', 0.25, 1, 1, 'active')`,
    [`TST-PROG-${suffix}`, `Progress test ${suffix}`],
  );
  productId = Number(product.insertId);

  const bom = await db.query(
    `INSERT INTO boms (product_id, name, status) VALUES (?, ?, 'active')`,
    [productId, `Progress BOM ${suffix}`],
  );
  bomId = Number(bom.insertId);

  const order = await db.query(
    `INSERT INTO production_orders (production_no, status) VALUES (?, 'in_progress')`,
    [`PRD-TG-${suffix}`],
  );
  orderId = Number(order.insertId);
  await db.query(
    `INSERT INTO production_order_lines
       (production_order_id, bom_id, product_id, quantity, lot_number, status, sort_order)
     VALUES (?, ?, ?, 10, ?, 'open', 0)`,
    [orderId, bomId, productId, lot],
  );

  // Duplicate label: both rows are marked duplicate but must count once with the latest weight.
  await addScaleRecord({
    labelId: 'L1',
    weight: 0.25,
    duplicate: 1,
    weighedAt: '2026-12-15 08:00:00',
  });
  await addScaleRecord({
    labelId: 'L1',
    weight: 0.26,
    duplicate: 1,
    weighedAt: '2026-12-15 08:01:00',
  });

  // Single valid label.
  await addScaleRecord({
    labelId: 'L2',
    weight: 0.31,
    weighedAt: '2026-12-15 08:02:00',
  });

  // Another repeated label; the latest weighing is lower than the first one.
  await addScaleRecord({
    labelId: 'L3',
    weight: 0.30,
    duplicate: 1,
    weighedAt: '2026-12-15 08:03:00',
  });
  await addScaleRecord({
    labelId: 'L3',
    weight: 0.28,
    duplicate: 1,
    weighedAt: '2026-12-15 08:04:00',
  });

  // Out-of-range, invalid label, and other-lot rows must be ignored.
  await addScaleRecord({
    labelId: 'L4',
    weight: 5.0,
    inRange: 0,
    weighedAt: '2026-12-15 08:05:00',
  });
  await addScaleRecord({
    labelId: '0',
    weight: 0.5,
    weighedAt: '2026-12-15 08:06:00',
  });
  await addScaleRecord({
    labelId: 'L5',
    weight: 1.0,
    weighedAt: '2026-12-15 08:07:00',
    lotNumber: `OTHER-${lot}`,
  });

  const map = await progress.loadOrderProgress([orderId]);
  const entry = map.get(orderId);
  assert.ok(entry, 'progress entry should exist');
  assert.equal(entry.lines.length, 1);

  const line = entry.lines[0];
  assert.equal(line.sold_by_weight, true);
  assert.equal(line.produced_labels, 3);
  assert.equal(line.produced_weight, 0.85);
  assert.equal(line.produced, 0.85);
  assert.equal(line.planned, 10);
  assert.equal(line.percent, 8.5);
  assert.equal(entry.has_scale_data, true);
  assert.equal(entry.closed_lines, 0);
  assert.equal(entry.open_lines, 1);

  console.log('Production progress checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (productId) {
      await db.query('DELETE FROM scale_records WHERE product_id = ?', [productId]).catch(() => {});
    }
    if (orderId) {
      await db.query('DELETE FROM production_orders WHERE id = ?', [orderId]).catch(() => {});
    }
    if (bomId) {
      await db.query('DELETE FROM boms WHERE id = ?', [bomId]).catch(() => {});
    }
    if (productId) {
      await db.query('DELETE FROM products WHERE id = ?', [productId]).catch(() => {});
    }
    await db.closeDb().catch(() => {});
  });
