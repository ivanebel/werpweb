/**
 * Unit checks for the ARCA CAE request builder.
 *
 * These do not touch the database or the network. Run with:
 *   npm run test:arca
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildAmounts, buildCaeRequest } = require('../src/lib/arca.js');

const config = {
  pointOfSale: 9,
  currency: 'PES',
  exchangeRate: 1,
  environment: 'homologation',
  cuit: '30715071440',
};

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const sum = (values) => round2(values.reduce((total, value) => total + value, 0));

// A tax-inclusive 21% line of 605.00 must become 500.00 net plus 105.00 VAT.
const basic = buildAmounts(
  { total: 1210 },
  [{ tax_rate: 21, line_total: 605 }, { tax_rate: 21, line_total: 605 }],
  1,
);
assert.equal(basic.total, 1210);
assert.equal(basic.net, 1000);
assert.equal(basic.vat, 210);
assert.deepEqual(basic.groups, [{ id: 5, base: 1000, amount: 210 }]);

// A document discount scales every VAT bucket and keeps the totals coherent.
const discounted = buildAmounts({ total: 1100 }, [{ tax_rate: 21, line_total: 1210 }], 1);
assert.equal(discounted.total, 1100);
assert.equal(round2(discounted.net + discounted.vat), 1100);
assert.equal(sum(discounted.groups.map((group) => group.base)), discounted.net);
assert.equal(sum(discounted.groups.map((group) => group.amount)), discounted.vat);

// Mixed VAT rates stay in separate buckets.
const mixed = buildAmounts(
  { total: 1210 },
  [{ tax_rate: 21, line_total: 605 }, { tax_rate: 10.5, line_total: 605 }],
  1,
);
assert.equal(mixed.groups.length, 2);
assert.equal(sum(mixed.groups.map((group) => group.base)), mixed.net);
assert.equal(sum(mixed.groups.map((group) => group.amount)), mixed.vat);
assert.equal(round2(mixed.net + mixed.vat), mixed.total);

// Factura C: net equals total and no VAT breakdown is sent.
const invoiceC = buildAmounts({ total: 500 }, [{ tax_rate: 21, line_total: 605 }], 11);
assert.deepEqual(invoiceC, { total: 500, net: 500, vat: 0, exempt: 0, other: 0, groups: [] });

// Factura A for an VAT-registered customer uses CUIT and condition 1.
const xmlA = buildCaeRequest({
  invoice: { document_type_code: 1, invoice_date: '2026-11-29', total: 1210 },
  customer: { tax_id: '20135746372', vat_situation: 'RI' },
  items: [{ tax_rate: 21, line_total: 1210 }],
  config,
  cbteNumber: 7,
});
for (const fragment of [
  '<ar:PtoVta>9</ar:PtoVta>',
  '<ar:CbteTipo>1</ar:CbteTipo>',
  '<ar:DocTipo>80</ar:DocTipo>',
  '<ar:DocNro>20135746372</ar:DocNro>',
  '<ar:CbteDesde>7</ar:CbteDesde>',
  '<ar:CbteHasta>7</ar:CbteHasta>',
  '<ar:CbteFch>20261129</ar:CbteFch>',
  '<ar:ImpTotal>1210.00</ar:ImpTotal>',
  '<ar:ImpNeto>1000.00</ar:ImpNeto>',
  '<ar:ImpIVA>210.00</ar:ImpIVA>',
  '<ar:CondicionIVAReceptorId>1</ar:CondicionIVAReceptorId>',
  '<ar:AlicIva><ar:Id>5</ar:Id><ar:BaseImp>1000.00</ar:BaseImp><ar:Importe>210.00</ar:Importe></ar:AlicIva>',
]) {
  assert.ok(xmlA.includes(fragment), `missing ${fragment}`);
}

// Final consumer without a tax ID falls back to document type 99 / number 0.
const xmlB = buildCaeRequest({
  invoice: { document_type_code: 6, invoice_date: '2026-11-29', total: 1210 },
  customer: { tax_id: '', vat_situation: 'RI' },
  items: [{ tax_rate: 21, line_total: 1210 }],
  config,
  cbteNumber: 1,
});
assert.ok(xmlB.includes('<ar:DocTipo>99</ar:DocTipo>'));
assert.ok(xmlB.includes('<ar:DocNro>0</ar:DocNro>'));
assert.ok(xmlB.includes('<ar:CondicionIVAReceptorId>1</ar:CondicionIVAReceptorId>'));

// Factura C sends no IVA array.
const xmlC = buildCaeRequest({
  invoice: { document_type_code: 11, invoice_date: '2026-11-29', total: 500 },
  customer: { tax_id: '', vat_situation: 'RI' },
  items: [{ tax_rate: 21, line_total: 500 }],
  config,
  cbteNumber: 2,
});
assert.ok(xmlC.includes('<ar:ImpNeto>500.00</ar:ImpNeto>'));
assert.ok(xmlC.includes('<ar:ImpIVA>0.00</ar:ImpIVA>'));
assert.ok(!xmlC.includes('<ar:Iva>'));

// Unsupported documents are rejected before contacting ARCA.
assert.throws(
  () => buildCaeRequest({
    invoice: { document_type_code: 2, invoice_date: '2026-11-29', total: 100 },
    customer: { tax_id: '20135746372', vat_situation: 'RI' },
    items: [{ tax_rate: 21, line_total: 100 }],
    config,
    cbteNumber: 1,
  }),
  /Only electronic invoices/,
);

// A rate outside the ARCA table must fail instead of guessing a code.
assert.throws(
  () => buildAmounts({ total: 100 }, [{ tax_rate: 5, line_total: 100 }], 1),
  /not supported by ARCA WSFE/,
);

console.log('ARCA CAE builder: all checks passed');
