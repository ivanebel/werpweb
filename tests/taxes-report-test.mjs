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
let vatLevyId = null;
let posLocationId = null;
let posSaleId = null;
let originalIncludePos = null;
const billNumbers = [`TST-TAX-${suffix}-A`, `TST-TAX-${suffix}-B`, `TST-TAX-${suffix}-NF`];
let nonFiscalInvoiceId = null;
const posTicketNumber = `TST-POS-${suffix}`;

const cleanup = async () => {
  if (posSaleId) await db.query('DELETE FROM pos_sales WHERE id = ?', [posSaleId]);
  if (posLocationId) await db.query('DELETE FROM pos_locations WHERE id = ?', [posLocationId]);
  await db.query('DELETE FROM purchase_invoices WHERE bill_no IN (?, ?, ?)', billNumbers);
  if (vatLevyId) await db.query('DELETE FROM tax_levies WHERE id = ?', [vatLevyId]);
  if (levyId) await db.query('DELETE FROM tax_levies WHERE id = ?', [levyId]);
  if (supplierId) await db.query('DELETE FROM suppliers WHERE id = ?', [supplierId]);
  if (jurisdictionId) await db.query('DELETE FROM tax_jurisdictions WHERE id = ?', [jurisdictionId]);
  if (originalIncludePos !== null) {
    await db.query('UPDATE tax_settings SET include_pos_sales = ? WHERE id = 1', [originalIncludePos]);
  }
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

  // A VAT perception on a purchase invoice is a VAT credit, not an IIBB levy.
  const vatLevy = await db.query(
    `INSERT INTO tax_levies
       (code, name, levy_type, tax_type, jurisdiction_id, default_percentage, status)
     VALUES (?, 'PercepciA3n IVA Test', 'levy', 'vat', NULL, 1, 'active')`,
    [`TV${suffix.slice(-4)}`],
  );
  vatLevyId = vatLevy.insertId;

  const invoice = await db.query(
    `INSERT INTO purchase_invoices
       (bill_no, supplier_id, invoice_date, status, subtotal, discount_total, tax_total, levy_total, total)
     VALUES (?, ?, ?, 'received', 48233760.83, 0, 10129089.78, 1447016.36, 59809866.97)`,
    [billNumbers[0], supplierId, range.from],
  );

  await db.query(
    `INSERT INTO purchase_invoice_levies
       (invoice_id, levy_id, code, name, tax_type, jurisdiction_id, jurisdiction_code,
        jurisdiction_name, percentage, base_amount, amount, certificate_number, sort_order)
     VALUES (?, ?, ?, 'Percepción IIBB Test', 'other', NULL, NULL, NULL, 3, 48230545.33, 1446916.36, 'CERT-IIBB-TEST', 0)`,
    [invoice.insertId, levyId, `T9${suffix.slice(-4)}`],
  );
  await db.query(
    `INSERT INTO purchase_invoice_levies
       (invoice_id, levy_id, code, name, tax_type, jurisdiction_id, jurisdiction_code,
        jurisdiction_name, percentage, base_amount, amount, certificate_number, sort_order)
     VALUES (?, ?, ?, 'PercepciA3n IVA Test', 'vat', NULL, NULL, NULL, 1, 10000, 100, 'CERT-VAT-TEST', 1)`,
    [invoice.insertId, vatLevyId, `TV${suffix.slice(-4)}`],
  );

  // A draft invoice must be reported as missing from the tax position.
  await db.query(
    `INSERT INTO purchase_invoices
       (bill_no, supplier_id, invoice_date, status, subtotal, discount_total, tax_total, levy_total, total)
     VALUES (?, ?, ?, 'draft', 1000, 0, 210, 0, 1210)`,
    [billNumbers[1], supplierId, range.from],
  );

  // A non-fiscal document must be excluded from VAT, perceptions and levies
  // until it is converted into a fiscal document.
  const nonFiscalInvoice = await db.query(
    `INSERT INTO purchase_invoices
       (bill_no, supplier_id, invoice_date, status, document_type_code,
        subtotal, discount_total, tax_total, levy_total, total)
     VALUES (?, ?, ?, 'received', 999, 1000, 0, 210, 50, 1260)`,
    [billNumbers[2], supplierId, range.from],
  );
  nonFiscalInvoiceId = nonFiscalInvoice.insertId;
  await db.query(
    `INSERT INTO purchase_invoice_levies
       (invoice_id, levy_id, code, name, tax_type, jurisdiction_id, jurisdiction_code,
        jurisdiction_name, percentage, base_amount, amount, certificate_number, sort_order)
     VALUES (?, ?, ?, 'Percepción IIBB no fiscal', 'iibb', ?, NULL, NULL, 5, 1000, 50, NULL, 0)`,
    [nonFiscalInvoiceId, levyId, `T9${suffix.slice(-4)}`, jurisdictionId],
  );
  await db.query(
    `INSERT INTO purchase_invoice_perceptions
       (invoice_id, jurisdiction_id, amount, reference, certificate_number)
     VALUES (?, ?, 50, 'NON-FISCAL-TEST', NULL)`,
    [nonFiscalInvoiceId, jurisdictionId],
  );

  // A POS sale with a 21% line must be included in VAT and IIBB when enabled.
  const setting = await db.one('SELECT include_pos_sales FROM tax_settings WHERE id = 1');
  originalIncludePos = setting ? Number(setting.include_pos_sales) : null;
  await db.query(
    `INSERT INTO tax_settings (id, include_pos_sales) VALUES (1, 1)
     ON DUPLICATE KEY UPDATE include_pos_sales = 1`,
  );
  const posLocation = await db.query(
    `INSERT INTO pos_locations (code, name, status)
     VALUES (?, 'Tax report test POS', 'active')`,
    [`TP-${suffix}`],
  );
  posLocationId = posLocation.insertId;
  const posSale = await db.query(
    `INSERT INTO pos_sales
       (pos_id, ticket_type, ticket_number, sale_date, payment_method, subtotal, tax_total, total)
     VALUES (?, 'Ticket', ?, ?, 'cash', 1210, 210, 1210)`,
    [posLocationId, posTicketNumber, `${range.from} 10:00:00`],
  );
  posSaleId = posSale.insertId;
  await db.query(
    `INSERT INTO pos_sale_items
       (sale_id, description, quantity, unit_price, tax_rate, line_total)
     VALUES (?, 'POS test item', 1, 1210, 21, 1210)`,
    [posSaleId],
  );

  const report = await taxes.buildTaxReport(range.from, range.to);
  const iibbRow = report.iibb.rows.find((row) => row.jurisdiction_id === jurisdictionId);

  assert.equal(
    report.purchases.invoices.some((row) => Number(row.id) === nonFiscalInvoiceId),
    false,
    'non-fiscal purchase documents must not appear as taxable purchases',
  );
  assert.equal(
    report.levies.rows.some((row) => Number(row.invoice_id) === nonFiscalInvoiceId),
    false,
    'non-fiscal purchase levies must be excluded from the tax report',
  );
  assert.equal(
    report.perceptions.rows.some((row) => Number(row.invoice_id) === nonFiscalInvoiceId),
    false,
    'non-fiscal purchase perceptions must be excluded from the tax report',
  );
  assert.equal(report.purchases.nonFiscal.count >= 1, true);
  assert.equal(report.alerts.some((alert) => alert.code === 'non_fiscal_purchases'), true);

  assert.ok(iibbRow, 'jurisdiction row should exist');
  assert.equal(iibbRow.levies, 1446916.36);
  assert.equal(report.levies.iibb >= 1446916.36, true);
  assert.equal(report.levies.inferred_iibb_count >= 1, true);
  assert.equal(report.levies.rows.some((row) => row.classification_inferred), true);
  assert.equal(report.levies.vat >= 100, true);
  assert.equal(report.vat.purchaseLevies >= 100, true);
  assert.ok(
    report.levies.rows.some((row) => row.certificate_number === 'CERT-IIBB-TEST'),
    'purchase levy certificates should be available in the tax report',
  );
  assert.ok(
    report.levies.rows.some((row) => row.certificate_number === 'CERT-VAT-TEST'),
    'VAT perception certificates should be available in the tax report',
  );
  assert.equal(
    report.vat.net,
    taxes.round2(report.vat.output - report.vat.input - report.vat.purchaseLevies - report.vat.withholdings),
  );
  assert.equal(report.alerts.some((alert) => alert.code === 'inferred_iibb_levies'), true);
  assert.equal(report.purchases.draft.count >= 1, true);
  assert.equal(report.alerts.some((alert) => alert.code === 'draft_purchases'), true);
  assert.equal(report.sales.pos.included, true);
  const posRow = report.sales.pos.rows.find((sale) => sale.ticket_number === posTicketNumber);
  assert.ok(posRow, 'POS sale should appear in the tax report');
  assert.equal(posRow.net, 1000);
  assert.equal(posRow.vat, 210);
  assert.ok(report.sales.pos.net >= 1000);
  assert.ok(report.sales.net >= report.sales.pos.net);

  // When the setting is off the POS rows are still visible but excluded from
  // the tax bases and VAT.
  await db.query('UPDATE tax_settings SET include_pos_sales = 0 WHERE id = 1');
  const excludedReport = await taxes.buildTaxReport(range.from, range.to);
  assert.equal(excludedReport.sales.pos.included, false);
  assert.equal(excludedReport.sales.net, excludedReport.sales.invoiceNet);
  assert.equal(excludedReport.alerts.some((alert) => alert.code === 'pos_sales_excluded'), true);

  console.log('Tax report checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup().catch((error) => console.error('cleanup failed:', error.message));
    await db.closeDb().catch(() => {});
  });
