/**
 * Unit checks for the tax-reporting helpers.
 *
 * These do not touch the database. Run with:
 *   npm run test:taxes
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const taxes = require('../src/lib/taxes.js');

assert.deepEqual(taxes.monthRange('2026-10-15', 0), { from: '2026-10-01', to: '2026-10-31' });
assert.deepEqual(taxes.monthRange('2026-01-15', -1), { from: '2025-12-01', to: '2025-12-31' });
assert.deepEqual(taxes.monthRange('2024-02-10', 0), { from: '2024-02-01', to: '2024-02-29' });
assert.deepEqual(taxes.normalizeRange('2026-11-01', '2026-10-01'), {
  from: '2026-10-01',
  to: '2026-11-01',
});
assert.deepEqual(taxes.normalizeRange('bad', 'bad'), taxes.monthRange(undefined, 0));

assert.equal(taxes.isNonFiscalDocumentType(999), true);
assert.equal(taxes.isNonFiscalDocumentType('999'), true);
assert.equal(taxes.isNonFiscalDocumentType(1), false);
assert.equal(taxes.isNonFiscalDocumentType(null), false);

assert.equal(taxes.documentSign('FACTURA A'), 1);
assert.equal(taxes.documentSign('NOTA DE DEBITO A'), 1);
assert.equal(taxes.documentSign('NOTA DE CREDITO A'), -1);
assert.equal(taxes.documentSign(null), 1);
assert.equal(taxes.isCreditNote('NOTA DE CREDITO B'), true);
assert.equal(taxes.isPosCreditNote('Nota de crédito'), true);
assert.equal(taxes.isPosCreditNote('Credit note'), true);
assert.equal(taxes.isPosCreditNote('Devolución'), true);
assert.equal(taxes.isPosCreditNote('Ticket'), false);
assert.equal(taxes.isPosCreditNote('Factura B'), false);

// Purchase levy classification: legacy "other" rows whose name identifies
// IIBB are included as IIBB; explicit non-IIBB types are respected.
const levyJurisdictions = [
  { id: 1, code: '901', name: 'Ciudad de Buenos Aires (AGIP)', status: 'active' },
  { id: 2, code: '908', name: 'Entre Ríos (ATER)', status: 'active' },
  { id: 3, code: '902', name: 'Buenos Aires (ARBA)', status: 'active' },
];
const legacyIibb = taxes.classifyPurchaseLevy({
  tax_type: 'other',
  code: '908',
  name: 'Percepción IIBB Entre Ríos (3%)',
  jurisdiction_id: 2,
}, levyJurisdictions);
assert.equal(legacyIibb.classified_tax_type, 'iibb');
assert.equal(legacyIibb.classification_inferred, true);
assert.equal(legacyIibb.effective_jurisdiction_id, 2);
assert.equal(legacyIibb.effective_jurisdiction_name, 'Entre Ríos (ATER)');

const definitionIibb = taxes.classifyPurchaseLevy({
  tax_type: 'other',
  code: 'X1',
  name: 'Percepción provincial',
  definition_tax_type: 'iibb',
  definition_jurisdiction_id: 3,
  definition_jurisdiction_code: '902',
  definition_jurisdiction_name: 'Buenos Aires (ARBA)',
}, levyJurisdictions);
assert.equal(definitionIibb.classified_tax_type, 'iibb');
assert.equal(definitionIibb.classification_inferred, false);
assert.equal(definitionIibb.effective_jurisdiction_id, 3);

const codeMatched = taxes.classifyPurchaseLevy({
  tax_type: 'iibb',
  code: '908',
  name: 'Percepción',
  jurisdiction_id: null,
  jurisdiction_code: '908',
}, levyJurisdictions);
assert.equal(codeMatched.effective_jurisdiction_id, 2);

const municipalLevy = taxes.classifyPurchaseLevy({
  tax_type: 'municipal',
  code: 'MUN',
  name: 'Tasa municipal IIBB',
  jurisdiction_id: 1,
}, levyJurisdictions);
assert.equal(municipalLevy.classified_tax_type, 'municipal');
assert.equal(municipalLevy.classification_inferred, false);

const unassignedIibb = taxes.classifyPurchaseLevy({
  tax_type: 'iibb',
  code: 'IIBB',
  name: 'Percepción IIBB',
  jurisdiction_id: null,
}, levyJurisdictions);
assert.equal(unassignedIibb.classified_tax_type, 'iibb');
assert.equal(unassignedIibb.effective_jurisdiction_id, null);

const simple = taxes.invoiceTax(
  { subtotal: 1210, discount_total: 0, tax_total: 210, total: 1210, document_type_name: 'FACTURA A' },
  [{ tax_rate: 21, line_total: 1210 }],
);
assert.equal(simple.gross, 1210);
assert.equal(simple.net, 1000);
assert.equal(simple.vat, 210);
assert.deepEqual(simple.by_rate, [{ rate: 21, base: 1000, vat: 210 }]);

const discounted = taxes.invoiceTax(
  { subtotal: 1210, discount_total: 121, tax_total: 210, total: 1089, document_type_name: 'FACTURA A' },
  [{ tax_rate: 21, line_total: 1210 }],
);
assert.equal(discounted.gross, 1089);
assert.equal(discounted.net, 900);
assert.equal(discounted.vat, 189);
assert.deepEqual(discounted.by_rate, [{ rate: 21, base: 900, vat: 189 }]);

const credit = taxes.invoiceTax(
  { subtotal: 1210, discount_total: 0, tax_total: 210, total: 1210, document_type_name: 'NOTA DE CREDITO A' },
  [{ tax_rate: 21, line_total: 1210 }],
);
assert.equal(credit.sign, -1);
assert.equal(credit.gross, -1210);
assert.equal(credit.net, -1000);
assert.equal(credit.vat, -210);
assert.deepEqual(credit.by_rate, [{ rate: 21, base: -1000, vat: -210 }]);

const mixed = taxes.invoiceTax(
  {
    subtotal: 2815,
    discount_total: 0,
    tax_total: 315,
    total: 2815,
    document_type_name: 'FACTURA A',
  },
  [
    { tax_rate: 21, line_total: 1210 },
    { tax_rate: 10.5, line_total: 1105 },
    { tax_rate: 0, line_total: 500 },
  ],
);
assert.equal(mixed.gross, 2815);
assert.equal(mixed.net, 2500);
assert.equal(mixed.vat, 315);
assert.deepEqual(mixed.by_rate, [
  { rate: 0, base: 500, vat: 0 },
  { rate: 10.5, base: 1000, vat: 105 },
  { rate: 21, base: 1000, vat: 210 },
]);

const vatByRate = taxes.buildVatByRate(
  [{ by_rate: [{ rate: 21, base: 1000, vat: 210 }] }],
  [{ by_rate: [{ rate: 21, base: 500, vat: 105 }] }],
);
assert.deepEqual(vatByRate, [{
  rate: 21,
  sales_base: 1000,
  sales_vat: 210,
  purchase_base: 500,
  purchase_vat: 105,
  net_vat: 105,
}]);

const iibbRows = taxes.buildIibbRows({
  taxBase: 1000000,
  defaultJurisdiction: { id: 1, code: 'CABA', name: 'CABA', iibb_rate: 5 },
  jurisdictions: [
    { id: 1, code: 'CABA', name: 'CABA', sales_share: 55, iibb_rate: 5, status: 'active' },
    { id: 2, code: 'BA', name: 'Buenos Aires', sales_share: 30, iibb_rate: 3, status: 'active' },
    { id: 3, code: 'SF', name: 'Santa Fe', sales_share: 15, iibb_rate: 4, status: 'active' },
  ],
  coefficients: new Map([[1, 55], [2, 30], [3, 15]]),
  perceptions: new Map([[1, 1000], [2, 500]]),
  withholdings: new Map([[1, 2000], [null, 300]]),
});
assert.equal(iibbRows.length, 4);
assert.equal(iibbRows[0].is_default, true);
assert.equal(iibbRows[0].coefficient, 55);
assert.equal(iibbRows[0].coefficient_source, 'annual');
assert.equal(iibbRows[0].tax_base, 550000);
assert.equal(iibbRows[0].calculated, 27500);
assert.equal(iibbRows[0].perceptions, 1000);
assert.equal(iibbRows[0].withholdings, 2000);
assert.equal(iibbRows[0].net, 24500);
assert.equal(iibbRows[1].name, 'Buenos Aires');
assert.equal(iibbRows[1].tax_base, 300000);
assert.equal(iibbRows[1].calculated, 9000);
assert.equal(iibbRows[1].net, 8500);
assert.equal(iibbRows[2].name, 'Santa Fe');
assert.equal(iibbRows[2].tax_base, 150000);
assert.equal(iibbRows[2].calculated, 6000);
assert.equal(iibbRows[3].unassigned, true);
assert.equal(iibbRows[3].net, -300);

// Purchase levies classified as IIBB are credited by jurisdiction, and
// unassigned levies are kept in the unassigned row instead of being dropped.
const levyRows = taxes.buildIibbRows({
  taxBase: 100000,
  defaultJurisdiction: { id: 1, code: 'CABA', name: 'CABA', iibb_rate: 5 },
  jurisdictions: [
    { id: 1, code: 'CABA', name: 'CABA', sales_share: 60, iibb_rate: 5, status: 'active' },
    { id: 2, code: 'ER', name: 'Entre Ríos', sales_share: 40, iibb_rate: 4, status: 'active' },
  ],
  coefficients: new Map([[1, 60], [2, 40]]),
  perceptions: new Map(),
  withholdings: new Map(),
  levies: new Map([[2, 1446916.36], [null, 1000]]),
});
const entreRiosRow = levyRows.find((row) => row.jurisdiction_id === 2);
assert.equal(entreRiosRow.levies, 1446916.36);
assert.equal(round(entreRiosRow.net), round(entreRiosRow.calculated - 1446916.36));
const unassignedLevyRow = levyRows.find((row) => row.unassigned);
assert.equal(unassignedLevyRow.levies, 1000);
assert.equal(unassignedLevyRow.net, -1000);

function round(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

// Without annual coefficients, the jurisdiction default coefficient is used.
const fallbackRows = taxes.buildIibbRows({
  taxBase: 1000,
  defaultJurisdiction: null,
  jurisdictions: [{ id: 1, code: 'CABA', name: 'CABA', sales_share: 100, iibb_rate: 3, status: 'active' }],
  perceptions: new Map(),
  withholdings: new Map(),
});
assert.equal(fallbackRows[0].coefficient, 100);
assert.equal(fallbackRows[0].coefficient_source, 'default');
assert.equal(fallbackRows[0].tax_base, 1000);
assert.equal(fallbackRows[0].calculated, 30);

const creditRows = taxes.buildIibbRows({
  taxBase: -1000,
  defaultJurisdiction: { id: 1, code: 'CABA', name: 'CABA', iibb_rate: 3 },
  jurisdictions: [{ id: 1, code: 'CABA', name: 'CABA', sales_share: 100, iibb_rate: 3, status: 'active' }],
  coefficients: new Map([[1, 100]]),
  perceptions: new Map([[1, 100]]),
  withholdings: new Map([[1, 50]]),
});
assert.equal(creditRows[0].tax_base, -1000);
assert.equal(creditRows[0].calculated, -30);
assert.equal(creditRows[0].net, -180);

assert.equal(taxes.normalizeFiscalYear('2026'), 2026);
assert.equal(taxes.normalizeFiscalYear('bad', 2025), 2025);
assert.equal(taxes.normalizeFiscalYear(1999, 2025), 2025);
assert.equal(taxes.normalizeFiscalYear(2101, 2025), 2025);

console.log('All tax checks passed.');
