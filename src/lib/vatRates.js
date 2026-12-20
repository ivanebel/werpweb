'use strict';

/**
 * ARCA VAT rates (alícuotas de IVA).
 * Codes are always four characters, including leading zeros.
 */
const VAT_RATES = [
  { code: '0001', rate: 0, name: 'No gravado', active: true, standard: false },
  { code: '0002', rate: 0, name: 'Exento', active: true, standard: false },
  { code: '0003', rate: 0, name: '0.00%', active: true, standard: true },
  { code: '0004', rate: 10.5, name: '10.50%', active: true, standard: true },
  { code: '0005', rate: 21, name: '21.00%', active: true, standard: true },
  { code: '0006', rate: 27, name: '27.00%', active: true, standard: true },
];

const DEFAULT_VAT_CODE = '0005';
const DEFAULT_VAT_RATE = 21;

const rateValue = (rate) => Number(rate).toFixed(2);

const VAT_RATE_OPTIONS = VAT_RATES.filter((vat) => vat.standard).map((vat) => ({
  value: rateValue(vat.rate),
  code: vat.code,
  rate: vat.rate,
  label: `${vat.code} - ${vat.name}`,
}));

const VAT_TREATMENT_OPTIONS = VAT_RATES.map((vat) => ({
  value: vat.code,
  code: vat.code,
  rate: vat.rate,
  label: `${vat.code} - ${vat.name}`,
}));

function codeForRate(value) {
  const rate = Number(value);
  if (!Number.isFinite(rate)) return null;
  const match = VAT_RATES.find((vat) => vat.standard && Math.abs(vat.rate - rate) < 0.005);
  return match ? match.code : null;
}

function rateForCode(code) {
  const match = VAT_RATES.find((vat) => vat.code === String(code || '').trim());
  return match ? match.rate : null;
}

function resolveVatInput(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (/^\d{4}$/.test(raw)) {
    const match = VAT_RATES.find((vat) => vat.code === raw);
    if (match) return { code: match.code, rate: match.rate };
  }
  const rate = Number(raw);
  if (!Number.isFinite(rate)) return { code: null, rate: 0 };
  return { code: codeForRate(rate), rate };
}

function isExemptVatCode(code) {
  return code === '0001' || code === '0002';
}

function isStandardRate(value) {
  return codeForRate(value) !== null;
}

module.exports = {
  VAT_RATES,
  VAT_RATE_OPTIONS,
  VAT_TREATMENT_OPTIONS,
  DEFAULT_VAT_CODE,
  DEFAULT_VAT_RATE,
  rateValue,
  codeForRate,
  rateForCode,
  resolveVatInput,
  isExemptVatCode,
  isStandardRate,
};
