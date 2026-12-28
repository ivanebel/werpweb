'use strict';

const { getPool, one } = require('../db');
const { postStockMovement } = require('./productionStock');

const round4 = (value) => Math.round((Number(value) + Number.EPSILON) * 10000) / 10000;

const KG_UNITS = new Set(['kg', 'kgs', 'kilogram', 'kilograms', 'kilo', 'kilos']);
const GRAM_UNITS = new Set(['g', 'gr', 'grs', 'gram', 'grams', 'gramo', 'gramos']);

// Average, minimum and maximum weights only consider in-range weighings.
// Out-of-range and tare-error rows can carry very low or negative weights.
const SCALE_STATS_SELECT = `SELECT
    COUNT(*) AS items,
    COALESCE(SUM(sr.real_weight), 0) AS total_real_weight,
    COALESCE(SUM(sr.printed_weight), 0) AS total_printed_weight,
    COALESCE(SUM(sr.printed_price), 0) AS total_printed_price,
    COALESCE(AVG(CASE WHEN sr.in_range = 1 THEN sr.real_weight END), 0) AS average_weight,
    COALESCE(MIN(CASE WHEN sr.in_range = 1 THEN sr.real_weight END), 0) AS min_weight,
    COALESCE(MAX(CASE WHEN sr.in_range = 1 THEN sr.real_weight END), 0) AS max_weight,
    COUNT(DISTINCT CASE WHEN sr.label_id IS NOT NULL AND sr.label_id <> '' AND sr.label_id <> '0' THEN sr.label_id END) AS labels,
    COUNT(DISTINCT CASE WHEN sr.box_id IS NOT NULL AND sr.box_id <> '' AND sr.box_id <> '0' THEN sr.box_id END) AS boxes,
    COUNT(DISTINCT CASE WHEN sr.pallet_id IS NOT NULL AND sr.pallet_id <> '' AND sr.pallet_id <> '0' THEN sr.pallet_id END) AS pallets,
    COALESCE(SUM(sr.in_range = 1), 0) AS in_range,
    COALESCE(SUM(sr.in_range = 0), 0) AS out_of_range,
    COALESCE(SUM(sr.in_range IS NULL), 0) AS unknown_range,
    COALESCE(SUM(sr.duplicate_label = 1), 0) AS duplicates,
    COALESCE(SUM(sr.product_id IS NULL), 0) AS unmatched
  FROM scale_records sr
  LEFT JOIN products p ON p.id = sr.product_id`;

/**
 * Summarizes unique scale labels for the same filters used by
 * SCALE_STATS_SELECT. Repeated rows for a label contribute one item, using
 * the latest in-range weighing when available; rows without a label stay
 * individual records. Printed weight and price take the maximum value per
 * label so duplicated rows that carry zero on reprints are not lost.
 */
function scaleUniqueStatsSql(whereSql = '') {
  return `SELECT
      COUNT(*) AS items,
      COALESCE(SUM(d.real_weight), 0) AS total_real_weight,
      COALESCE(SUM(d.printed_weight), 0) AS total_printed_weight,
      COALESCE(SUM(d.printed_price), 0) AS total_printed_price,
      COALESCE(AVG(CASE WHEN d.in_range = 1 THEN d.real_weight END), 0) AS average_weight,
      COALESCE(MIN(CASE WHEN d.in_range = 1 THEN d.real_weight END), 0) AS min_weight,
      COALESCE(MAX(CASE WHEN d.in_range = 1 THEN d.real_weight END), 0) AS max_weight
    FROM (
      SELECT
        CASE
          WHEN sr.label_id IS NOT NULL AND sr.label_id <> '' AND sr.label_id <> '0'
            THEN CONCAT(
              COALESCE(sr.product_id, 0),
              '|',
              UPPER(TRIM(COALESCE(sr.lot_number, ''))),
              '|',
              sr.label_id
            )
          ELSE CONCAT('row:', sr.id)
        END AS dedupe_key,
        MAX(CASE WHEN sr.in_range = 1 THEN 1 ELSE 0 END) AS in_range,
        CAST(SUBSTRING_INDEX(
          GROUP_CONCAT(
            sr.real_weight
            ORDER BY CASE WHEN sr.in_range = 1 THEN 0 ELSE 1 END,
                     COALESCE(sr.weighed_at, sr.created_at, '1970-01-01 00:00:00') DESC,
                     sr.id DESC
          ),
          ',', 1
        ) AS DECIMAL(14,4)) AS real_weight,
        MAX(sr.printed_weight) AS printed_weight,
        MAX(sr.printed_price) AS printed_price
      FROM scale_records sr
      LEFT JOIN products p ON p.id = sr.product_id
      ${whereSql}
      GROUP BY dedupe_key
    ) d`;
}

async function loadScaleUniqueStats(whereSql = '', params = []) {
  return one(scaleUniqueStatsSql(whereSql), params);
}

/**
 * Quantity to add to stock for one scale record.
 *
 * Products sold by weight are stocked in kilograms, so the real weight is used
 * directly. Products sold by unit are stocked in pieces (or packs); every
 * label printed by the scale corresponds to one selling unit, so the record
 * adds exactly one unit regardless of small weight variations.
 */
function scaleStockQuantity(product, weightKg) {
  const unit = String(product && product.unit || '').trim().toLowerCase();
  const weight = Math.max(0, Number(weightKg) || 0);
  if (GRAM_UNITS.has(unit)) return round4(weight * 1000);
  if (KG_UNITS.has(unit) || Number(product && product.sold_by_weight) === 1) return round4(weight);
  return 1;
}

function dateValue(value) {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  return raw.length > 19 ? raw.slice(0, 19) : raw;
}

function intValue(value) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function decimalValue(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function statusValue(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim().toUpperCase().slice(0, 1);
  if (raw === 'A') return { legacyStatus: 'A', inRange: 1 };
  if (raw === 'R') return { legacyStatus: 'R', inRange: 0 };
  return { legacyStatus: raw || null, inRange: null };
}

function dateOnlyValue(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const raw = dateValue(value);
  return raw ? raw.slice(0, 10) : null;
}

function labelValue(value) {
  if (value === undefined || value === null || value === '') return null;
  return String(value).trim().slice(0, 80) || null;
}

function duplicateLabelIds(rows) {
  return [...new Set(rows
    .map((row) => labelValue(row.label_id ?? row.id_etiqueta))
    .filter((label) => label && label !== '0'))];
}

async function resolveProductMap(db, legacyProductIds) {
  const ids = [...new Set(legacyProductIds.map((id) => intValue(id)).filter((id) => id !== null && id > 0))];
  if (!ids.length) return new Map();
  const [rows] = await db.query(
    `SELECT id, old_id
       FROM products
      WHERE old_id IN (${ids.map(() => '?').join(',')})
      ORDER BY id`,
    ids,
  );
  const map = new Map();
  for (const row of rows) {
    const oldId = Number(row.old_id);
    if (!map.has(oldId)) map.set(oldId, Number(row.id));
  }
  return map;
}

async function flagDuplicateLabels(db, labelIds) {
  const labels = [...new Set(labelIds.filter((label) => label && label !== '0'))];
  if (!labels.length) return;
  await db.query(
    `UPDATE scale_records sr
       JOIN (
         SELECT label_id
           FROM scale_records
          WHERE label_id IN (${labels.map(() => '?').join(',')})
            AND label_id IS NOT NULL
            AND label_id <> ''
            AND label_id <> '0'
          GROUP BY label_id
         HAVING COUNT(*) > 1
       ) dup ON dup.label_id = sr.label_id
        SET sr.duplicate_label = 1`,
    labels,
  );
}

async function resolveProductMapByPlu(db, plus) {
  const values = [...new Set(plus.map((id) => intValue(id)).filter((id) => id !== null && id >= 0))];
  if (!values.length) return new Map();
  const placeholders = values.map(() => '?').join(',');
  const [rows] = await db.query(
    `SELECT p.id, p.plu AS plu
       FROM products p
      WHERE p.plu IN (${placeholders})
     UNION ALL
     SELECT pp.product_id AS id, pp.plu AS plu
       FROM product_plu_codes pp
      WHERE pp.plu IN (${placeholders})`,
    [...values, ...values],
  );
  const map = new Map();
  for (const row of rows) {
    const plu = Number(row.plu);
    const productId = Number(row.id);
    if (Number.isFinite(productId) && !map.has(plu)) map.set(plu, productId);
  }
  return map;
}

async function relinkProductsByPlu(db = getPool()) {
  await db.query(
    `UPDATE scale_records sr
       JOIN (
         SELECT plu, MIN(product_id) AS product_id
           FROM (
             SELECT plu, id AS product_id FROM products WHERE plu IS NOT NULL
             UNION ALL
             SELECT plu, product_id FROM product_plu_codes
           ) all_plus
          GROUP BY plu
       ) p ON p.plu = sr.plu
        SET sr.product_id = p.product_id
      WHERE sr.product_id IS NULL
        AND sr.plu IS NOT NULL`,
  );
}

async function relinkProducts(db = getPool()) {
  await db.query(
    `UPDATE scale_records sr
       JOIN (
         SELECT old_id, MIN(id) AS id
           FROM products
          WHERE old_id IS NOT NULL
          GROUP BY old_id
       ) p ON p.old_id = sr.legacy_product_id
        SET sr.product_id = p.id
      WHERE sr.product_id IS NULL
        AND sr.legacy_product_id IS NOT NULL`,
  );
  await relinkProductsByPlu(db);
}

/**
 * Add one scale record to the linked product stock. Posting is idempotent:
 * the record is locked and skipped when it was already posted or when another
 * record with the same label was posted first.
 */
async function postScaleRecordStock(recordId, { db = getPool(), userId = null } = {}) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT * FROM scale_records WHERE id = ? FOR UPDATE', [recordId]);
    const record = rows[0];
    if (!record) {
      await conn.rollback();
      return { posted: false, reason: 'not-found' };
    }
    if (record.stock_posted_at) {
      await conn.rollback();
      return { posted: false, reason: 'already-posted' };
    }
    if (!record.product_id) {
      await conn.rollback();
      return { posted: false, reason: 'unmatched' };
    }
    if (record.in_range === null || record.in_range === undefined) {
      await conn.rollback();
      return { posted: false, reason: 'range-unknown' };
    }
    if (Number(record.in_range) !== 1) {
      await conn.rollback();
      return { posted: false, reason: 'out-of-range' };
    }
    const weight = Number(record.real_weight) || 0;
    if (weight <= 0) {
      await conn.rollback();
      return { posted: false, reason: 'zero-weight' };
    }

    const label = labelValue(record.label_id);
    if (label && label !== '0') {
      const [posted] = await conn.query(
        `SELECT id FROM scale_records
          WHERE label_id = ? AND stock_posted_at IS NOT NULL AND id <> ?
          LIMIT 1`,
        [label, record.id],
      );
      if (posted.length) {
        await conn.rollback();
        return { posted: false, reason: 'duplicate-label', otherId: posted[0].id };
      }
    }

    const [productRows] = await conn.query('SELECT * FROM products WHERE id = ?', [record.product_id]);
    const product = productRows[0];
    if (!product) {
      await conn.rollback();
      return { posted: false, reason: 'unmatched' };
    }
    if (Number(product.track_stock) !== 1) {
      await conn.rollback();
      return { posted: false, reason: 'not-tracked' };
    }
    const quantity = scaleStockQuantity(product, weight);
    if (quantity <= 0) {
      await conn.rollback();
      return { posted: false, reason: 'zero-weight' };
    }

    const movement = await postStockMovement(conn, {
      productId: product.id,
      quantity,
      movementType: 'production_in',
      referenceType: 'scale_record',
      referenceId: record.id,
      notes: `Scale record #${record.legacy_id || record.id}`,
      userId,
    });
    await conn.query(
      `UPDATE scale_records
          SET stock_posted_at = NOW(), stock_quantity = ?, stock_movement_id = ?, stock_posted_by = ?
        WHERE id = ?`,
      [quantity, movement.movementId || null, userId, record.id],
    );
    await conn.commit();
    return { posted: true, quantity, product, movementId: movement.movementId || null };
  } catch (error) {
    await conn.rollback().catch(() => {});
    throw error;
  } finally {
    conn.release();
  }
}

async function existingLegacyIds(db, legacyIds) {
  if (!legacyIds.length) return new Set();
  const [rows] = await db.query(
    `SELECT legacy_id FROM scale_records WHERE legacy_id IN (${legacyIds.map(() => '?').join(',')})`,
    legacyIds,
  );
  return new Set(rows.map((row) => Number(row.legacy_id)));
}

async function existingSourceKeys(db, sourceKeys) {
  if (!sourceKeys.length) return new Set();
  const [rows] = await db.query(
    `SELECT source_key FROM scale_records WHERE source_key IN (${sourceKeys.map(() => '?').join(',')})`,
    sourceKeys,
  );
  return new Set(rows.map((row) => row.source_key));
}

async function newScaleRecordIdsBySourceKeys(db, sourceKeys, since) {
  if (!sourceKeys.length) return [];
  const [rows] = await db.query(
    `SELECT id FROM scale_records
      WHERE source_key IN (${sourceKeys.map(() => '?').join(',')})
        AND imported_at >= ?
        AND weighed_at >= ?
      ORDER BY weighed_at ASC, id ASC`,
    [...sourceKeys, since, since],
  );
  return rows.map((row) => Number(row.id));
}

async function newScaleRecordIds(db, legacyIds, since) {
  if (!legacyIds.length) return [];
  const [rows] = await db.query(
    `SELECT id FROM scale_records
      WHERE legacy_id IN (${legacyIds.map(() => '?').join(',')})
        AND imported_at >= ?
        AND weighed_at >= ?
      ORDER BY weighed_at ASC, id ASC`,
    [...legacyIds, since, since],
  );
  return rows.map((row) => Number(row.id));
}

async function autoPostRecords(db, recordIds, { userId = null } = {}) {
  let posted = 0;
  const skipped = {};
  for (const recordId of recordIds) {
    try {
      const result = await postScaleRecordStock(recordId, { db, userId });
      if (result.posted) {
        posted += 1;
      } else {
        const reason = result.reason || 'skipped';
        skipped[reason] = (skipped[reason] || 0) + 1;
      }
    } catch (error) {
      skipped.error = (skipped.error || 0) + 1;
      console.error(`[scale] could not post record ${recordId} to stock:`, error.message);
    }
  }
  return { posted, skipped };
}

async function importLegacyRows(rows, options = {}) {
  const db = options.db || getPool();
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) {
    return { imported: 0, duplicateCandidates: 0, stockPosted: 0, stockSkipped: {} };
  }

  const productMap = await resolveProductMap(
    db,
    list.map((row) => row.producto ?? row.legacy_product_id),
  );

  const values = list.map((row) => {
    const legacyProductId = intValue(row.producto ?? row.legacy_product_id);
    const status = statusValue(row.estado ?? row.legacy_status);
    return [
      intValue(row.id ?? row.legacy_id),
      legacyProductId,
      legacyProductId !== null ? (productMap.get(legacyProductId) || null) : null,
      intValue(row.plu),
      row.numero_lote === undefined ? null : String(row.numero_lote || '').trim().slice(0, 100) || null,
      dateValue(row.fecha_vencimiento ?? row.expiry_date),
      dateValue(row.fecha_creacion ?? row.created_at),
      dateValue(row.timestamp ?? row.weighed_at),
      status.inRange,
      status.legacyStatus,
      decimalValue(row.peso_real ?? row.real_weight),
      decimalValue(row.peso_impreso ?? row.printed_weight),
      decimalValue(row.precio_venta ?? row.printed_price),
      labelValue(row.id_etiqueta ?? row.label_id),
      labelValue(row.id_bulto ?? row.box_id),
      labelValue(row.id_pallet ?? row.pallet_id),
    ];
  });

  // Detect records that already existed before this import so enabling the
  // automatic stock update never backfills the historical scale table.
  const legacyIds = [...new Set(values.map((value) => value[0]).filter((id) => id !== null))];
  const existingIds = await existingLegacyIds(db, legacyIds);

  await db.query(
    `INSERT INTO scale_records
       (legacy_id, legacy_product_id, product_id, plu, lot_number, expiry_date,
        created_at, weighed_at, in_range, legacy_status, real_weight, printed_weight,
        printed_price, label_id, box_id, pallet_id)
     VALUES ?
     ON DUPLICATE KEY UPDATE
       legacy_product_id = VALUES(legacy_product_id),
       product_id = VALUES(product_id),
       plu = VALUES(plu),
       lot_number = VALUES(lot_number),
       expiry_date = VALUES(expiry_date),
       created_at = VALUES(created_at),
       weighed_at = VALUES(weighed_at),
       in_range = VALUES(in_range),
       legacy_status = VALUES(legacy_status),
       real_weight = VALUES(real_weight),
       printed_weight = VALUES(printed_weight),
       printed_price = VALUES(printed_price),
       label_id = VALUES(label_id),
       box_id = VALUES(box_id),
       pallet_id = VALUES(pallet_id),
       imported_at = CURRENT_TIMESTAMP`,
    [values],
  );

  const duplicateLabels = duplicateLabelIds(list);
  await flagDuplicateLabels(db, duplicateLabels);

  let stockPosted = 0;
  let stockSkipped = {};
  if (options.autoPostStock && options.autoPostSince) {
    const newIds = legacyIds.filter((id) => !existingIds.has(id));
    const recordIds = await newScaleRecordIds(db, newIds, options.autoPostSince);
    ({ posted: stockPosted, skipped: stockSkipped } = await autoPostRecords(db, recordIds, {
      userId: options.userId || null,
    }));
  }

  return {
    imported: list.length,
    duplicateCandidates: duplicateLabels.length,
    stockPosted,
    stockSkipped,
  };
}

/**
 * Import rows that arrived from the local scale monitor through scale_inbox.
 * The source row key is supplied by the monitor and makes retries idempotent.
 */
async function importInboxRows(rows, options = {}) {
  const db = options.db || getPool();
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) {
    return { imported: 0, duplicateCandidates: 0, stockPosted: 0, stockSkipped: {} };
  }

  const productMap = await resolveProductMapByPlu(db, list.map((row) => row.article_number));
  const values = list.map((row) => {
    const plu = intValue(row.article_number);
    const labelNumerator = intValue(row.label_numerator);
    const inRange = decimalValue(row.actual_net_weight) > 0 && labelNumerator !== null && labelNumerator !== 0;
    const timestamp = dateValue(row.source_timestamp);
    return [
      row.source_key,
      productMap.get(plu) || null,
      plu,
      row.batch_number === undefined || row.batch_number === null
        ? null
        : String(row.batch_number || '').trim().slice(0, 100) || null,
      dateOnlyValue(row.use_by_date),
      timestamp,
      timestamp,
      inRange ? 1 : 0,
      inRange ? 'A' : 'R',
      decimalValue(row.actual_net_weight),
      decimalValue(row.printed_net_weight),
      decimalValue(row.sales_price),
      labelValue(labelNumerator),
      labelValue(row.total_numerator_1),
      labelValue(row.total_numerator_2),
    ];
  });
  const keys = [...new Set(values.map((value) => value[0]).filter(Boolean))];
  const existingKeys = await existingSourceKeys(db, keys);

  await db.query(
    `INSERT INTO scale_records
       (source_key, product_id, plu, lot_number, expiry_date, created_at, weighed_at,
        in_range, legacy_status, real_weight, printed_weight, printed_price,
        label_id, box_id, pallet_id)
     VALUES ?
     ON DUPLICATE KEY UPDATE
       product_id = VALUES(product_id),
       plu = VALUES(plu),
       lot_number = VALUES(lot_number),
       expiry_date = VALUES(expiry_date),
       created_at = VALUES(created_at),
       weighed_at = VALUES(weighed_at),
       in_range = VALUES(in_range),
       legacy_status = VALUES(legacy_status),
       real_weight = VALUES(real_weight),
       printed_weight = VALUES(printed_weight),
       printed_price = VALUES(printed_price),
       label_id = VALUES(label_id),
       box_id = VALUES(box_id),
       pallet_id = VALUES(pallet_id),
       imported_at = CURRENT_TIMESTAMP`,
    [values],
  );

  const duplicateLabels = [...new Set(list
    .map((row) => labelValue(row.label_numerator))
    .filter((label) => label && label !== '0'))];
  await flagDuplicateLabels(db, duplicateLabels);

  let stockPosted = 0;
  let stockSkipped = {};
  if (options.autoPostStock && options.autoPostSince) {
    const newKeys = keys.filter((key) => !existingKeys.has(key));
    const recordIds = await newScaleRecordIdsBySourceKeys(db, newKeys, options.autoPostSince);
    ({ posted: stockPosted, skipped: stockSkipped } = await autoPostRecords(db, recordIds, {
      userId: options.userId || null,
    }));
  }

  return {
    imported: list.length,
    duplicateCandidates: duplicateLabels.length,
    stockPosted,
    stockSkipped,
  };
}

module.exports = {
  dateValue,
  dateOnlyValue,
  intValue,
  statusValue,
  labelValue,
  duplicateLabelIds,
  resolveProductMap,
  resolveProductMapByPlu,
  flagDuplicateLabels,
  relinkProducts,
  relinkProductsByPlu,
  SCALE_STATS_SELECT,
  scaleUniqueStatsSql,
  loadScaleUniqueStats,
  scaleStockQuantity,
  postScaleRecordStock,
  importLegacyRows,
  importInboxRows,
};
