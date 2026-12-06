'use strict';

const { withTransaction } = require('../db');
const { nextNumber } = require('./sequences');
const { asLocalDateTime } = require('./posLocalTime');
const {
  consolidateSale,
  consolidateCashSession,
  consolidateCashMovement,
  ensureReportLocation,
} = require('./posAgentConsolidation');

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

function asNullableLocalDateTime(value) {
  if (!value) return null;
  return asLocalDateTime(value);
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
      await consolidateCashSession(
        conn,
        stationId,
        eventType,
        aggregateId,
        payload.session ? { ...payload, ...payload.session } : payload,
      );
      break;
    case 'cash.withdrawal':
    case 'cash.x_report':
    case 'cash.z_report':
    case 'cash.movement':
      await projectCashMovement(conn, eventType, aggregateId, payload);
      await consolidateCashMovement(conn, stationId, eventType, aggregateId, payload);
      break;
    case 'customer.created':
    case 'customer.updated':
      await projectCustomer(conn, aggregateId, payload);
      break;
    case 'internal_order.saved':
      await projectInternalOrder(conn, stationId, payload);
      break;
    default:
      // Unknown events are stored for forward compatibility, without a projection.
      break;
  }
}

async function projectSale(conn, stationId, aggregateId, payload) {
  const saleId = asText(payload.saleId || aggregateId, 64);
  const customer = payload.customer || {};
  const createdAtLocal = asLocalDateTime(payload.createdAtLocal);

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

  await consolidateSale(conn, stationId, saleId, payload);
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
      asLocalDateTime(sale.createdAtLocal),
      JSON.stringify(sale),
    ],
  );

  if (fiscalEvent && Object.keys(fiscalEvent).length) {
    await projectFiscalEvent(conn, fiscalEvent, fiscalEvent.eventId || `${saleId}-fiscal`);
  }

  await consolidateSale(conn, stationId, saleId, sale);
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
      asLocalDateTime(payload.createdAt),
    ],
  );
}

async function projectCustomer(conn, aggregateId, payload) {
  const agentCustomerId = asText(payload.customerId || payload.id || aggregateId, 64);
  const name = asText(payload.name || payload.companyName, 180);
  if (!agentCustomerId || !name) return;

  const docType = normalizeDocType(payload.docType);
  const docNumber = asText(payload.docNumber || payload.taxId, 60) || null;
  const vatSituation = normalizeVatSituation(payload.vat || payload.vatSituation);
  const email = asText(payload.email, 190) || null;
  const phone = asText(payload.phone, 40) || null;
  const address = asText(payload.address || payload.addressLine1, 190) || null;

  const [linked] = await conn.query(
    'SELECT id FROM customers WHERE agent_customer_id = ? LIMIT 1',
    [agentCustomerId],
  );

  if (linked.length) {
    await updateCustomer(conn, linked[0].id, {
      agentCustomerId,
      name,
      docType,
      docNumber,
      vatSituation,
      email,
      phone,
      address,
    });
    return;
  }

  if (docNumber) {
    const [sameDocument] = await conn.query(
      'SELECT id FROM customers WHERE tax_id = ? LIMIT 1',
      [docNumber],
    );
    if (sameDocument.length) {
      await updateCustomer(conn, sameDocument[0].id, {
        agentCustomerId,
        name,
        docType,
        docNumber,
        vatSituation,
        email,
        phone,
        address,
      });
      return;
    }
  }

  const customerNo = await nextNumber({
    prefix: 'CUS',
    table: 'customers',
    column: 'customer_no',
    year: false,
    pad: 5,
    conn,
  });

  await conn.query(
    `INSERT INTO customers
       (customer_no, agent_customer_id, company_name, email, phone, address_line1,
        country, tax_id, tax_id_type, vat_situation, payment_terms, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Net 30', 'active')`,
    [
      customerNo,
      agentCustomerId,
      name,
      email,
      phone,
      address,
      'Argentina',
      docNumber,
      docType,
      vatSituation,
    ],
  );
}

async function updateCustomer(conn, customerId, data) {
  await conn.query(
    `UPDATE customers
        SET agent_customer_id = ?,
            company_name = ?,
            tax_id_type = ?,
            tax_id = COALESCE(?, tax_id),
            vat_situation = ?,
            email = COALESCE(?, email),
            phone = COALESCE(?, phone),
            address_line1 = COALESCE(?, address_line1),
            updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`,
    [
      data.agentCustomerId,
      data.name,
      data.docType,
      data.docNumber,
      data.vatSituation,
      data.email,
      data.phone,
      data.address,
      customerId,
    ],
  );
}

function normalizeDocType(value) {
  const raw = asText(value, 10).toUpperCase();
  return raw === 'CUIL' || raw === 'DNI' ? raw : 'CUIT';
}

function normalizeVatSituation(value) {
  const raw = asText(value, 60).toUpperCase();
  if (raw === 'RI' || raw === 'RM' || raw === 'CF' || raw === 'EX') return raw;
  if (raw.includes('INSCRIPTO')) return 'RI';
  if (raw.includes('MONOTRIB')) return 'RM';
  if (raw.includes('EXENTO')) return 'EX';
  return 'CF';
}

async function projectInternalOrder(conn, stationId, payload) {
  const order = payload.order || payload;
  const agentOrderId = asText(order.orderId || order.id || payload.aggregateId, 64);
  if (!agentOrderId) return;

  const posId = await ensureReportLocation(conn, stationId, order.locationCode);
  const incomingStatus = normalizeInternalOrderStatus(order.status);
  const requestedAt = asLocalDateTime(order.requestedAt || order.createdAt);
  const requestedBy = asText(order.requestedBy, 120) || null;
  const notes = asText(order.notes, 5000) || null;
  const items = Array.isArray(order.items) ? order.items.slice(0, 200) : [];
  const status = incomingStatus;

  const [existing] = await conn.query(
    'SELECT id, status FROM internal_orders WHERE agent_order_id = ? LIMIT 1',
    [agentOrderId],
  );

  let orderId;
  if (existing.length) {
    orderId = Number(existing[0].id);
    const currentStatus = asText(existing[0].status, 20);
    const nextStatus = ['processing', 'printed'].includes(currentStatus)
      ? currentStatus
      : status;
    await conn.query(
      `UPDATE internal_orders
          SET pos_id = ?, station_id = ?, status = ?, requested_at = ?,
              requested_by = ?, notes = ?, line_count = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
      [
        posId,
        asText(stationId, 60) || 'LOCAL',
        nextStatus,
        requestedAt,
        requestedBy,
        notes,
        items.length,
        orderId,
      ],
    );
  } else {
    const orderNo = await nextNumber({
      prefix: 'PI',
      table: 'internal_orders',
      column: 'order_no',
      year: true,
      pad: 4,
      conn,
    });
    const [insert] = await conn.query(
      `INSERT INTO internal_orders
         (order_no, agent_order_id, pos_id, station_id, status, requested_at,
          requested_by, notes, line_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        orderNo,
        agentOrderId,
        posId,
        asText(stationId, 60) || 'LOCAL',
        status,
        requestedAt,
        requestedBy,
        notes,
        items.length,
      ],
    );
    orderId = Number(insert.insertId);
  }

  const productIds = [...new Set(
    items
      .filter((item) => asText(item.kind, 20) !== 'supply')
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

  const supplyIds = [...new Set(
    items
      .filter((item) => asText(item.kind, 20) === 'supply')
      .map((item) => asIntOrNull(item.supplyId))
      .filter((value) => value !== null),
  )];
  const validSupplies = new Set();
  if (supplyIds.length) {
    const [supplies] = await conn.query(
      `SELECT id FROM internal_supplies WHERE id IN (${supplyIds.map(() => '?').join(',')})`,
      supplyIds,
    );
    supplies.forEach((supply) => validSupplies.add(Number(supply.id)));
  }

  await conn.query('DELETE FROM internal_order_items WHERE order_id = ?', [orderId]);
  let lineNo = 0;
  for (const item of items) {
    lineNo += 1;
    const kind = asText(item.kind, 20) === 'supply' ? 'supply' : 'product';
    const productId = asIntOrNull(item.productId);
    const supplyId = asIntOrNull(item.supplyId);
    await conn.query(
      `INSERT INTO internal_order_items
         (order_id, line_no, kind, product_id, supply_id, sku, brand, name,
          unit, quantity, pack_size, sent_quantity, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        orderId,
        lineNo,
        kind,
        kind === 'product' && productId !== null && validProducts.has(productId) ? productId : null,
        kind === 'supply' && supplyId !== null && validSupplies.has(supplyId) ? supplyId : null,
        asText(item.sku, 50) || null,
        asText(item.brand, 120) || null,
        asText(item.name, 180) || 'Producto',
        asText(item.unit, 20) || 'un',
        asNumber(item.quantity),
        asIntOrNull(item.packSize),
        item.sentQuantity === null || item.sentQuantity === undefined
          ? null
          : asNumber(item.sentQuantity),
        asText(item.notes, 255) || null,
      ],
    );
  }
}

function normalizeInternalOrderStatus(value) {
  const raw = asText(value, 20).toLowerCase();
  return ['submitted', 'processing', 'printed', 'cancelled'].includes(raw) ? raw : 'submitted';
}

async function projectCashSession(conn, eventType, aggregateId, payload) {
  const session = payload.session || payload;
  const sessionId = asText(session.sessionId || aggregateId, 64);
  if (!sessionId) return;

  const status = eventType === 'cash.session.closed'
    ? 'closed'
    : (asText(session.status, 20).toLowerCase() || 'open');
  const closedAt = asNullableLocalDateTime(session.closedAt || payload.closedAt)
    || (status === 'closed' ? asLocalDateTime(null) : null);
  const closedBy = asText(session.closedBy || payload.closedBy, 120) || null;
  const closingNumber = asText(session.closingNumber || payload.closingNumber, 40) || null;

  await conn.query(
    `INSERT INTO pos_agent_cash_sessions
       (session_id, station_id, location_code, status, opened_at, opened_by, closed_at, closed_by,
        opening_amount, total_sales, sales_count, withdrawn_total, closing_number)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       location_code = VALUES(location_code),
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
      asText(session.locationCode, 20) || null,
      status,
      asLocalDateTime(session.openedAt),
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
      asLocalDateTime(payload.createdAt),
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
