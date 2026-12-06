/**
 * POS catalog snapshot checks.
 *
 * Run against a development database:
 *   npm run test:pos-catalog
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const { buildSnapshot } = require('../src/lib/posCatalogSnapshot.js');

await db.initDb();
try {
  const snapshot = await buildSnapshot();

  assert.equal(snapshot.source, 'erp');
  assert.match(snapshot.catalogVersion, /^real-\d{14}-s\d+$/);
  assert.ok(snapshot.products.length > 0, 'expected sellable products');
  assert.ok(
    snapshot.products.every((product) => (
      product.id
      && product.name
      && product.unit
      && Number.isFinite(product.price)
      && typeof product.weighted === 'boolean'
      && typeof product.inStock === 'boolean'
      && Number(product.unitsPerPack) >= 1
    )),
    'every product must have the normalized fields',
  );

  assert.ok(Array.isArray(snapshot.supplies) && snapshot.supplies.length >= 3, 'expected internal supplies');
  assert.ok(
    snapshot.supplies.every((supply) => supply.id && supply.name && supply.unit),
    'every supply must have the normalized fields',
  );

  const defaultCustomer = snapshot.customers.find((customer) => customer.isDefault);
  assert.ok(defaultCustomer, 'expected a default customer');
  assert.equal(defaultCustomer.name, 'CONSUMIDOR FINAL');
  assert.equal(defaultCustomer.docType, '');
  assert.equal(defaultCustomer.docNumber, '');

  assert.ok(
    snapshot.customers
      .filter((customer) => !customer.isDefault)
      .every((customer) => ['CUIT', 'CUIL', 'DNI'].includes(customer.docType)),
    'every fiscal customer must have a valid document type',
  );

  assert.ok(snapshot.categories.length > 0);
  assert.ok(snapshot.favorites.length > 0);
  assert.ok(snapshot.favorites.every((id) => snapshot.products.some((product) => product.id === id)));
  assert.equal(snapshot.documentTypes.length, 7);
  assert.equal(snapshot.paymentMethods.length, 5);

  const pos2 = await buildSnapshot({ locationCode: 'POS-02' });
  assert.equal(pos2.store.locationCode, 'POS-02');
  assert.match(pos2.catalogVersion, /-POS-02$/);
  assert.ok(Array.isArray(pos2.locations) && pos2.locations.length >= 3);

  await assert.rejects(
    () => buildSnapshot({ locationCode: 'DOES-NOT-EXIST' }),
    /not active or does not exist/,
  );

  for (const sale of snapshot.recentSales) {
    assert.ok(sale.id && sale.type && sale.number);
    assert.ok(Number.isFinite(sale.total));
    assert.ok(Array.isArray(sale.items));
  }

  console.log(`[test:pos-catalog] ok products=${snapshot.products.length} customers=${snapshot.customers.length} sales=${snapshot.recentSales.length}`);
} finally {
  await db.closeDb();
}
