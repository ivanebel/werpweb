/**
 * Database checks for purchase levy classification in the tax report.
 *
 * Run against a development database:
 *   npm run test:taxes-report
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const taxes = require('../src/lib/taxes.js');

const suffix = `${Date.now()}`.slice(-8);
const today = new Date().toISOString().slice(0, 10);
const range = taxes.monthRange(today, 0);
let supplierId = null;
let jurisdictionId = null;
let levyId = null;
const billNumbers = [`TST-TAX-${suffix}-A`, `TST-TAX-${suffix}-B`];

const cleanup = async () => {
  await db.query('DELETE FROM purchase_invoices WHERE bill_no IN (?, ?)', billNumbers);
  if (levyId) await db.query('DELETE FROM tax_levies WHERE id = ?', [levyId]);
  if (supplierId) await db.query('DELETE FROM suppliers WHERE id = ?', [supplierId]);
  if (jurisdictionId) await db.query('DELETE FROM tax_jurisdictions WHERE id = ?', [jurisdictionId]);
};

(async () => {
  await db.initDb();

  const supplier = await db.query(
    'INSERT INTO suppliers (supplier_no, company_name) VALUES (?, ?)',
    [`TST-TAX-${suffix}`, 'Tax report test supplier'],
  );
  supplierId = supplier.insertId;

  const jurisdiction = await db.query(
    `INSERT INTO tax_jurisdictions (code, name, sales_share, iibb_rate, municipal_rate, status)
     VALUES (?, ?, 100, 4.5, 0, 'active')`,
    [`T9${suffix.slice(-4)}`, 'Test IIBB jurisdiction'],
  );
  jurisdictionId = jurisdiction.insertId;

  // The levy definition is intentionally legacy: tax_type "other" but the
  // name identifies an IIBB perception.
  const levy = await db.query(
    `INSERT INTO tax_levies
       (code, name, levy_type, tax_type, jurisdiction_id, default_percentage, status)
     VALUES (?, 'Percepción IIBB Test', 'levy', 'other', ?, 3, 'active')`,
    [`T9${suffix.slice(-4)}`, jurisdictionId],
  );
  levyId = levy.insertId;

  const invoice = await db.query(
    `INSERT INTO purchase_invoices
       (bill_no, supplier_id, invoice_date, status, subtotal, discount_total, tax_total, levy_total, total)
     VALUES (?, ?, ?, 'received', 48233760.83, 0, 10129089.78, 1446916.36, 59809766.97)`,
    [billNumbers[0], supplierId, range.from],
  );

  await db.query(
    `INSERT INTO purchase_invoice_levies
       (invoice_id, levy_id, code, name, tax_type, jurisdiction_id, jurisdiction_code,
        jurisdiction_name, percentage, base_amount, amount, sort_order)
     VALUES (?, ?, ?, 'Percepción IIBB Test', 'other', NULL, NULL, NULL, 3, 48230545.33, 1446916.36, 0)`,
    [invoice.insertId, levyId, `T9${suffix.slice(-4)}`],
  );

  // A draft invoice must be reported as missing from the tax position.
  await db.query(
    `INSERT INTO purchase_invoices
       (bill_no, supplier_id, invoice_date, status, subtotal, discount_total, tax_total, levy_total, total)
     VALUES (?, ?, ?, 'draft', 1000, 0, 210, 0, 1210)`,
    [billNumbers[1], supplierId, range.from],
  );

  const report = await taxes.buildTaxReport(range.from, range.to);
  const iibbRow = report.iibb.rows.find((row) => row.jurisdiction_id === jurisdictionId);

  assert.ok(iibbRow, 'jurisdiction row should exist');
  assert.equal(iibbRow.levies, 1446916.36);
  assert.equal(report.levies.iibb >= 1446916.36, true);
  assert.equal(report.levies.inferred_iibb_count >= 1, true);
  assert.equal(report.levies.rows.some((row) => row.classification_inferred), true);
  assert.equal(report.alerts.some((alert) => alert.code === 'inferred_iibb_levies'), true);
  assert.equal(report.purchases.draft.count >= 1, true);
  assert.equal(report.alerts.some((alert) => alert.code === 'draft_purchases'), true);

  console.log('Tax report purchase levy checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup().catch((error) => console.error('cleanup failed:', error.message));
    await db.closeDb().catch(() => {});
  });
