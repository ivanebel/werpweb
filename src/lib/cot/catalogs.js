'use strict';

const PROVINCES = [
  { code: 'A', name: 'Salta' },
  { code: 'B', name: 'Buenos Aires' },
  { code: 'C', name: 'Capital Federal' },
  { code: 'D', name: 'San Luis' },
  { code: 'E', name: 'Entre Ríos' },
  { code: 'F', name: 'La Rioja' },
  { code: 'G', name: 'Santiago del Estero' },
  { code: 'H', name: 'Chaco' },
  { code: 'J', name: 'San Juan' },
  { code: 'K', name: 'Catamarca' },
  { code: 'L', name: 'La Pampa' },
  { code: 'M', name: 'Mendoza' },
  { code: 'N', name: 'Misiones' },
  { code: 'P', name: 'Formosa' },
  { code: 'Q', name: 'Neuquén' },
  { code: 'R', name: 'Río Negro' },
  { code: 'S', name: 'Santa Fe' },
  { code: 'T', name: 'Tucumán' },
  { code: 'U', name: 'Chubut' },
  { code: 'V', name: 'Tierra del Fuego' },
  { code: 'W', name: 'Corrientes' },
  { code: 'X', name: 'Córdoba' },
  { code: 'Y', name: 'Jujuy' },
  { code: 'Z', name: 'Santa Cruz' },
];

const PROVINCE_ALIASES = {
  salta: 'A',
  'buenos aires': 'B',
  'pcia de buenos aires': 'B',
  'provincia de buenos aires': 'B',
  'bs as': 'B',
  bsas: 'B',
  b: 'B',
  'capital federal': 'C',
  caba: 'C',
  'ciudad autonoma de buenos aires': 'C',
  'ciudad de buenos aires': 'C',
  c: 'C',
  'san luis': 'D',
  'entre rios': 'E',
  er: 'E',
  'la rioja': 'F',
  'santiago del estero': 'G',
  chaco: 'H',
  'san juan': 'J',
  catamarca: 'K',
  'la pampa': 'L',
  mendoza: 'M',
  misiones: 'N',
  formosa: 'P',
  neuquen: 'Q',
  'rio negro': 'R',
  'santa fe': 'S',
  sf: 'S',
  tucuman: 'T',
  chubut: 'U',
  'tierra del fuego': 'V',
  corrientes: 'W',
  cordoba: 'X',
  cba: 'X',
  jujuy: 'Y',
  'santa cruz': 'Z',
};

const UNIT_CODES = {
  kg: { code: '1', description: 'KILOGRAMOS' },
  units: { code: '3', description: 'UNIDADES' },
};

const ADDRESS_COMPLEMENTS = ['', 'S/N', '1/2', '1/4', 'BIS'];

function stripAccents(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function digits(value) {
  return String(value === null || value === undefined ? '' : value).replace(/\D/g, '');
}

function normalizeText(value, maxLength = null) {
  let text = String(value === null || value === undefined ? '' : value)
    .replace(/[\r\n\t|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (maxLength && text.length > maxLength) {
    text = text.slice(0, maxLength).trimEnd();
  }
  return text;
}

function normalizeProvinceCode(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (PROVINCES.some((province) => province.code === raw.toUpperCase())) return raw.toUpperCase();
  const key = stripAccents(raw).toLowerCase().replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return PROVINCE_ALIASES[key] || null;
}

function provinceOptions() {
  return PROVINCES.map((province) => ({
    value: province.code,
    label: `${province.code} — ${province.name}`,
  }));
}

function normalizeComplement(value) {
  const raw = normalizeText(value).toUpperCase();
  return ADDRESS_COMPLEMENTS.includes(raw) ? raw : null;
}

function formatCents(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '0';
  return String(Math.round((number + Number.EPSILON) * 100));
}

function parseIsoDate(value) {
  const raw = String(value || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) return null;
  return raw;
}

function dateStamp(value) {
  const raw = parseIsoDate(value);
  return raw ? raw.replace(/-/g, '') : null;
}

function localDateISO(date = new Date()) {
  const pad = (part) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addDays(value, days) {
  const raw = parseIsoDate(value);
  if (!raw) return null;
  const date = new Date(`${raw}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + Number(days));
  return date.toISOString().slice(0, 10);
}

function isValidCuit(value) {
  const number = digits(value);
  if (number.length !== 11) return false;
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 10; i += 1) sum += Number(number[i]) * weights[i];
  const mod = 11 - (sum % 11);
  const check = mod === 11 ? 0 : (mod === 10 ? 9 : mod);
  return check === Number(number[10]);
}

function isValidGtin(value) {
  const raw = digits(value);
  if (![8, 12, 13, 14].includes(raw.length)) return false;
  const payload = raw.slice(0, -1).split('').reverse();
  let sum = 0;
  payload.forEach((digit, index) => {
    sum += Number(digit) * (index % 2 === 0 ? 3 : 1);
  });
  const check = (10 - (sum % 10)) % 10;
  return check === Number(raw[raw.length - 1]);
}

function normalizePlate(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function isValidPlate(value) {
  const plate = normalizePlate(value);
  return /^[A-Z]{3}\d{3}$/.test(plate) || /^[A-Z]{2}\d{3}[A-Z]{2}$/.test(plate);
}

function splitStreetAddress(value) {
  const text = normalizeText(value);
  if (!text) return { street: '', number: '' };
  const match = text.match(/^(.*?)[,\s]+(\d+[A-Za-z]?)$/);
  if (match && match[1].trim()) {
    return { street: match[1].replace(/[,\s]+$/, '').trim(), number: match[2].trim() };
  }
  return { street: text, number: '' };
}

function unitForProduct(product) {
  const unit = String(product && product.unit || '').trim().toLowerCase();
  const weightProduct = Number(product && product.sold_by_weight) === 1
    || ['kg', 'kgs', 'kilogram', 'kilograms', 'kilo', 'kilos'].includes(unit);
  return weightProduct ? { ...UNIT_CODES.kg, isWeight: true } : { ...UNIT_CODES.units, isWeight: false };
}

module.exports = {
  PROVINCES,
  PROVINCE_ALIASES,
  UNIT_CODES,
  ADDRESS_COMPLEMENTS,
  stripAccents,
  digits,
  normalizeText,
  normalizeProvinceCode,
  provinceOptions,
  normalizeComplement,
  formatCents,
  parseIsoDate,
  dateStamp,
  localDateISO,
  addDays,
  isValidCuit,
  isValidGtin,
  normalizePlate,
  isValidPlate,
  splitStreetAddress,
  unitForProduct,
};
