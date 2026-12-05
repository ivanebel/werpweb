/**
 * POS agent event ingestion checks.
 *
 * Run against a development database:
 *   npm run test:pos-agent-events
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const { processEvents } = require('../src/lib/posAgentEventIngest.js');

const suffix = `${Date.now()}`.slice(-8);
const stationId = `TEST-AGENT-${suffix}`;
const saleId = `sale-${suffix}`;
const sessionId = `session-${suffix}`;
const movementId = `movement-${suffix}`;
const zMovementId = `zmovement-${suffix}`;
const fiscalEventId = `fiscal-${suffix}`;
const customerId = `cust-${suffix}`;

const customer = {
  id: customerId,
  name: `Cliente Agente ${suffix}`,
  docType: 'CUIT',
  docNumber: `30-${suffix}-1`,
  vat: 'RI',
  email: `cliente-${suffix}@example.com`,
  phone: '11-5555-0000',
  address: 'Av. Siempreviva 742',
};

const sale = {
  saleId,
  stationId,
  locationCode: 'POS-01',
  catalogVersion: 'test-1',
  ticketType: 'Ticket CF',
  fiscalState: 'Pending',
  customer: {
    id: customerId,
    name: customer.name,
    docType: customer.docType,
    docNumber: customer.docNumber,
  },
  items: [
    {
      productId: '61',
      sku: 'SKU-00060',
      name: '7UP 1500cc',
      quantity: 2,
      unitPrice: 3380,
      taxRate: 21,
      discount: 0,
      lineTotal: 6760,
    },
  ],
  payments: [
    { method: 'cash', amount: 6760 },
  ],
  subtotal: 6760,
  discountTotal: 0,
  taxTotal: 1173.22,
  total: 6760,
  createdAtLocal: '2026-12-05T18:00:00-03:00',
};

const session = {
  sessionId,
  stationId,
  locationCode: 'POS-01',
  status: 'Open',
  openedAt: '2026-12-05T18:00:00-03:00',
  openedBy: 'Tester',
  openingAmount: 0,
  totalSales: 6760,
  salesCount: 1,
  withdrawnTotal: 0,
};

sale.cashSessionId = sessionId;

const events = [
  {
    eventId: `event-customer-${suffix}`,
    type: 'customer.created',
    aggregateId: customerId,
    occurredAt: '2026-12-05T17:59:00-03:00',
    payload: customer,
  },
  {
    eventId: `event-sale-${suffix}`,
    type: 'sale.created',
    aggregateId: saleId,
    occurredAt: '2026-12-05T18:00:00-03:00',
    payload: sale,
  },
  {
    eventId: `event-fiscal-${suffix}`,
    type: 'sale.fiscal_updated',
    aggregateId: saleId,
    occurredAt: '2026-12-05T18:01:00-03:00',
    payload: {
      sale: {
        ...sale,
        fiscalState: 'Printed',
        fiscalDocumentNumber: '12345',
        fiscalPointOfSale: 3,
      },
      fiscalEvent: {
        eventId: fiscalEventId,
        saleId,
        level: 'success',
        state: 'Printed',
        message: 'Printed',
        createdAt: '2026-12-05T18:01:00-03:00',
      },
    },
  },
  {
    eventId: `event-open-${suffix}`,
    type: 'cash.session.opened',
    aggregateId: sessionId,
    occurredAt: '2026-12-05T18:00:00-03:00',
    payload: session,
  },
  {
    eventId: `event-withdraw-${suffix}`,
    type: 'cash.withdrawal',
    aggregateId: movementId,
    occurredAt: '2026-12-05T18:02:00-03:00',
    payload: {
      movementId,
      sessionId,
      locationCode: 'POS-01',
      type: 'withdrawal',
      amount: 100,
      reason: 'Test withdrawal',
      createdAt: '2026-12-05T18:02:00-03:00',
    },
  },
  {
    eventId: `event-z-${suffix}`,
    type: 'cash.z_report',
    aggregateId: zMovementId,
    occurredAt: '2026-12-05T18:03:00-03:00',
    payload: {
      movementId: zMovementId,
      sessionId,
      locationCode: 'POS-01',
      type: 'z_report',
      amount: 0,
      reason: 'Z report',
      createdAt: '2026-12-05T18:03:00-03:00',
    },
  },
  {
    eventId: `event-close-${suffix}`,
    type: 'cash.session.closed',
    aggregateId: sessionId,
    occurredAt: '2026-12-05T18:03:00-03:00',
    payload: {
      session: {
        ...session,
        status: 'Closed',
        closedAt: '2026-12-05T18:03:00-03:00',
        closedBy: 'Tester',
        withdrawnTotal: 100,
        closingNumber: 'Z-TEST',
      },
      report: 'Z',
      closingNumber: 'Z-TEST',
      closedBy: 'Tester',
    },
  },
];

async function cleanup() {
  await db.query('DELETE FROM pos_sales WHERE agent_sale_id = ?', [saleId]);
  await db.query('DELETE FROM pos_cash_sessions WHERE agent_session_id = ?', [sessionId]);
  await db.query('DELETE FROM pos_locations WHERE code = ?', [stationId.slice(0, 20).toUpperCase()]);
  await db.query('DELETE FROM customers WHERE agent_customer_id = ?', [customerId]);
  await db.query('DELETE FROM pos_agent_events WHERE station_id = ?', [stationId]);
  await db.query('DELETE FROM pos_agent_fiscal_events WHERE sale_id = ?', [saleId]);
  await db.query('DELETE FROM pos_agent_sale_payments WHERE sale_id = ?', [saleId]);
  await db.query('DELETE FROM pos_agent_sale_items WHERE sale_id = ?', [saleId]);
  await db.query('DELETE FROM pos_agent_sales WHERE sale_id = ?', [saleId]);
  await db.query('DELETE FROM pos_agent_cash_movements WHERE session_id = ?', [sessionId]);
  await db.query('DELETE FROM pos_agent_cash_sessions WHERE session_id = ?', [sessionId]);
}

await db.initDb();
try {
  await cleanup();

  const first = await processEvents(stationId, events);
  assert.equal(first.length, events.length);
  assert.ok(first.every((result) => result.status === 'accepted'));

  const storedSale = await db.one(
    'SELECT fiscal_state, total, customer_name FROM pos_agent_sales WHERE sale_id = ?',
    [saleId],
  );
  assert.equal(storedSale.fiscal_state, 'Printed');
  assert.equal(Number(storedSale.total), 6760);
  assert.equal(storedSale.customer_name, customer.name);

  const reportSale = await db.one(
    `SELECT id, pos_id, ticket_type, ticket_number, total, customer_name, payment_method,
            sale_date, agent_cash_session_id
       FROM pos_sales WHERE agent_sale_id = ?`,
    [saleId],
  );
  assert.ok(reportSale, 'agent sale should be consolidated into pos_sales');
  assert.equal(Number(reportSale.total), 6760);
  assert.equal(reportSale.customer_name, customer.name);
  assert.equal(reportSale.ticket_number, '12345');
  assert.equal(reportSale.sale_date, '2026-12-05 18:00:00');
  assert.equal(reportSale.agent_cash_session_id, sessionId);
  const reportItemCount = await db.scalar(
    'SELECT COUNT(*) FROM pos_sale_items WHERE sale_id = ?',
    [reportSale.id],
  );
  assert.equal(Number(reportItemCount), 1);

  const storedCustomer = await db.one(
    `SELECT company_name, tax_id, tax_id_type, vat_situation, email, phone
       FROM customers WHERE agent_customer_id = ?`,
    [customerId],
  );
  assert.ok(storedCustomer, 'agent customer should be consolidated into customers');
  assert.equal(storedCustomer.company_name, customer.name);
  assert.equal(storedCustomer.tax_id, customer.docNumber);
  assert.equal(storedCustomer.tax_id_type, 'CUIT');
  assert.equal(storedCustomer.vat_situation, 'RI');
  assert.equal(storedCustomer.email, customer.email);

  const itemCount = await db.scalar('SELECT COUNT(*) FROM pos_agent_sale_items WHERE sale_id = ?', [saleId]);
  assert.equal(Number(itemCount), 1);
  const paymentCount = await db.scalar('SELECT COUNT(*) FROM pos_agent_sale_payments WHERE sale_id = ?', [saleId]);
  assert.equal(Number(paymentCount), 1);

  const storedSession = await db.one(
    'SELECT status, location_code, withdrawn_total, closing_number FROM pos_agent_cash_sessions WHERE session_id = ?',
    [sessionId],
  );
  assert.equal(storedSession.status, 'closed');
  assert.equal(storedSession.location_code, 'POS-01');
  assert.equal(Number(storedSession.withdrawn_total), 100);
  assert.equal(storedSession.closing_number, 'Z-TEST');

  const movement = await db.one(
    'SELECT type, amount FROM pos_agent_cash_movements WHERE movement_id = ?',
    [movementId],
  );
  assert.equal(movement.type, 'withdrawal');
  assert.equal(Number(movement.amount), 100);

  const reportSession = await db.one(
    `SELECT pos_id, status, total_sales, sales_count, withdrawn_total, closing_number
       FROM pos_cash_sessions WHERE agent_session_id = ?`,
    [sessionId],
  );
  assert.ok(reportSession, 'agent cash session should be consolidated into pos_cash_sessions');
  const pos1 = await db.one('SELECT id FROM pos_locations WHERE code = ?', ['POS-01']);
  assert.ok(pos1, 'expected POS-01 to exist');
  assert.equal(Number(reportSession.pos_id), Number(pos1.id));
  assert.equal(reportSession.status, 'closed');
  assert.equal(Number(reportSession.total_sales), 6760);
  assert.equal(Number(reportSession.sales_count), 1);
  assert.equal(Number(reportSession.withdrawn_total), 100);
  assert.equal(reportSession.closing_number, 'Z-TEST');

  const reportWithdrawal = await db.one(
    `SELECT m.type, m.amount
       FROM pos_cash_movements m
       JOIN pos_cash_sessions s ON s.id = m.session_id
      WHERE s.agent_session_id = ? AND m.agent_movement_id = ?`,
    [sessionId, movementId],
  );
  assert.equal(reportWithdrawal.type, 'withdrawal');
  assert.equal(Number(reportWithdrawal.amount), 100);

  const reportZ = await db.one(
    `SELECT m.type FROM pos_cash_movements m
       JOIN pos_cash_sessions s ON s.id = m.session_id
      WHERE s.agent_session_id = ? AND m.agent_movement_id = ?`,
    [sessionId, zMovementId],
  );
  assert.equal(reportZ.type, 'z_report');

  const fiscal = await db.one(
    'SELECT state FROM pos_agent_fiscal_events WHERE event_id = ?',
    [fiscalEventId],
  );
  assert.equal(fiscal.state, 'Printed');

  const second = await processEvents(stationId, events);
  assert.ok(second.every((result) => result.status === 'duplicate'));

  const eventCount = await db.scalar('SELECT COUNT(*) FROM pos_agent_events WHERE station_id = ?', [stationId]);
  assert.equal(Number(eventCount), events.length);

  console.log(`[test:pos-agent-events] ok events=${events.length} sale=${saleId}`);
} finally {
  await cleanup();
  await db.closeDb();
}
