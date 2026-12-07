/**
 * Regression check for supplier/customer payment invoice allocations.
 *
 * The form used numeric bracket names (invoice_amount[97]) which Express/qs
 * can turn into a compact array sorted by invoice id. That paired amounts with
 * the wrong invoice. This test covers the flat form field and the legacy
 * formats.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseAllocations } = require('../src/routes/payments.js');

const t = (text, params = {}) => String(text).replace(/\{(\w+)\}/g, (_, key) => params[key] ?? '');
const invoices = [
  { id: 97, invoice_no: '00014-00234175', balance: 216532.52 },
  { id: 20, invoice_no: '00014-00233280', balance: 357942.65 },
];

function pairs(result) {
  return result.allocations.map((allocation) => [allocation.invoice_id, allocation.amount]);
}

const expected = [
  [97, 216532.52],
  [20, 357942.65],
];

const flat = parseAllocations({
  invoice_id: ['97', '20'],
  invoice_amount_97: '216532.52',
  invoice_amount_20: '357942.65',
}, invoices, t);
assert.deepEqual(pairs(flat), expected);
assert.deepEqual(flat.errors, []);

const legacyObject = parseAllocations({
  invoice_id: ['97', '20'],
  invoice_amount: { 20: '357942.65', 97: '216532.52' },
}, invoices, t);
assert.deepEqual(pairs(legacyObject), expected);

// qs compacts numeric bracket keys in ascending id order. The legacy fallback
// must use that order instead of the order of the invoice_id checkboxes.
const legacyArray = parseAllocations({
  invoice_id: ['97', '20'],
  invoice_amount: ['357942.65', '216532.52'],
}, invoices, t);
assert.deepEqual(pairs(legacyArray), expected);

console.log('[test:payment-allocations] ok flat, legacy object and legacy array');
