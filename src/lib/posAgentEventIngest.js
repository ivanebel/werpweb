'use strict';

const { withTransaction } = require('../db');

function asNumber(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function asIntOrNull(value) {
  const num = Number.parseInt(value, 10);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function asDate(value) {
  if (!value) return new Date().toISOString().slice(0, 19).replace('T', ' ');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return new Date().toISOString().slice(0, 19).replace('T', ' ');
  }
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function asNullableDate(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function asText(value, maxLength = 255) {
  return String(value || '').trim().slice(0, maxLength);
}

async function processEvent(stationId, event) {
  const eventId = asText(event?.eventId, 64);
  const eventType = asText(event?.type, 60);
  const aggregateId = asText(event?.aggregateId, 64);

  if (!eventId || !eventType || !aggregateId) {
    return { eventId, status: 'error', message: 'eventId, type and aggregateId are required.' };
  }

  try {
    return await withTransaction(async (conn) => {
      const payloadJson = JSON.stringify(event.payload ?? {});
      const [insert] = await conn.query(
        `INSERT IGNORE INTO pos_agent_events
           (event_id, station_id, event_type, aggregate_id, occurred_at, payload_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          eventId,
          stationId,
          eventType,
          aggregateId,
          asDate(event.occurredAt),
          payloadJson,
        ],
      );

      if (insert.affectedRows === 0) {
        return { eventId, status: 'duplicate' };
      }

      await projectEvent(conn, stationId, eventType, aggregateId, event.payload ?? {});
      return { eventId, status: 'accepted' };
    });
  } catch (error) {
    console.error(`[pos-agent] event ${eventId} (${eventType}) failed:`, error.message);
    return { eventId, status: 'error', message: error.message };
  }
}

async function processEvents(stationId, events) {
  const results = [];
  for (const event of events) {
    results.push(await processEvent(stationId, event));
  }
  return results;
}

async function projectEvent(conn, stationId, eventType, aggregateId, payload) {
  switch (eventType) {
    case 'sale.created':
      await projectSale(conn, stationId, aggregateId, payload);
      break;
    case 'sale.fiscal_updated':
      await projectFiscalUpdated(conn, stationId, aggregateId, payload);
      break;
    case 'fiscal.event':
      await projectFiscalEvent(conn, payload, aggregateId);
      break;
    case 'cash.session.opened':
    case 'cash.session.closed':
      await projectCashSession(conn, eventType, aggregateId, payload);
      break;
    case 'cash.withdrawal':
    case 'cash.x_report':
    case 'cash.z_report':
    case 'cash.movement':
      await projectCashMovement(conn, eventType, aggregateId, payload);
      break;
    default:
      // Unknown events are stored for forward compatibility, without a projection.
      break;
  }
}

async function projectSale(conn, stationId, aggregateId, payload) {
  const saleId = asText(payload.saleId || aggregateId, 64);
  const customer = payload.customer || {};
  const createdAtLocal = asDate(payload.createdAtLocal);

  await conn.query(
    `INSERT INTO pos_agent_sales
       (sale_id, station_id, location_code, ticket_type, fiscal_letter, fiscal_state,
        fiscal_document_number, fiscal_point_of_sale, customer_name, customer_doc_type,
        customer_doc_number, subtotal, discount_total, tax_total, total,
        catalog_version, created_at_local, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       station_id = VALUES(station_id),
       location_code = VALUES(location_code),
       ticket_type = VALUES(ticket_type),
       fiscal_letter = VALUES(fiscal_letter),
       customer_name = VALUES(customer_name),
       customer_doc_type = VALUES(customer_doc_type),
       customer_doc_number = VALUES(customer_doc_number),
       subtotal = VALUES(subtotal),
       discount_total = VALUES(discount_total),
       tax_total = VALUES(tax_total),
       total = VALUES(total),
       catalog_version = VALUES(catalog_version),
       created_at_local = VALUES(created_at_local),
       payload_json = VALUES(payload_json),
       synced_at = CURRENT_TIMESTAMP`,
    [
      saleId,
      stationId,
      asText(payload.locationCode, 20) || null,
      asText(payload.ticketType, 60) || 'Ticket CF',
      asText(payload.fiscalLetter, 4) || null,
      asText(payload.fiscalState, 20) || 'Pending',
      asText(payload.fiscalDocumentNumber, 40) || null,
      asIntOrNull(payload.fiscalPointOfSale),
      asText(customer.name, 180) || 'Consumidor Final',
      asText(customer.docType, 10) || null,
      asText(customer.docNumber, 60) || null,
      asNumber(payload.subtotal),
      asNumber(payload.discountTotal),
      asNumber(payload.taxTotal),
      asNumber(payload.total),
      asText(payload.catalogVersion, 60) || null,
      createdAtLocal,
      JSON.stringify(payload),
    ],
  );

  await conn.query('DELETE FROM pos_agent_sale_items WHERE sale_id = ?', [saleId]);
  for (const item of Array.isArray(payload.items) ? payload.items : []) {
    await conn.query(
      `INSERT INTO pos_agent_sale_items
         (sale_id, product_id, sku, name, quantity, unit_price, tax_rate, discount, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        saleId,
        asIntOrNull(item.productId),
        asText(item.sku, 50) || null,
        asText(item.name, 180) || 'Producto',
        asNumber(item.quantity),
        asNumber(item.unitPrice),
        asNumber(item.taxRate),
        asNumber(item.discount),
        asNumber(item.lineTotal),
      ],
    );
  }

  await conn.query('DELETE FROM pos_agent_sale_payments WHERE sale_id = ?', [saleId]);
  for (const payment of Array.isArray(payload.payments) ? payload.payments : []) {
    await conn.query(
      `INSERT INTO pos_agent_sale_payments (sale_id, method, amount, reference)
       VALUES (?, ?, ?, ?)`,
      [
        saleId,
        asText(payment.method, 30) || 'cash',
        asNumber(payment.amount),
        asText(payment.reference, 80) || null,
      ],
    );
  }
}

async function projectFiscalUpdated(conn, stationId, aggregateId, payload) {
  const sale = payload.sale || {};
  const fiscalEvent = payload.fiscalEvent || {};
  const saleId = asText(sale.saleId || aggregateId, 64);
  const fiscalState = asText(sale.fiscalState || fiscalEvent.state, 20) || 'Unknown';

  await conn.query(
    `INSERT INTO pos_agent_sales
       (sale_id, station_id, ticket_type, fiscal_state, fiscal_document_number,
        fiscal_point_of_sale, total, created_at_local, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       fiscal_state = VALUES(fiscal_state),
       fiscal_document_number = VALUES(fiscal_document_number),
       fiscal_point_of_sale = VALUES(fiscal_point_of_sale),
       total = VALUES(total),
       payload_json = VALUES(payload_json),
       synced_at = CURRENT_TIMESTAMP`,
    [
      saleId,
      stationId,
      asText(sale.ticketType, 60) || 'Ticket CF',
      fiscalState,
      asText(sale.fiscalDocumentNumber, 40) || null,
      asIntOrNull(sale.fiscalPointOfSale),
      asNumber(sale.total),
      asDate(sale.createdAtLocal),
      JSON.stringify(sale),
    ],
  );

  if (fiscalEvent && Object.keys(fiscalEvent).length) {
    await projectFiscalEvent(conn, fiscalEvent, fiscalEvent.eventId || `${saleId}-fiscal`);
  }
}

async function projectFiscalEvent(conn, payload, fallbackId) {
  const eventId = asText(payload.eventId || fallbackId, 64);
  if (!eventId) return;

  await conn.query(
    `INSERT IGNORE INTO pos_agent_fiscal_events
       (event_id, sale_id, level, state, message, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      eventId,
      asText(payload.saleId, 64) || null,
      asText(payload.level, 20) || 'info',
      asText(payload.state, 20) || null,
      asText(payload.message, 500) || 'Fiscal event',
      JSON.stringify(payload),
      asDate(payload.createdAt),
    ],
  );
}

async function projectCashSession(conn, eventType, aggregateId, payload) {
  const session = payload.session || payload;
  const sessionId = asText(session.sessionId || aggregateId, 64);
  if (!sessionId) return;

  const status = eventType === 'cash.session.closed'
    ? 'closed'
    : (asText(session.status, 20).toLowerCase() || 'open');
  const closedAt = asNullableDate(session.closedAt || payload.closedAt)
    || (status === 'closed' ? asDate(null) : null);
  const closedBy = asText(session.closedBy || payload.closedBy, 120) || null;
  const closingNumber = asText(session.closingNumber || payload.closingNumber, 40) || null;

  await conn.query(
    `INSERT INTO pos_agent_cash_sessions
       (session_id, station_id, status, opened_at, opened_by, closed_at, closed_by,
        opening_amount, total_sales, sales_count, withdrawn_total, closing_number)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       status = VALUES(status),
       closed_at = VALUES(closed_at),
       closed_by = VALUES(closed_by),
       opening_amount = VALUES(opening_amount),
       total_sales = VALUES(total_sales),
       sales_count = VALUES(sales_count),
       withdrawn_total = VALUES(withdrawn_total),
       closing_number = VALUES(closing_number)`,
    [
      sessionId,
      asText(session.stationId, 60) || 'LOCAL',
      status,
      asDate(session.openedAt),
      asText(session.openedBy, 120) || null,
      closedAt,
      closedBy,
      asNumber(session.openingAmount),
      asNumber(session.totalSales),
      asNumber(session.salesCount),
      asNumber(session.withdrawnTotal),
      closingNumber,
    ],
  );
}

async function projectCashMovement(conn, eventType, aggregateId, payload) {
  const movementId = asText(payload.movementId || aggregateId, 64);
  const sessionId = asText(payload.sessionId, 64);
  if (!movementId || !sessionId) return;

  const type = asText(payload.type, 20)
    || eventType.replace('cash.', '').replace('_report', '_report');
  const amount = asNumber(payload.amount);

  await conn.query(
    `INSERT IGNORE INTO pos_agent_cash_movements
       (movement_id, session_id, type, amount, reason, created_at, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      movementId,
      sessionId,
      type,
      amount,
      asText(payload.reason, 255) || null,
      asDate(payload.createdAt),
      JSON.stringify(payload),
    ],
  );

  if (type === 'withdrawal') {
    await conn.query(
      `UPDATE pos_agent_cash_sessions
          SET withdrawn_total = withdrawn_total + ?
        WHERE session_id = ?`,
      [amount, sessionId],
    );
  }
}

module.exports = { processEvent, processEvents };
