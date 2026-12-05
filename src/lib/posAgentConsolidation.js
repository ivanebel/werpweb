'use strict';

/**
 * Projects the agent's local sales into the ERP reporting tables
 * (pos_sales / pos_sale_items). The projection is idempotent through
 * pos_sales.agent_sale_id, so a replayed event or a backfill never duplicates a
 * report row.
 */

const { query, withTransaction } = require('../db');
const { asLocalDateTime } = require('./posLocalTime');

function asText(value, maxLength = 255) {
  return String(value || '').trim().slice(0, maxLength);
}

function asNumber(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function asIntOrNull(value) {
  const num = Number.parseInt(value, 10);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function codeForVatRate(value) {
  const rate = Number(value);
  if (!Number.isFinite(rate)) return null;
  switch (Math.round(rate * 10) / 10) {
    case 0: return '0003';
    case 10.5: return '0004';
    case 21: return '0005';
    case 27: return '0006';
    default: return null;
  }
}

function mapPaymentMethod(payments) {
  const methods = [...new Set(
    (Array.isArray(payments) ? payments : [])
      .map((payment) => asText(payment.method, 30).toLowerCase())
      .filter(Boolean),
  )];
  if (methods.length !== 1) return 'other';
  switch (methods[0]) {
    case 'cash':
      return 'cash';
    case 'credit':
    case 'debit':
    case 'card':
      return 'card';
    case 'transfer':
      return 'transfer';
    default:
      return 'other';
  }
}

function locationCodeFor(stationId, locationCode) {
  const raw = asText(locationCode, 20) || asText(stationId, 20) || 'LOCAL';
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 20) || 'LOCAL';
}

async function ensureReportLocation(conn, stationId, locationCode) {
  const code = locationCodeFor(stationId, locationCode);
  const [rows] = await conn.query(
    'SELECT id FROM pos_locations WHERE code = ? LIMIT 1',
    [code],
  );
  if (rows.length) return Number(rows[0].id);

  try {
    const [insert] = await conn.query(
      `INSERT INTO pos_locations (code, name, status, notes)
       VALUES (?, ?, 'active', ?)`,
      [code, `POS ${code}`, 'Creado automáticamente por el agente POS.'],
    );
    return Number(insert.insertId);
  } catch (error) {
    if (error.code !== 'ER_DUP_ENTRY') throw error;
    const [retry] = await conn.query(
      'SELECT id FROM pos_locations WHERE code = ? LIMIT 1',
      [code],
    );
    if (!retry.length) throw error;
    return Number(retry[0].id);
  }
}

async function resolveTicketNumber(conn, posId, ticketType, saleId, fiscalNumber) {
  const preferred = asText(fiscalNumber, 40);
  if (preferred) {
    const [clash] = await conn.query(
      `SELECT id FROM pos_sales
        WHERE pos_id = ? AND ticket_type = ? AND ticket_number = ?
          AND (agent_sale_id IS NULL OR agent_sale_id <> ?)
        LIMIT 1`,
      [posId, ticketType, preferred, saleId],
    );
    if (!clash.length) return preferred;
  }
  return `AGT-${saleId}`.slice(0, 40);
}

/**
 * Writes one agent sale to pos_sales and replaces its report lines.
 * Must run inside the caller's transaction so the pos_agent_* and reporting
 * projections stay consistent.
 */
async function consolidateSale(conn, stationId, saleId, sale) {
  const id = asText(sale?.saleId || saleId, 64);
  if (!id) return null;

  const posId = await ensureReportLocation(conn, stationId, sale?.locationCode);
  const ticketType = asText(sale?.ticketType, 40) || 'POS';
  const ticketNumber = await resolveTicketNumber(
    conn,
    posId,
    ticketType,
    id,
    sale?.fiscalDocumentNumber,
  );
  const customer = sale?.customer || {};
  const fiscalState = asText(sale?.fiscalState, 20);
  const notes = [
    `Agente POS · estación ${asText(stationId, 60) || 'LOCAL'}`,
    fiscalState ? `estado fiscal ${fiscalState}` : '',
    sale?.fiscalDocumentNumber ? `comprobante ${asText(sale.fiscalDocumentNumber, 40)}` : '',
  ].filter(Boolean).join(' · ').slice(0, 2000);

  const values = [
    posId,
    ticketType,
    ticketNumber,
    asLocalDateTime(sale?.createdAtLocal),
    mapPaymentMethod(sale?.payments),
    asText(customer.name, 180) || 'Consumidor Final',
    asNumber(sale?.subtotal),
    asNumber(sale?.discountTotal),
    asNumber(sale?.taxTotal),
    asNumber(sale?.total),
    notes,
  ];

  const [existing] = await conn.query(
    'SELECT id FROM pos_sales WHERE agent_sale_id = ? LIMIT 1',
    [id],
  );

  let reportSaleId;
  if (existing.length) {
    reportSaleId = Number(existing[0].id);
    await conn.query(
      `UPDATE pos_sales
          SET pos_id = ?, ticket_type = ?, ticket_number = ?, sale_date = ?,
              payment_method = ?, customer_name = ?, subtotal = ?, discount_total = ?,
              tax_total = ?, total = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
      [...values, reportSaleId],
    );
  } else {
    const [insert] = await conn.query(
      `INSERT INTO pos_sales
         (agent_sale_id, pos_id, ticket_type, ticket_number, sale_date,
          payment_method, customer_name, subtotal, discount_total, tax_total,
          total, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [id, ...values],
    );
    reportSaleId = Number(insert.insertId);
  }

  // A fiscal update may not carry the full cart. In that case keep the lines
  // written by sale.created instead of deleting them.
  if (Array.isArray(sale?.items) && sale.items.length) {
    const productIds = [...new Set(
      sale.items
        .map((item) => asIntOrNull(item.productId))
        .filter((value) => value !== null),
    )];
    const validProducts = new Set();
    if (productIds.length) {
      const [products] = await conn.query(
        `SELECT id FROM products WHERE id IN (${productIds.map(() => '?').join(',')})`,
        productIds,
      );
      products.forEach((product) => validProducts.add(Number(product.id)));
    }

    await conn.query('DELETE FROM pos_sale_items WHERE sale_id = ?', [reportSaleId]);
    const rows = sale.items.map((item) => {
      const productId = asIntOrNull(item.productId);
      return [
        reportSaleId,
        productId !== null && validProducts.has(productId) ? productId : null,
        asText(item.name, 255) || 'Producto',
        asNumber(item.quantity),
        asNumber(item.unitPrice),
        asNumber(item.taxRate),
        codeForVatRate(item.taxRate),
        asNumber(item.lineTotal),
      ];
    });
    await conn.query(
      `INSERT INTO pos_sale_items
         (sale_id, product_id, description, quantity, unit_price, tax_rate, vat_code, line_total)
       VALUES ?`,
      [rows],
    );
  }

  return reportSaleId;
}

/**
 * Backfills every agent sale already stored in pos_agent_sales. Safe to rerun.
 */
async function consolidateAll({ limit = 1000 } = {}) {
  const sales = await query(
    `SELECT sale_id, station_id, payload_json
       FROM pos_agent_sales
      ORDER BY created_at_local ASC
      LIMIT ?`,
    [Math.max(1, Math.min(Number(limit) || 1000, 5000))],
  );

  let consolidated = 0;
  let skipped = 0;
  for (const row of sales) {
    let payload = null;
    try {
      payload = JSON.parse(row.payload_json || '{}');
    } catch (error) {
      skipped += 1;
      continue;
    }
    await withTransaction((conn) => consolidateSale(conn, row.station_id, row.sale_id, payload));
    consolidated += 1;
  }
  return { total: sales.length, consolidated, skipped };
}

module.exports = { consolidateSale, consolidateAll };
