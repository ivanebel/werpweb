'use strict';

const { query, withTransaction } = require('../db');

const round4 = (value) => Math.round((Number(value) + Number.EPSILON) * 10000) / 10000;

function parseStockValue(raw) {
  const text = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!text) return { blank: true };
  let normalized = text.replace(/\s+/g, '');
  if (normalized.includes(',') && normalized.includes('.')) {
    if (normalized.lastIndexOf(',') > normalized.lastIndexOf('.')) {
      normalized = normalized.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = normalized.replace(/,/g, '');
    }
  } else if (normalized.includes(',')) {
    normalized = normalized.replace(',', '.');
  }
  const value = Number(normalized);
  if (!normalized || !Number.isFinite(value)) {
    return { error: 'Enter a valid stock quantity.' };
  }
  if (value < 0) return { error: 'Stock cannot be negative.' };
  if (value > 9999999999.9999) return { error: 'Stock quantity is too large.' };
  return { value: round4(value) };
}

async function bulkUpdateStock({
  entries = [],
  userId = null,
  note = 'Bulk stock update',
  t = (key) => key,
} = {}) {
  const parsed = [];
  const errors = {};
  const seen = new Set();

  for (const entry of entries) {
    const productId = Number(entry && entry.productId);
    if (!Number.isInteger(productId) || productId <= 0) continue;
    if (seen.has(productId)) continue;
    seen.add(productId);
    const parsedValue = parseStockValue(entry.rawValue);
    if (parsedValue.blank) continue;
    if (parsedValue.error) {
      errors[productId] = t(parsedValue.error);
      continue;
    }
    parsed.push({ productId, value: parsedValue.value });
  }

  if (Object.keys(errors).length) {
    return { errors, updatedCount: 0, unchangedCount: 0 };
  }
  if (!parsed.length) {
    return { errors: {}, updatedCount: 0, unchangedCount: 0 };
  }

  const ids = parsed.map((entry) => entry.productId);
  const placeholders = ids.map(() => '?').join(',');
  const existing = await query(
    `SELECT id FROM products WHERE id IN (${placeholders})`,
    ids,
  );
  const existingIds = new Set(existing.map((row) => Number(row.id)));
  for (const entry of parsed) {
    if (!existingIds.has(entry.productId)) {
      errors[entry.productId] = t('Product not found.');
    }
  }
  if (Object.keys(errors).length) {
    return { errors, updatedCount: 0, unchangedCount: 0 };
  }

  return withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT id, stock_qty, cost_price
         FROM products
        WHERE id IN (${placeholders})
        FOR UPDATE`,
      ids,
    );
    const byId = new Map(rows.map((row) => [Number(row.id), row]));
    let updatedCount = 0;
    let unchangedCount = 0;

    for (const entry of parsed) {
      const product = byId.get(entry.productId);
      if (!product) {
        errors[entry.productId] = t('Product not found.');
        continue;
      }
      const before = round4(Number(product.stock_qty) || 0);
      const after = round4(entry.value);
      if (Math.abs(after - before) < 0.00005) {
        unchangedCount += 1;
        continue;
      }
      const delta = round4(after - before);
      await conn.query('UPDATE products SET stock_qty = ? WHERE id = ?', [after, product.id]);
      await conn.query(
        `INSERT INTO stock_movements
           (product_id, movement_type, quantity, unit_cost, reference_type, reference_id, notes, created_by)
         VALUES (?, 'adjustment', ?, ?, 'manual', ?, ?, ?)`,
        [product.id, delta, Number(product.cost_price) || 0, product.id, note, userId || null],
      );
      updatedCount += 1;
    }

    return { errors, updatedCount, unchangedCount };
  });
}

module.exports = {
  parseStockValue,
  bulkUpdateStock,
};
