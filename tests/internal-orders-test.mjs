/**
 * Internal order ingestion checks.
 *
 * Run against a development database:
 *   npm run test:internal-orders
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const { processEvents } = require('../src/lib/posAgentEventIngest.js');

const suffix = `${Date.now()}`.slice(-8);
const stationId = `TEST-ORDER-${suffix}`;
const orderId = `order-${suffix}`;
const requestedAt = '2026-12-05T18:00:00-03:00';

function event(version, order, eventSuffix) {
  return {
    eventId: `event-order-${suffix}-${eventSuffix}`,
    type: 'internal_order.saved',
    aggregateId: `${orderId}:r${version}`,
    occurredAt: requestedAt,
    payload: { order, revision: version },
  };
}

const baseOrder = {
  orderId,
  stationId,
  locationCode: 'POS-01',
  status: 'submitted',
  requestedAt,
  requestedBy: 'Tester',
  notes: 'Pedido de prueba',
  items: [
    {
      lineNo: 1,
      kind: 'product',
      productId: 44,
      sku: 'SKU-00044',
      brand: 'La Serenísima',
      name: 'Leche Entera Sachet 1L',
      unit: 'pack',
      quantity: 2,
      packSize: 12,
    },
    {
      lineNo: 2,
      kind: 'supply',
      supplyId: 1,
      sku: 'BOLSA',
      name: 'Bolsas',
      unit: 'un',
      quantity: 100,
    },
  ],
};

async function cleanup() {
  await db.query('DELETE FROM internal_orders WHERE agent_order_id = ?', [orderId]);
  await db.query('DELETE FROM pos_agent_events WHERE station_id = ?', [stationId]);
}

await db.initDb();
try {
  await cleanup();

  const first = await processEvents(stationId, [event(1, baseOrder, 'r1')]);
  assert.equal(first[0].status, 'accepted');

  const stored = await db.one(
    `SELECT id, order_no, pos_id, status, line_count, requested_at, requested_by, notes
       FROM internal_orders WHERE agent_order_id = ?`,
    [orderId],
  );
  assert.ok(stored, 'internal order should be consolidated');
  assert.match(stored.order_no, /^PI-\d{4}-\d{4}$/);
  assert.equal(stored.status, 'submitted');
  assert.equal(Number(stored.line_count), 2);
  assert.equal(stored.requested_at, '2026-12-05 18:00:00');
  assert.equal(stored.requested_by, 'Tester');
  const pos1 = await db.one('SELECT id FROM pos_locations WHERE code = ?', ['POS-01']);
  assert.equal(Number(stored.pos_id), Number(pos1.id));

  const items = await db.query(
    'SELECT kind, product_id, supply_id, name, unit, quantity, pack_size FROM internal_order_items WHERE order_id = ? ORDER BY line_no',
    [stored.id],
  );
  assert.equal(items.length, 2);
  assert.equal(items[0].kind, 'product');
  assert.equal(Number(items[0].product_id), 44);
  assert.equal(items[0].unit, 'pack');
  assert.equal(Number(items[0].quantity), 2);
  assert.equal(Number(items[0].pack_size), 12);
  assert.equal(items[1].kind, 'supply');
  assert.equal(Number(items[1].supply_id), 1);
  assert.equal(Number(items[1].quantity), 100);

  const updatedOrder = {
    ...baseOrder,
    notes: 'Pedido actualizado',
    items: [
      { ...baseOrder.items[0], quantity: 3 },
      baseOrder.items[1],
      {
        lineNo: 3,
        kind: 'supply',
        supplyId: 2,
        sku: 'CINTA',
        name: 'Cinta adhesiva',
        unit: 'un',
        quantity: 5,
      },
    ],
  };
  const second = await processEvents(stationId, [event(2, updatedOrder, 'r2')]);
  assert.equal(second[0].status, 'accepted');

  const updated = await db.one(
    'SELECT id, status, line_count, notes FROM internal_orders WHERE agent_order_id = ?',
    [orderId],
  );
  assert.equal(Number(updated.line_count), 3);
  assert.equal(updated.notes, 'Pedido actualizado');
  const updatedItems = await db.query(
    'SELECT name, quantity FROM internal_order_items WHERE order_id = ? ORDER BY line_no',
    [updated.id],
  );
  assert.equal(updatedItems.length, 3);
  assert.equal(Number(updatedItems[0].quantity), 3);

  const cancelledOrder = { ...updatedOrder, status: 'cancelled' };
  const third = await processEvents(stationId, [event(3, cancelledOrder, 'r3')]);
  assert.equal(third[0].status, 'accepted');
  const cancelled = await db.one(
    'SELECT status FROM internal_orders WHERE agent_order_id = ?',
    [orderId],
  );
  assert.equal(cancelled.status, 'cancelled');

  const duplicate = await processEvents(stationId, [event(3, cancelledOrder, 'r3')]);
  assert.equal(duplicate[0].status, 'duplicate');

  console.log(`[test:internal-orders] ok order=${stored.order_no} lines=${updatedItems.length}`);
} finally {
  await cleanup();
  await db.closeDb();
}
