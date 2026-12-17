'use strict';

const { query } = require('../db');

const round4 = (value) => Math.round((Number(value) + Number.EPSILON) * 10000) / 10000;
const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

function lotKey(value) {
  return String(value || '').trim().toUpperCase();
}

function lineProgress(row, scale) {
  const soldByWeight = Number(row.sold_by_weight) === 1;
  const unitsPerPack = Math.max(1, Number(row.units_per_pack) || 1);
  const plannedQty = Math.max(0, Number(row.planned_qty) || 0);
  const planned = soldByWeight ? plannedQty : plannedQty / unitsPerPack;
  const labels = Math.max(0, Number(scale && scale.labels) || 0);
  const weight = Math.max(0, Number(scale && scale.weight) || 0);
  const produced = soldByWeight ? round4(weight) : Math.floor(labels / unitsPerPack);
  const percent = planned > 0 ? round2((produced / planned) * 100) : 0;
  const closed = String(row.line_status || 'open') === 'closed' || String(row.order_status) === 'completed';
  return {
    ...row,
    sold_by_weight: soldByWeight,
    units_per_pack: unitsPerPack,
    planned_qty: plannedQty,
    planned: soldByWeight ? round4(planned) : round2(planned),
    produced: soldByWeight ? round4(produced) : produced,
    produced_labels: labels,
    produced_weight: round4(weight),
    unit: soldByWeight ? 'kg' : 'boxes',
    percent,
    bar_percent: Math.min(100, Math.max(0, percent)),
    remaining: soldByWeight ? round4(Math.max(0, planned - produced)) : round2(Math.max(0, planned - produced)),
    closed,
    closed_quantity: row.closed_quantity === null || row.closed_quantity === undefined
      ? null
      : Number(row.closed_quantity),
  };
}

/**
 * Loads stage-2 progress for production order lines from scale records.
 * The link is product + lot, which is how the scale identifies the production lot.
 * Labels repeated by the scale are de-duplicated by label_id: each valid label
 * contributes once, using its latest in-range weighing. Out-of-range rows and
 * rows without a real label are ignored.
 */
async function loadOrderProgress(orderIds = []) {
  const ids = [...new Set((orderIds || []).map((id) => Number(id)).filter((id) => id > 0))];
  const map = new Map();
  if (!ids.length) return map;
  const placeholders = ids.map(() => '?').join(',');
  const lines = await query(
    `SELECT l.id AS line_id, l.production_order_id, l.product_id,
            l.quantity AS planned_qty, l.lot_number, l.status AS line_status,
            l.closed_at, l.closed_quantity, l.closed_unit, l.sort_order,
            po.status AS order_status,
            p.name AS product_name, p.sku, p.unit AS product_unit,
            p.sold_by_weight, p.units_per_pack, p.weight_kg
       FROM production_order_lines l
       JOIN production_orders po ON po.id = l.production_order_id
       JOIN products p ON p.id = l.product_id
      WHERE l.production_order_id IN (${placeholders})
      ORDER BY l.production_order_id, l.sort_order, l.id`,
    ids,
  );

  const pairs = [];
  const seen = new Set();
  for (const line of lines) {
    const key = `${Number(line.product_id)}::${lotKey(line.lot_number)}`;
    if (!line.lot_number || seen.has(key)) continue;
    seen.add(key);
    pairs.push({ productId: Number(line.product_id), lot: lotKey(line.lot_number) });
  }

  const scaleByKey = new Map();
  if (pairs.length) {
    const productIds = [...new Set(pairs.map((pair) => pair.productId))];
    const lots = [...new Set(pairs.map((pair) => pair.lot))];
    const rows = await query(
      `SELECT x.product_id, x.lot_key,
              COUNT(*) AS labels,
              COALESCE(SUM(sr.real_weight), 0) AS weight
         FROM (
           SELECT r.product_id,
                  UPPER(TRIM(r.lot_number)) AS lot_key,
                  r.label_id,
                  CAST(SUBSTRING_INDEX(
                    GROUP_CONCAT(
                      r.id
                      ORDER BY COALESCE(r.weighed_at, r.created_at, '1970-01-01 00:00:00') DESC,
                               r.id DESC
                    ),
                    ',', 1
                  ) AS UNSIGNED) AS record_id
             FROM scale_records r
            WHERE r.product_id IN (${productIds.map(() => '?').join(',')})
              AND r.lot_number IS NOT NULL
              AND TRIM(r.lot_number) <> ''
              AND UPPER(TRIM(r.lot_number)) IN (${lots.map(() => '?').join(',')})
              AND r.in_range = 1
              AND r.label_id IS NOT NULL
              AND r.label_id <> ''
              AND r.label_id <> '0'
            GROUP BY r.product_id, UPPER(TRIM(r.lot_number)), r.label_id
         ) x
         JOIN scale_records sr ON sr.id = x.record_id
        GROUP BY x.product_id, x.lot_key`,
      [...productIds, ...lots],
    );
    for (const row of rows) {
      scaleByKey.set(`${Number(row.product_id)}::${row.lot_key}`, row);
    }
  }

  for (const line of lines) {
    const scale = scaleByKey.get(`${Number(line.product_id)}::${lotKey(line.lot_number)}`);
    const progress = lineProgress(line, scale);
    const orderId = Number(line.production_order_id);
    if (!map.has(orderId)) {
      map.set(orderId, {
        order_id: orderId,
        lines: [],
        percent: 0,
        has_scale_data: false,
        open_lines: 0,
        closed_lines: 0,
      });
    }
    const entry = map.get(orderId);
    entry.lines.push(progress);
    if (progress.produced_labels > 0 || progress.produced_weight > 0) entry.has_scale_data = true;
    if (progress.closed) entry.closed_lines += 1;
    else entry.open_lines += 1;
  }

  for (const entry of map.values()) {
    entry.percent = entry.lines.length
      ? round2(entry.lines.reduce((sum, line) => sum + Number(line.percent || 0), 0) / entry.lines.length)
      : 0;
    entry.total_lines = entry.lines.length;
  }
  return map;
}

module.exports = {
  loadOrderProgress,
  round2,
  round4,
};
