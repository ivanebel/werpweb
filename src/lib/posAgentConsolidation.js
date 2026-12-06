'use strict';

/**
 * Projects the agent's local sales and cash sessions into the ERP reporting
 * tables (pos_sales / pos_sale_items / pos_cash_sessions /
 * pos_cash_movements). The projection is idempotent through the agent UUID
 * columns, so a replayed event or a backfill never duplicates a report row.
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
  const explicit = asText(locationCode, 20);
  const code = locationCodeFor(stationId, explicit || stationId);
  const [rows] = await conn.query(
    'SELECT id FROM pos_locations WHERE code = ? LIMIT 1',
    [code],
  );
  if (rows.length) return Number(rows[0].id);

  if (explicit) {
    const error = new Error(`POS location "${code}" is not configured in the ERP.`);
    error.code = 'POS_LOCATION_NOT_FOUND';
    throw error;
  }

  // Legacy fallback for agents that do not send a location code yet.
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
  const cashSessionId = asText(sale?.cashSessionId, 64) || null;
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
          SET agent_cash_session_id = ?, pos_id = ?, ticket_type = ?, ticket_number = ?, sale_date = ?,
              payment_method = ?, customer_name = ?, subtotal = ?, discount_total = ?,
              tax_total = ?, total = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
      [cashSessionId, ...values, reportSaleId],
    );
  } else {
    const [insert] = await conn.query(
      `INSERT INTO pos_sales
         (agent_sale_id, agent_cash_session_id, pos_id, ticket_type, ticket_number, sale_date,
          payment_method, customer_name, subtotal, discount_total, tax_total,
          total, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [id, cashSessionId, ...values],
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

  if (cashSessionId) {
    await refreshCashSessionTotals(conn, cashSessionId);
  }

  return reportSaleId;
}

function normalizeMovementType(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw.includes('withdrawal')) return 'withdrawal';
  if (raw.includes('x_report') || raw === 'x') return 'x_report';
  if (raw.includes('z_report') || raw === 'z') return 'z_report';
  return 'other';
}

/**
 * Recomputes session totals from the canonical reporting rows. This keeps an
 * open session up to date when sales arrive and makes replays idempotent.
 */
async function refreshCashSessionTotals(conn, agentSessionId, fallback = null) {
  const id = asText(agentSessionId, 64);
  if (!id) return;

  const [salesRows] = await conn.query(
    `SELECT COUNT(*) AS sales_count, COALESCE(SUM(total), 0) AS total_sales
       FROM pos_sales
      WHERE agent_cash_session_id = ?`,
    [id],
  );
  let salesCount = Number(salesRows[0]?.sales_count || 0);
  let totalSales = Number(salesRows[0]?.total_sales || 0);
  if (fallback && salesCount === 0 && Number(fallback.salesCount) > 0) {
    salesCount = Number(fallback.salesCount);
    totalSales = Number(fallback.totalSales);
  }

  const [withdrawRows] = await conn.query(
    `SELECT COALESCE(SUM(m.amount), 0) AS withdrawn_total
       FROM pos_cash_movements m
       JOIN pos_cash_sessions s ON s.id = m.session_id
      WHERE s.agent_session_id = ? AND m.type = 'withdrawal'`,
    [id],
  );
  let withdrawnTotal = Number(withdrawRows[0]?.withdrawn_total || 0);
  if (fallback && withdrawnTotal === 0 && Number(fallback.withdrawnTotal) > 0) {
    withdrawnTotal = Number(fallback.withdrawnTotal);
  }

  await conn.query(
    `UPDATE pos_cash_sessions
        SET total_sales = ?, sales_count = ?, withdrawn_total = ?
      WHERE agent_session_id = ?`,
    [totalSales, salesCount, withdrawnTotal, id],
  );
}

/**
 * Writes one agent cash session to pos_cash_sessions. The session payload can
 * be the open snapshot or the closed snapshot; the status and closing fields
 * are only set when the session is actually closed.
 */
async function consolidateCashSession(conn, stationId, eventType, sessionId, session) {
  const id = asText(session?.sessionId || sessionId, 64);
  if (!id) return null;

  const posId = await ensureReportLocation(conn, stationId, session?.locationCode);
  const closed = eventType === 'cash.session.closed'
    || String(session?.status || '').trim().toLowerCase() === 'closed';
  const status = closed ? 'closed' : 'open';
  const openedAt = asLocalDateTime(session?.openedAt);
  const closedAt = closed ? asLocalDateTime(session?.closedAt || null) : null;
  const openedBy = asText(session?.openedBy, 120) || null;
  const closedBy = closed ? asText(session?.closedBy, 120) || null : null;
  const closingNumber = closed ? asText(session?.closingNumber, 40) || null : null;
  const openingAmount = asNumber(session?.openingAmount);
  const station = asText(stationId, 60) || 'LOCAL';
  const payloadJson = JSON.stringify(session || {});

  const [existing] = await conn.query(
    'SELECT id FROM pos_cash_sessions WHERE agent_session_id = ? LIMIT 1',
    [id],
  );

  let sessionRowId;
  if (existing.length) {
    sessionRowId = Number(existing[0].id);
    await conn.query(
      `UPDATE pos_cash_sessions
          SET pos_id = ?, station_id = ?, status = ?, opened_at = ?, opened_by = ?,
              closed_at = ?, closed_by = ?, opening_amount = ?, closing_number = ?,
              payload_json = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
      [
        posId,
        station,
        status,
        openedAt,
        openedBy,
        closedAt,
        closedBy,
        openingAmount,
        closingNumber,
        payloadJson,
        sessionRowId,
      ],
    );
  } else {
    const [insert] = await conn.query(
      `INSERT INTO pos_cash_sessions
         (agent_session_id, pos_id, station_id, status, opened_at, opened_by,
          closed_at, closed_by, opening_amount, closing_number, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        posId,
        station,
        status,
        openedAt,
        openedBy,
        closedAt,
        closedBy,
        openingAmount,
        closingNumber,
        payloadJson,
      ],
    );
    sessionRowId = Number(insert.insertId);
  }

  await refreshCashSessionTotals(conn, id, {
    salesCount: asNumber(session?.salesCount),
    totalSales: asNumber(session?.totalSales),
    withdrawnTotal: asNumber(session?.withdrawnTotal),
  });

  return sessionRowId;
}

/**
 * Writes one withdrawal or X/Z report movement to pos_cash_movements. If the
 * open event has not arrived yet, a placeholder session is created and later
 * completed by cash.session.opened.
 */
async function consolidateCashMovement(conn, stationId, eventType, movementId, movement) {
  const id = asText(movement?.movementId || movementId, 64);
  const agentSessionId = asText(movement?.sessionId, 64);
  if (!id || !agentSessionId) return null;

  const [sessions] = await conn.query(
    'SELECT id FROM pos_cash_sessions WHERE agent_session_id = ? LIMIT 1',
    [agentSessionId],
  );

  let sessionRowId;
  if (sessions.length) {
    sessionRowId = Number(sessions[0].id);
  } else {
    const posId = await ensureReportLocation(conn, stationId, movement?.locationCode);
    const [insert] = await conn.query(
      `INSERT INTO pos_cash_sessions
         (agent_session_id, pos_id, station_id, status, opened_at, payload_json)
       VALUES (?, ?, ?, 'open', ?, ?)`,
      [
        agentSessionId,
        posId,
        asText(stationId, 60) || 'LOCAL',
        asLocalDateTime(movement?.createdAt),
        JSON.stringify({ sessionId: agentSessionId, placeholder: true }),
      ],
    );
    sessionRowId = Number(insert.insertId);
  }

  const type = normalizeMovementType(movement?.type || eventType);
  const amount = asNumber(movement?.amount);
  const reason = asText(movement?.reason, 255) || null;
  const createdAt = asLocalDateTime(movement?.createdAt);
  const payloadJson = JSON.stringify(movement || {});

  const [existing] = await conn.query(
    'SELECT id FROM pos_cash_movements WHERE agent_movement_id = ? LIMIT 1',
    [id],
  );
  if (existing.length) {
    await conn.query(
      `UPDATE pos_cash_movements
          SET session_id = ?, type = ?, amount = ?, reason = ?, created_at = ?, payload_json = ?
        WHERE id = ?`,
      [sessionRowId, type, amount, reason, createdAt, payloadJson, existing[0].id],
    );
  } else {
    await conn.query(
      `INSERT INTO pos_cash_movements
         (agent_movement_id, session_id, type, amount, reason, created_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, sessionRowId, type, amount, reason, createdAt, payloadJson],
    );
  }

  await refreshCashSessionTotals(conn, agentSessionId);
  return sessionRowId;
}

/**
 * Backfills every agent sale and cash session already stored in the raw
 * pos_agent_* tables. Safe to rerun.
 */
async function consolidateAll({ limit = 1000 } = {}) {
  const max = Math.max(1, Math.min(Number(limit) || 1000, 5000));

  const sales = await query(
    `SELECT sale_id, station_id, payload_json
       FROM pos_agent_sales
      ORDER BY created_at_local ASC
      LIMIT ?`,
    [max],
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

  const sessions = await query(
    `SELECT session_id, station_id, location_code, status, opened_at, opened_by, closed_at, closed_by,
            opening_amount, total_sales, sales_count, withdrawn_total, closing_number
       FROM pos_agent_cash_sessions
      ORDER BY opened_at ASC
      LIMIT ?`,
    [max],
  );

  let cashSessions = 0;
  for (const row of sessions) {
    const payload = {
      sessionId: row.session_id,
      stationId: row.station_id,
      locationCode: row.location_code,
      status: row.status,
      openedAt: row.opened_at,
      openedBy: row.opened_by,
      closedAt: row.closed_at,
      closedBy: row.closed_by,
      openingAmount: row.opening_amount,
      totalSales: row.total_sales,
      salesCount: row.sales_count,
      withdrawnTotal: row.withdrawn_total,
      closingNumber: row.closing_number,
    };
    const eventType = String(row.status).toLowerCase() === 'closed'
      ? 'cash.session.closed'
      : 'cash.session.opened';
    await withTransaction((conn) => consolidateCashSession(
      conn,
      row.station_id,
      eventType,
      row.session_id,
      payload,
    ));
    cashSessions += 1;
  }

  const movements = await query(
    `SELECT m.movement_id, m.session_id, m.type, m.amount, m.reason, m.created_at,
            s.station_id, s.location_code
       FROM pos_agent_cash_movements m
       LEFT JOIN pos_agent_cash_sessions s ON s.session_id = m.session_id
      ORDER BY m.created_at ASC
      LIMIT ?`,
    [max],
  );

  let cashMovements = 0;
  for (const row of movements) {
    const payload = {
      movementId: row.movement_id,
      sessionId: row.session_id,
      locationCode: row.location_code,
      type: row.type,
      amount: row.amount,
      reason: row.reason,
      createdAt: row.created_at,
    };
    await withTransaction((conn) => consolidateCashMovement(
      conn,
      row.station_id || 'LOCAL',
      `cash.${row.type}`,
      row.movement_id,
      payload,
    ));
    cashMovements += 1;
  }

  return {
    total: sales.length,
    consolidated,
    skipped,
    cashSessions,
    cashMovements,
  };
}

module.exports = {
  consolidateSale,
  consolidateCashSession,
  consolidateCashMovement,
  refreshCashSessionTotals,
  ensureReportLocation,
  consolidateAll,
};
