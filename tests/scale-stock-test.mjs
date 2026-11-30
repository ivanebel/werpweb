/**
 * Database checks for posting scale records to stock.
 *
 * Run against a development database:
 *   npm run test:scale-stock
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const { postScaleRecordStock, importLegacyRows } = require('../src/lib/scaleRecords.js');

const suffix = `${Date.now()}`.slice(-8);
const legacyBase = 910000000 + Number(suffix);
const skus = [];
const productIds = [];
const legacyIds = [];

async function createProduct({ name, unit, weightKg = 0, oldId }) {
  const sku = `TST-SCALE-${suffix}-${skus.length + 1}`;
  skus.push(sku);
  const result = await db.query(
    `INSERT INTO products
       (sku, old_id, name, type, unit, weight_kg, track_stock, stock_qty, sold_by_weight)
     VALUES (?, ?, ?, 'finished_good', ?, ?, 1, 0, ?)`,
    [sku, oldId, name, unit, weightKg, unit === 'kg' ? 1 : 0],
  );
  productIds.push(result.insertId);
  return result.insertId;
}

async function createRecord({ legacyId, productId = null, label = null, weight = 2, inRange = 1, status = 'A' }) {
  const id = legacyId || legacyBase + legacyIds.length + 1;
  legacyIds.push(id);
  const result = await db.query(
    `INSERT INTO scale_records
       (legacy_id, product_id, legacy_product_id, real_weight, printed_weight,
        in_range, legacy_status, label_id, weighed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [id, productId, productId ? null : 999999, weight, inRange === 1 ? weight : 0, inRange, status, label],
  );
  return result.insertId;
}

async function stockOf(productId) {
  const row = await db.one('SELECT stock_qty FROM products WHERE id = ?', [productId]);
  return Number(row.stock_qty);
}

async function cleanup() {
  if (productIds.length) {
    await db.query(`DELETE FROM stock_movements WHERE product_id IN (${productIds.map(() => '?').join(',')})`, productIds);
  }
  if (legacyIds.length) {
    await db.query(`DELETE FROM scale_records WHERE legacy_id IN (${legacyIds.map(() => '?').join(',')})`, legacyIds);
  }
  if (productIds.length) {
    await db.query(`DELETE FROM products WHERE id IN (${productIds.map(() => '?').join(',')})`, productIds);
  }
}

(async () => {
  await db.initDb();

  const kgProduct = await createProduct({ name: 'Scale test kg', unit: 'kg', oldId: legacyBase });
  const pcsProduct = await createProduct({ name: 'Scale test pcs', unit: 'pcs', weightKg: 0.5 });
  const importProduct = await createProduct({ name: 'Scale test import', unit: 'kg', oldId: legacyBase + 1 });

  // In-range record adds its real weight and creates one movement.
  const first = await createRecord({ productId: kgProduct, label: `LBL-${suffix}-A`, weight: 2.5 });
  const posted = await postScaleRecordStock(first);
  assert.equal(posted.posted, true);
  assert.equal(posted.quantity, 2.5);
  assert.equal(await stockOf(kgProduct), 2.5);
  const record = await db.one('SELECT stock_posted_at, stock_quantity, stock_movement_id FROM scale_records WHERE id = ?', [first]);
  assert.ok(record.stock_posted_at);
  assert.equal(Number(record.stock_quantity), 2.5);
  assert.ok(record.stock_movement_id);
  const movement = await db.one('SELECT movement_type, quantity, reference_type, reference_id FROM stock_movements WHERE id = ?', [record.stock_movement_id]);
  assert.deepEqual(movement, {
    movement_type: 'production_in',
    quantity: 2.5,
    reference_type: 'scale_record',
    reference_id: first,
  });

  // Posting the same record twice never doubles the stock.
  const again = await postScaleRecordStock(first);
  assert.equal(again.posted, false);
  assert.equal(again.reason, 'already-posted');
  assert.equal(await stockOf(kgProduct), 2.5);

  // A reprint of the same label is not counted twice.
  const duplicate = await createRecord({ productId: kgProduct, label: `LBL-${suffix}-A`, weight: 2.5 });
  const duplicateResult = await postScaleRecordStock(duplicate);
  assert.equal(duplicateResult.posted, false);
  assert.equal(duplicateResult.reason, 'duplicate-label');
  assert.equal(await stockOf(kgProduct), 2.5);

  // Out of range, unknown range and zero weight are skipped.
  const outOfRange = await createRecord({ productId: kgProduct, label: `LBL-${suffix}-B`, weight: 2, inRange: 0, status: 'R' });
  assert.equal((await postScaleRecordStock(outOfRange)).reason, 'out-of-range');
  const unknownRange = await createRecord({ productId: kgProduct, label: `LBL-${suffix}-C`, weight: 2, inRange: null, status: null });
  assert.equal((await postScaleRecordStock(unknownRange)).reason, 'range-unknown');
  const zeroWeight = await createRecord({ productId: kgProduct, label: `LBL-${suffix}-D`, weight: 0 });
  assert.equal((await postScaleRecordStock(zeroWeight)).reason, 'zero-weight');

  // Unmatched products are skipped.
  const unmatched = await createRecord({ productId: null, label: `LBL-${suffix}-E`, weight: 2 });
  assert.equal((await postScaleRecordStock(unmatched)).reason, 'unmatched');
  assert.equal(await stockOf(kgProduct), 2.5);

  // Piece-stocked products convert kilograms through weight_kg.
  const pieces = await createRecord({ productId: pcsProduct, label: `LBL-${suffix}-F`, weight: 2 });
  const pieceResult = await postScaleRecordStock(pieces);
  assert.equal(pieceResult.posted, true);
  assert.equal(pieceResult.quantity, 4);
  assert.equal(await stockOf(pcsProduct), 4);

  // Automatic import posts only newly imported rows.
  const imported = await importLegacyRows(
    [{
      id: legacyBase + 100,
      producto: legacyBase + 1,
      estado: 'A',
      peso_real: 1.5,
      id_etiqueta: `LBL-${suffix}-IMP`,
      fecha_creacion: '2026-11-30 10:00:00',
      timestamp: '2026-11-30 10:00:00',
    }],
    { autoPostStock: true, autoPostSince: '2000-01-01 00:00:00' },
  );
  legacyIds.push(legacyBase + 100);
  assert.equal(imported.stockPosted, 1);
  assert.equal(await stockOf(importProduct), 1.5);

  const repeated = await importLegacyRows(
    [{
      id: legacyBase + 100,
      producto: legacyBase + 1,
      estado: 'A',
      peso_real: 1.5,
      id_etiqueta: `LBL-${suffix}-IMP`,
      fecha_creacion: '2026-11-30 10:00:00',
      timestamp: '2026-11-30 10:00:00',
    }],
    { autoPostStock: true, autoPostSince: '2000-01-01 00:00:00' },
  );
  assert.equal(repeated.stockPosted, 0);
  assert.equal(await stockOf(importProduct), 1.5);

  // A future "enabled at" timestamp prevents backlog records from posting.
  const backlog = await importLegacyRows(
    [{
      id: legacyBase + 101,
      producto: legacyBase + 1,
      estado: 'A',
      peso_real: 3,
      id_etiqueta: `LBL-${suffix}-OLD`,
      fecha_creacion: '2026-11-01 10:00:00',
      timestamp: '2026-11-01 10:00:00',
    }],
    { autoPostStock: true, autoPostSince: '2999-01-01 00:00:00' },
  );
  legacyIds.push(legacyBase + 101);
  assert.equal(backlog.stockPosted, 0);
  assert.equal(await stockOf(importProduct), 1.5);

  console.log('Scale stock checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup().catch((error) => console.error('cleanup failed:', error.message));
    await db.closeDb().catch(() => {});
  });
