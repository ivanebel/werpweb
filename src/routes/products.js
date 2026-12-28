'use strict';

const express = require('express');
const { makeResourceRouter } = require('./resource');
const { query, one, getPool } = require('../db');
const { requireRole } = require('../middleware/web');
const { VAT_RATE_OPTIONS, DEFAULT_VAT_RATE } = require('../lib/vatRates');
const { analyzeBarcode, barcodeFilename, renderBarcodeSvg } = require('../lib/barcodes');
const bulkStock = require('../lib/bulkStock');

const typeOptions = [
  { value: 'finished_good', label: 'Finished good' },
  { value: 'for_sale', label: 'For Sale' },
  { value: 'raw_material', label: 'Raw material' },
  { value: 'consumable', label: 'Consumable' },
  { value: 'service', label: 'Service' },
];

const statusOptions = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
];

const rackOptions = [
  { value: 'Auto', label: 'Auto' },
  { value: 'C1', label: 'Cold room C1' },
  { value: 'C2', label: 'Cold room C2' },
  { value: 'C3', label: 'Cold room C3' },
  { value: 'C4', label: 'Cold room C4' },
  { value: 'R1', label: 'Ambient R1' },
  { value: 'R2', label: 'Ambient R2' },
  { value: 'R3', label: 'Ambient R3' },
  { value: 'R4', label: 'Ambient R4' },
  { value: 'R5', label: 'Ambient R5' },
  { value: 'R6', label: 'Ambient R6' },
  { value: 'R7', label: 'Ambient R7' },
  { value: 'R8', label: 'Ambient R8' },
  { value: '', label: 'Unassigned' },
];

async function brandOptions() {
  const rows = await query('SELECT id, name FROM brands ORDER BY name');
  return rows.map((r) => ({ value: String(r.id), label: r.name }));
}

async function categoryOptions() {
  const rows = await query('SELECT id, name FROM product_categories ORDER BY name');
  return rows.map((r) => ({ value: String(r.id), label: r.name }));
}

async function supplierOptions() {
  const rows = await query(
    `SELECT id, company_name, default_vat_rate, default_levy_rate
       FROM suppliers ORDER BY company_name`,
  );
  return rows.map((r) => ({
    value: String(r.id),
    label: r.company_name,
    data: {
      vat: Number(r.default_vat_rate || 0),
      levy: Number(r.default_levy_rate || 0),
    },
  }));
}

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const rateAmount = (gross, rate) => round2(Number(gross || 0) * (Number(rate || 0) / 100));

function netCost(gross, vatRate, levyRate) {
  return round2(Number(gross || 0) + rateAmount(gross, vatRate) + rateAmount(gross, levyRate));
}

function netSale(gross, vatRate) {
  return round2(Number(gross || 0) + rateAmount(gross, vatRate));
}

function barcodeAsset(type, code) {
  const info = analyzeBarcode(type, code);
  const queryCode = encodeURIComponent(info.code);
  return {
    type,
    label: info.label || (type === 'ean13' ? 'EAN-13' : 'DUN-14'),
    code: info.code,
    barcodeCode: info.barcodeCode || info.code,
    valid: info.valid,
    canRender: info.canRender,
    corrected: Boolean(info.corrected),
    expectedCheckDigit: info.expectedCheckDigit,
    reason: info.reason,
    imageUrl: info.canRender
      ? `/products/barcode?type=${encodeURIComponent(type)}&code=${queryCode}`
      : null,
    downloadUrl: info.canRender
      ? `/products/barcode?type=${encodeURIComponent(type)}&code=${queryCode}&download=1`
      : null,
  };
}

function productBarcodes(row) {
  return [
    row.ean13 ? barcodeAsset('ean13', row.ean13) : null,
    row.dun14 ? barcodeAsset('dun14', row.dun14) : null,
  ].filter(Boolean);
}

function parseAdditionalPluList(raw) {
  const tokens = String(raw || '').split(/[\s,;]+/).map((token) => token.trim()).filter(Boolean);
  const values = [];
  for (const token of tokens) {
    if (!/^\d+$/.test(token)) return { error: 'Enter valid numeric PLUs, one per line.' };
    const n = Number(token);
    if (!Number.isSafeInteger(n) || n < 0 || n > 4294967295) {
      return { error: 'Enter valid numeric PLUs, one per line.' };
    }
    if (values.includes(n)) return { error: 'Duplicate PLU in the list.' };
    values.push(n);
  }
  if (values.length > 200) return { error: 'A product can have at most 200 additional PLUs.' };
  return { values };
}

async function syncAdditionalPlus(productId, values) {
  const pool = getPool();
  await pool.query('DELETE FROM product_plu_codes WHERE product_id = ?', [productId]);
  if (values.length) {
    await pool.query(
      'INSERT INTO product_plu_codes (product_id, plu) VALUES ?',
      [values.map((plu) => [productId, plu])],
    );
  }
}

async function applyPricingAndRules(data, existing = null, req = null) {
  const errors = {};

  // Normalise nullable identifiers / integer packaging values.
  for (const key of ['ean13', 'dun14']) {
    if (data[key] === null || data[key] === undefined) continue;
    const value = String(data[key]).replace(/\s+/g, '');
    data[key] = value || null;
  }
  for (const key of ['units_per_pack', 'packs_per_pallet']) {
    const n = Number(data[key]);
    data[key] = Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
  }
  if (!data.units_per_pack) data.units_per_pack = 1;
  if (data.plu === null || data.plu === undefined || data.plu === '') {
    data.plu = null;
  } else {
    const n = Number(data.plu);
    data.plu = Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
  }
  const additionalParsed = parseAdditionalPluList(data.additional_plu);
  const additionalPlus = additionalParsed.values || [];
  data.additional_plu = additionalPlus.join('\n');
  if (additionalParsed.error) errors.additional_plu = additionalParsed.error;
  if (req) req._additionalPluValues = additionalPlus;
  data.cot_nomenclature_code = data.cot_nomenclature_code
    ? String(data.cot_nomenclature_code).replace(/\s+/g, '')
    : null;
  if (data.cot_nomenclature_code && !/^\d{6}$/.test(data.cot_nomenclature_code)) {
    errors.cot_nomenclature_code = 'COT nomenclature code must contain exactly 6 digits.';
  }
  data.brand_id = data.brand_id ? Number.parseInt(data.brand_id, 10) : null;
  data.supplier_id = data.supplier_id ? Number.parseInt(data.supplier_id, 10) : null;
  data.sold_by_weight = Number(data.sold_by_weight) === 1 ? 1 : 0;
  const weight = Number(data.weight_kg);
  data.weight_kg = Number.isFinite(weight) && weight >= 0
    ? Math.round((weight + Number.EPSILON) * 1000) / 1000
    : 0;

  if (data.ean13 && !/^\d{13}$/.test(data.ean13)) {
    errors.ean13 = 'EAN-13 must contain exactly 13 digits.';
  }
  if (data.dun14 && !/^\d{14}$/.test(data.dun14)) {
    errors.dun14 = 'DUN-14 must contain exactly 14 digits.';
  }

  const excludeId = existing ? existing.id : 0;
  if (data.ean13) {
    const dup = await one('SELECT id FROM products WHERE ean13 = ? AND id <> ? LIMIT 1', [data.ean13, excludeId]);
    if (dup) errors.ean13 = 'Another product already uses this EAN-13.';
  }
  if (data.dun14) {
    const dup = await one('SELECT id FROM products WHERE dun14 = ? AND id <> ? LIMIT 1', [data.dun14, excludeId]);
    if (dup) errors.dun14 = 'Another product already uses this DUN-14.';
  }
  if (data.plu !== null) {
    const dup = await one('SELECT id FROM products WHERE plu = ? AND id <> ? LIMIT 1', [data.plu, excludeId]);
    if (dup) errors.plu = 'Another product already uses this PLU.';
    const dupAlias = await one(
      'SELECT product_id FROM product_plu_codes WHERE plu = ? AND product_id <> ? LIMIT 1',
      [data.plu, excludeId],
    );
    if (dupAlias) errors.plu = 'Another product already uses this PLU.';
    if (additionalPlus.includes(data.plu)) {
      errors.additional_plu = 'The additional PLU cannot be the same as the main PLU.';
    }
  }
  if (additionalPlus.length) {
    const placeholders = additionalPlus.map(() => '?').join(',');
    const dupPrimary = await query(
      `SELECT id FROM products WHERE plu IN (${placeholders}) AND id <> ? LIMIT 1`,
      [...additionalPlus, excludeId],
    );
    const dupAlias = await query(
      `SELECT product_id FROM product_plu_codes
        WHERE plu IN (${placeholders}) AND product_id <> ? LIMIT 1`,
      [...additionalPlus, excludeId],
    );
    if (dupPrimary.length || dupAlias.length) {
      errors.additional_plu = 'A PLU can only belong to one product.';
    }
  }

  const hasSubmittedNumber = (value) => value !== undefined && value !== null && value !== '';
  const submittedCostNet = hasSubmittedNumber(data.cost_price)
    ? round2(Math.max(0, Number(data.cost_price) || 0))
    : null;
  const submittedSaleNet = hasSubmittedNumber(data.sale_price)
    ? round2(Math.max(0, Number(data.sale_price) || 0))
    : null;

  data.cost_gross_price = round2(Math.max(0, Number(data.cost_gross_price || 0)));
  data.sale_gross_price = round2(Math.max(0, Number(data.sale_gross_price || 0)));
  data.cost_vat_rate = Math.min(100, Math.max(0, Number(data.cost_vat_rate || 0)));
  data.cost_levy_rate = Math.min(100, Math.max(0, Number(data.cost_levy_rate || 0)));
  data.sale_vat_rate = Math.min(100, Math.max(0, Number(data.sale_vat_rate || 0)));

  // Supplier defaults are applied when a supplier is selected and no explicit
  // cost VAT/levy rates have been supplied.
  if (data.supplier_id && Number(data.cost_vat_rate) === 0 && Number(data.cost_levy_rate) === 0) {
    const supplier = await one(
      'SELECT default_vat_rate, default_levy_rate FROM suppliers WHERE id = ? LIMIT 1',
      [data.supplier_id],
    );
    if (supplier) {
      data.cost_vat_rate = Number(supplier.default_vat_rate || 0);
      data.cost_levy_rate = Number(supplier.default_levy_rate || 0);
    }
  }

  const resolvePricing = (gross, computedNet, submittedNet, totalRate) => {
    if (submittedNet === null) return { gross, net: computedNet };
    if (Math.abs(submittedNet - computedNet) <= 0.011) {
      return { gross, net: submittedNet };
    }
    const factor = 1 + (Number(totalRate) || 0) / 100;
    const derivedGross = factor > 0 ? round2(submittedNet / factor) : round2(submittedNet);
    return { gross: derivedGross, net: submittedNet };
  };

  const computedCost = netCost(data.cost_gross_price, data.cost_vat_rate, data.cost_levy_rate);
  const computedSale = netSale(data.sale_gross_price, data.sale_vat_rate);
  const resolvedCost = resolvePricing(
    data.cost_gross_price,
    computedCost,
    submittedCostNet,
    data.cost_vat_rate + data.cost_levy_rate,
  );
  const resolvedSale = resolvePricing(
    data.sale_gross_price,
    computedSale,
    submittedSaleNet,
    data.sale_vat_rate,
  );
  data.cost_gross_price = resolvedCost.gross;
  data.cost_price = resolvedCost.net;
  data.sale_gross_price = resolvedSale.gross;
  data.sale_price = resolvedSale.net;

  if (data.type === 'raw_material') {
    data.is_sellable = 0;
    data.is_purchasable = 1;
    data.is_manufactured = 0;
  }
  if (data.type === 'for_sale') {
    data.is_sellable = 1;
    data.is_purchasable = 1;
    data.is_manufactured = 0;
    data.track_stock = 1;
  }
  if (data.type === 'service') {
    data.track_stock = 0;
    data.is_manufactured = 0;
  }

  return Object.keys(errors).length ? errors : null;
}

const fields = [
  { name: 'sku', label: 'SKU', type: 'text', section: 'Product', help: 'Leave blank to generate automatically.', maxLength: 50 },
  { name: 'old_id', label: 'Old ID', type: 'number', min: 0, integer: true, section: 'Product', help: 'Optional ID from the previous database, used for product data migration.' },
  { name: 'status', label: 'Status', type: 'select', options: statusOptions, default: 'active', section: 'Product' },
  { name: 'name', label: 'Product name', type: 'text', required: true, full: true, section: 'Product' },
  { name: 'category_id', label: 'Category', type: 'select', section: 'Product', optionsFrom: categoryOptions },
  { name: 'brand_id', label: 'Brand', type: 'select', section: 'Product', optionsFrom: brandOptions },
  { name: 'type', label: 'Product type', type: 'select', options: typeOptions, default: 'finished_good', section: 'Product', help: 'Raw materials are purchased but not sold. Finished goods are produced from a BOM. For Sale products are purchased and resold.' },
  { name: 'unit', label: 'Unit of measure', type: 'text', default: 'pcs', section: 'Product', help: 'Used as the quantity label, e.g. pcs, pack, kg or m.' },
  { name: 'ean13', label: 'EAN-13', type: 'text', section: 'Identifiers', maxLength: 13, placeholder: '13 digits, optional', help: 'Retail barcode. Leave blank when the product has none.' },
  { name: 'dun14', label: 'DUN-14', type: 'text', section: 'Identifiers', maxLength: 14, placeholder: '14 digits, optional', help: 'Case / pallet barcode. Leave blank when the product has none.' },
  { name: 'plu', label: 'PLU', type: 'number', min: 0, max: 4294967295, integer: true, section: 'Identifiers', placeholder: 'Numeric PLU code, optional', help: 'Price look-up code used to identify manufactured products. Must be unique.' },
  { name: 'additional_plu', label: 'Additional PLUs', type: 'textarea', full: true, section: 'Identifiers', virtual: true, hideInDetail: true, placeholder: 'One numeric PLU per line', help: 'Optional. A product can have several PLUs, for example one per customer label format.' },
  { name: 'cot_nomenclature_code', label: 'COT nomenclature code', type: 'text', section: 'Identifiers', maxLength: 6, placeholder: '6 digits', help: 'ARBA COT 6-digit product nomenclature code. Required for products sold on customer deliveries that need a COT.' },
  { name: 'units_per_pack', label: 'Units per pack', type: 'number', min: 1, integer: true, default: 1, required: true, section: 'Packaging', help: 'Number of selling units in one box/pack. Used for pack entry on orders and packing slip boxes.' },
  { name: 'packs_per_pallet', label: 'Packs per pallet', type: 'number', min: 0, integer: true, section: 'Packaging', help: 'Number of boxes/packs on a full pallet. Used to calculate packing slip pallets.' },
  { name: 'sold_by_weight', label: 'Sold / bought by weight', type: 'checkbox', default: 0, section: 'Packaging', help: 'Allows decimal quantities and indicates a weight-based product (kg / g).' },
  { name: 'weight_kg', label: 'Weight (kg)', type: 'decimal', min: 0, default: 0, section: 'Packaging', help: 'Weight of one selling unit. Used to calculate packing slip totals.' },

  { name: 'supplier_id', label: 'Default supplier', type: 'select', section: 'Purchasing', optionsFrom: supplierOptions, help: 'Selecting a supplier fills the cost VAT and levy rates from its defaults.' },
  { name: 'lead_time_days', label: 'Lead time (days)', type: 'number', min: 0, integer: true, default: 0, section: 'Purchasing', help: 'Days between placing a purchase order and receiving the product. Used by the sales simulator.' },
  { name: 'min_order_qty', label: 'Minimum order quantity', type: 'decimal', min: 0, default: 0, section: 'Purchasing', help: 'Smallest quantity a supplier will accept. Used to round the suggested purchase quantity.' },
  { name: 'order_multiple', label: 'Order multiple', type: 'decimal', min: 0, default: 0, section: 'Purchasing', help: 'Round suggested purchases up to this multiple, for example a full box or pallet. Leave zero for no rounding.' },
  { name: 'cost_gross_price', label: 'Cost gross price', type: 'decimal', min: 0, default: 0, section: 'Pricing', roles: ['admin', 'manager'] },
  { name: 'cost_vat_rate', label: 'Cost VAT rate', type: 'select', options: VAT_RATE_OPTIONS, default: DEFAULT_VAT_RATE.toFixed(2), allowLegacy: true, required: true, section: 'Pricing', roles: ['admin', 'manager'] },
  { name: 'cost_levy_rate', label: 'Supplier levy rate (%)', type: 'decimal', min: 0, max: 100, default: 0, section: 'Pricing', help: 'Levies vary by supplier; the default comes from the selected supplier.', roles: ['admin', 'manager'] },
  { name: 'cost_price', label: 'Net cost price', type: 'decimal', min: 0, default: null, section: 'Pricing', help: 'Editable net cost. Use the button to calculate the gross price without taxes. Used for stock valuation and purchasing.', roles: ['admin', 'manager'] },
  { name: 'sale_gross_price', label: 'Sale gross price', type: 'decimal', min: 0, default: 0, section: 'Pricing', roles: ['admin', 'manager'] },
  { name: 'sale_vat_rate', label: 'Sale VAT rate', type: 'select', options: VAT_RATE_OPTIONS, default: DEFAULT_VAT_RATE.toFixed(2), allowLegacy: true, required: true, section: 'Pricing', roles: ['admin', 'manager'] },
  { name: 'sale_price', label: 'Net sale price (incl. VAT)', type: 'decimal', min: 0, default: null, section: 'Pricing', help: 'Editable net sale price (incl. VAT). Use the button to calculate the gross price without taxes. This is the tax-inclusive price used on documents.', roles: ['admin', 'manager'] },

  { name: 'stock_qty', label: 'Stock on hand', type: 'decimal', default: 0, section: 'Inventory', help: 'Changing this value records a manual stock adjustment.' },
  { name: 'reorder_level', label: 'Reorder level', type: 'decimal', min: 0, default: 0, section: 'Inventory' },
  { name: 'warehouse_rack', label: 'Warehouse rack', type: 'select', options: rackOptions, default: null, section: 'Inventory', help: 'Rack used by the warehouse game to place this product. Auto lets the game choose.' },
  { name: 'track_stock', label: 'Track stock', type: 'checkbox', default: 1, section: 'Inventory' },
  { name: 'is_sellable', label: 'Can be sold', type: 'checkbox', default: 1, section: 'Sales & purchasing' },
  { name: 'is_purchasable', label: 'Can be purchased', type: 'checkbox', default: 1, section: 'Sales & purchasing' },
  { name: 'is_manufactured', label: 'Manufactured in-house', type: 'checkbox', default: 0, section: 'Sales & purchasing' },
  { name: 'description', label: 'Description', type: 'textarea', full: true, section: 'Notes' },
];

const resourceRouter = makeResourceRouter({
  key: 'products',
  basePath: '/products',
  title: 'Products',
  singular: 'Product',
  table: 'products',
  numberField: 'sku',
  number: { prefix: 'SKU', year: false, pad: 5 },
  titleField: 'name',
  searchFields: ['t.sku', 't.name', 't.description', 't.ean13', 't.dun14', 't.plu', 'pc.name', 'b.name'],
  filters: [
    { name: 'type', label: 'Type', options: typeOptions },
    { name: 'category_id', label: 'Category', optionsFrom: categoryOptions },
    { name: 'brand_id', label: 'Brand', optionsFrom: brandOptions },
    { name: 'status', label: 'Status', options: statusOptions },
  ],
  orderBy: 't.name ASC',
  select: "t.*, pc.name AS category_name, b.name AS brand_name, (SELECT GROUP_CONCAT(pp.plu ORDER BY pp.plu SEPARATOR '\\n') FROM product_plu_codes pp WHERE pp.product_id = t.id) AS additional_plu",
  joins: 'LEFT JOIN product_categories pc ON pc.id = t.category_id LEFT JOIN brands b ON b.id = t.brand_id',
  fields,
  columns: [
    { key: 'name', label: 'Product', type: 'primary', sub: 'sku' },
    { key: 'brand_name', label: 'Brand' },
    { key: 'category_name', label: 'Category' },
    { key: 'type', label: 'Type', type: 'status' },
    { key: 'stock_qty', label: 'In stock', type: 'stock', align: 'right', unitKey: 'unit', reorderKey: 'reorder_level', trackKey: 'track_stock' },
    { key: 'sale_price', label: 'Sale price (incl. VAT)', type: 'money', align: 'right', roles: ['admin', 'manager'] },
    { key: 'cost_price', label: 'Net cost', type: 'money', align: 'right', roles: ['admin', 'manager'] },
    { key: 'margin', label: 'Net margin', type: 'margin', align: 'right', saleKey: 'sale_price', costKey: 'cost_price', roles: ['admin', 'manager'] },
    { key: 'status', label: 'Status', type: 'status' },
  ],
  showData: async (row) => ({ productBarcodes: productBarcodes(row) }),
  beforeCreate: async (data, req) => applyPricingAndRules(data, null, req),
  beforeUpdate: async (data, req, existing) => applyPricingAndRules(data, existing, req),
  afterCreate: async (id, data, req) => {
    await syncAdditionalPlus(id, req._additionalPluValues || []);
  },
  afterUpdate: async (id, data, existing, req) => {
    await syncAdditionalPlus(id, req._additionalPluValues || []);
    const before = Number(existing.stock_qty || 0);
    const after = Number(data.stock_qty || 0);
    if (Math.abs(after - before) > 0.0001) {
      await getPool().query(
        `INSERT INTO stock_movements (product_id, movement_type, quantity, unit_cost, reference_type, reference_id, notes, created_by)
         VALUES (?, 'adjustment', ?, ?, 'manual', ?, ?, ?)`,
        [
          id,
          after - before,
          data.cost_price || 0,
          id,
          'Manual adjustment via product form',
          req.session.user.id,
        ],
      );
    }
  },
  relatedLoader: async (row) => {
    const movements = await query(
      `SELECT id, movement_type, quantity, unit_cost, notes, created_at
         FROM stock_movements WHERE product_id = ? ORDER BY created_at DESC, id DESC LIMIT 10`,
      [row.id],
    );
    const boms = await query(
      `SELECT b.id, b.name, b.version, b.output_qty, b.status,
              (SELECT COUNT(*) FROM bom_items bi WHERE bi.bom_id = b.id) AS component_count
         FROM boms b WHERE b.product_id = ? ORDER BY b.id DESC`,
      [row.id],
    );
    const customerCodes = await query(
      `SELECT cpc.id, c.company_name AS customer_name, cpc.code, cpc.description
         FROM customer_product_codes cpc
         JOIN customers c ON c.id = cpc.customer_id
        WHERE cpc.product_id = ? ORDER BY c.company_name`,
      [row.id],
    );
    const plus = await query(
      'SELECT plu FROM product_plu_codes WHERE product_id = ? ORDER BY plu',
      [row.id],
    );
    return [
      {
        title: 'Additional PLUs',
        href: null,
        columns: [{ key: 'plu', label: 'PLU' }],
        rows: plus,
        emptyText: 'No additional PLUs are assigned to this product.',
      },
      {
        title: 'Customer product codes',
        href: null,
        columns: [
          { key: 'customer_name', label: 'Customer' },
          { key: 'code', label: 'Customer code' },
          { key: 'description', label: 'Description' },
        ],
        rows: customerCodes,
        emptyText: 'No customer-specific codes are assigned to this product.',
      },
      {
        title: 'Stock movements',
        href: null,
        columns: [
          { key: 'created_at', label: 'Date', type: 'datetime' },
          { key: 'movement_type', label: 'Type', type: 'status' },
          { key: 'quantity', label: 'Qty', type: 'signed', align: 'right' },
          { key: 'notes', label: 'Notes', type: 'stock_note' },
        ],
        rows: movements,
        emptyText: 'No stock movements recorded yet.',
      },
      {
        title: 'Bills of materials',
        href: `/manufacturing/boms?q=${encodeURIComponent(row.sku)}`,
        columns: [
          { key: 'name', label: 'BOM' },
          { key: 'version', label: 'Version' },
          { key: 'component_count', label: 'Components', type: 'number', align: 'right' },
          { key: 'status', label: 'Status', type: 'status' },
        ],
        rows: boms,
        linkBase: '/manufacturing/boms',
        emptyText: 'No BOM uses this product.',
      },
    ];
  },
});

const router = express.Router();

router.get('/barcode', (req, res) => {
  const type = String(req.query.type || '').toLowerCase();
  const code = String(req.query.code || '');
  const download = String(req.query.download || '') === '1';

  let rendered;
  try {
    rendered = renderBarcodeSvg(type, code);
  } catch (err) {
    return res.status(400).type('text/plain').send('Invalid barcode value.');
  }

  res.set({
    'Content-Type': 'image/svg+xml; charset=utf-8',
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
  });
  if (download) {
    res.set('Content-Disposition', `attachment; filename="${barcodeFilename(type, rendered.info)}"`);
  }
  return res.send(rendered.svg);
});

// Fields that must never be carried into a duplicated product. The SKU is
// generated again on save, identifiers must stay unique and stock starts at 0.
const duplicateSkipFields = new Set(['sku', 'old_id', 'ean13', 'dun14', 'plu', 'additional_plu', 'stock_qty']);

// Creating or duplicating a product requires prices, which are hidden from
// staff. Staff can still view products and edit their non-pricing fields.
router.get('/new', requireRole('admin', 'manager'), (req, res, next) => next());
router.post('/', requireRole('admin', 'manager'), (req, res, next) => next());

router.get('/:id/duplicate', requireRole('admin', 'manager'), async (req, res, next) => {
  try {
    const product = await one('SELECT * FROM products WHERE id = ?', [req.params.id]);
    if (!product) {
      const err = new Error(req.t('Product not found.'));
      err.status = 404;
      return next(err);
    }

    const params = new URLSearchParams();
    for (const field of fields) {
      if (duplicateSkipFields.has(field.name)) continue;
      // Do not put restricted values (for example cost or sale price) in the
      // query string for a role that cannot see them.
      if (field.roles && !field.roles.includes(req.session.user.role)) continue;
      const value = product[field.name];
      if (value === null || value === undefined || value === '') continue;
      params.set(field.name, String(value));
    }
    params.set('stock_qty', '0');
    params.set('duplicated', '1');

    return res.redirect(`/products/new?${params.toString()}`);
  } catch (err) {
    return next(err);
  }
});

async function setProductStatus(req, res, next, status) {
  try {
    const product = await one('SELECT id FROM products WHERE id = ?', [req.params.id]);
    if (!product) {
      const err = new Error(req.t('Product not found.'));
      err.status = 404;
      return next(err);
    }

    await getPool().query('UPDATE products SET status = ? WHERE id = ?', [status, product.id]);
    req.flash('success', '{item} updated successfully.', { item: req.t('Product') });
    return res.redirect('/products');
  } catch (err) {
    return next(err);
  }
}

router.post('/:id(\\d+)/deactivate', (req, res, next) => setProductStatus(req, res, next, 'inactive'));
router.post('/:id(\\d+)/activate', (req, res, next) => setProductStatus(req, res, next, 'active'));

router.post('/:id(\\d+)/prices', requireRole('admin', 'manager'), async (req, res, next) => {
  const rawReturn = String(req.body.return_to || '');
  const returnTo = /^\/products(?:\?.*)?$/.test(rawReturn) ? rawReturn : '/products';

  try {
    const product = await one('SELECT id FROM products WHERE id = ?', [req.params.id]);
    if (!product) {
      const err = new Error(req.t('Product not found.'));
      err.status = 404;
      return next(err);
    }

    const errors = [];
    const readValue = (name, label, { max } = {}) => {
      const raw = String(req.body[name] ?? '').trim();
      const value = Number(raw.replace(/,/g, ''));
      if (!raw || !Number.isFinite(value)) {
        errors.push(req.t('{label} must be a valid number.', { label: req.t(label) }));
        return 0;
      }
      if (value < 0) {
        errors.push(req.t('{label} must be at least {min}.', { label: req.t(label), min: 0 }));
        return value;
      }
      if (max !== undefined && value > max) {
        errors.push(req.t('{label} must not exceed {max}.', { label: req.t(label), max }));
        return value;
      }
      return value;
    };

    const readOptionalValue = (name, label) => {
      const raw = String(req.body[name] ?? '').trim();
      if (!raw) return null;
      const value = Number(raw.replace(/,/g, ''));
      if (!Number.isFinite(value)) {
        errors.push(req.t('{label} must be a valid number.', { label: req.t(label) }));
        return null;
      }
      if (value < 0) {
        errors.push(req.t('{label} must be at least {min}.', { label: req.t(label), min: 0 }));
        return null;
      }
      return round2(value);
    };

    let costGross = readValue('cost_gross_price', 'Cost gross price');
    const costVat = readValue('cost_vat_rate', 'Cost VAT rate (%)', { max: 100 });
    const costLevy = readValue('cost_levy_rate', 'Supplier levy rate (%)', { max: 100 });
    let saleGross = readValue('sale_gross_price', 'Sale gross price');
    const saleVat = readValue('sale_vat_rate', 'Sale VAT rate (%)', { max: 100 });
    const costNet = readOptionalValue('cost_price', 'Net cost price');
    const saleNet = readOptionalValue('sale_price', 'Net sale price (incl. VAT)');

    if (errors.length) {
      req.flash('error', errors[0]);
      return res.redirect(returnTo);
    }

    // When the user edits a net price, it is authoritative. If the gross input
    // was not refreshed with the back-calculation button, derive it backwards
    // from the net price using the selected VAT and levy rates.
    const resolvePrice = (gross, computedNet, submittedNet, totalRate) => {
      if (submittedNet === null) return { gross, net: computedNet };
      if (Math.abs(submittedNet - computedNet) <= 0.011) {
        return { gross, net: submittedNet };
      }
      const factor = 1 + (Number(totalRate) || 0) / 100;
      const derivedGross = factor > 0 ? round2(submittedNet / factor) : round2(submittedNet);
      return { gross: derivedGross, net: submittedNet };
    };
    const computedCost = netCost(costGross, costVat, costLevy);
    const computedSale = netSale(saleGross, saleVat);
    const resolvedCost = resolvePrice(costGross, computedCost, costNet, costVat + costLevy);
    const resolvedSale = resolvePrice(saleGross, computedSale, saleNet, saleVat);
    costGross = resolvedCost.gross;
    saleGross = resolvedSale.gross;
    const costPrice = resolvedCost.net;
    const salePrice = resolvedSale.net;

    await getPool().query(
      `UPDATE products
          SET cost_gross_price = ?, cost_vat_rate = ?, cost_levy_rate = ?, cost_price = ?,
              sale_gross_price = ?, sale_vat_rate = ?, sale_price = ?
        WHERE id = ?`,
      [costGross, costVat, costLevy, costPrice, saleGross, saleVat, salePrice, product.id],
    );

    req.flash('success', 'Prices updated successfully.');
    return res.redirect(returnTo);
  } catch (err) {
    return next(err);
  }
});

// Only administrators may delete products. Other roles must deactivate them
// from the product list instead.
router.post('/:id(\\d+)/delete', requireRole('admin'), (req, res, next) => next());

// ------------------------------------------------------------ bulk stock
const BULK_TYPE_OPTIONS = [
  { value: 'finished_good', label: 'Finished good' },
  { value: 'for_sale', label: 'For Sale' },
  { value: 'raw_material', label: 'Raw material' },
  { value: 'consumable', label: 'Consumable' },
  { value: 'service', label: 'Service' },
];

function bulkStockFilters(source = {}) {
  const rawType = String(source.type || '').trim();
  return {
    q: String(source.q || '').trim().slice(0, 100),
    brand_id: Number.parseInt(source.brand_id, 10) || 0,
    category_id: Number.parseInt(source.category_id, 10) || 0,
    type: BULK_TYPE_OPTIONS.some((option) => option.value === rawType) ? rawType : '',
  };
}

function bulkStockFilterQueryString(filters) {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.brand_id) params.set('brand_id', String(filters.brand_id));
  if (filters.category_id) params.set('category_id', String(filters.category_id));
  if (filters.type) params.set('type', filters.type);
  return params.toString();
}

async function loadBulkStockProducts(filters) {
  const where = [];
  const params = [];
  if (filters.q) {
    const like = `%${filters.q}%`;
    where.push('(p.name LIKE ? OR p.sku LIKE ? OR b.name LIKE ?)');
    params.push(like, like, like);
  }
  if (filters.brand_id) {
    where.push('p.brand_id = ?');
    params.push(filters.brand_id);
  }
  if (filters.category_id) {
    where.push('p.category_id = ?');
    params.push(filters.category_id);
  }
  if (filters.type) {
    where.push('p.type = ?');
    params.push(filters.type);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return query(
    `SELECT p.id, p.sku, p.name, p.stock_qty, p.unit, p.type, p.status,
            COALESCE(b.name, '') AS brand_name,
            COALESCE(pc.name, '') AS category_name
       FROM products p
       LEFT JOIN brands b ON b.id = p.brand_id
       LEFT JOIN product_categories pc ON pc.id = p.category_id
       ${whereSql}
      ORDER BY (p.status = 'inactive') ASC, COALESCE(b.name, '') ASC, p.name ASC`,
    params,
  );
}

async function renderBulkStockPage(req, res, status, { errors = {}, posted = {} } = {}) {
  const filters = bulkStockFilters(req.query);
  const [products, brands, categories] = await Promise.all([
    loadBulkStockProducts(filters),
    query('SELECT id, name FROM brands ORDER BY name'),
    query('SELECT id, name FROM product_categories ORDER BY name'),
  ]);
  return res.status(status).render('products/bulk-stock', {
    title: req.t('Bulk stock update'),
    active: 'products-bulk-stock',
    breadcrumbs: [
      { label: req.t('Inventory') },
      { label: req.t('Products'), href: '/products' },
      { label: req.t('Bulk stock update') },
    ],
    products: products.map((row) => ({ ...row, stock_qty: Number(row.stock_qty) || 0 })),
    brandOptions: brands.map((row) => ({ value: String(row.id), label: row.name })),
    categoryOptions: categories.map((row) => ({ value: String(row.id), label: row.name })),
    typeOptions: BULK_TYPE_OPTIONS,
    filters,
    filterQuery: bulkStockFilterQueryString(filters),
    errors,
    posted,
  });
}

router.get('/bulk-stock', requireRole('admin'), async (req, res, next) => {
  try {
    return await renderBulkStockPage(req, res, 200);
  } catch (err) {
    return next(err);
  }
});

router.post('/bulk-stock', requireRole('admin'), async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body.stock_product_id) ? req.body.stock_product_id : [req.body.stock_product_id];
    const values = Array.isArray(req.body.new_stock) ? req.body.new_stock : [req.body.new_stock];
    const entries = [];
    const posted = {};
    for (let i = 0; i < ids.length; i += 1) {
      const productId = Number.parseInt(ids[i], 10);
      if (!Number.isInteger(productId) || productId <= 0) continue;
      const raw = values[i] === undefined || values[i] === null ? '' : String(values[i]);
      if (raw.trim() !== '') posted[productId] = raw;
      entries.push({ productId, rawValue: raw });
    }
    const result = await bulkStock.bulkUpdateStock({
      entries,
      userId: req.session.user.id,
      note: req.t('Bulk stock update'),
      t: req.t,
    });
    if (Object.keys(result.errors).length) {
      return await renderBulkStockPage(req, res, 422, { errors: result.errors, posted });
    }
    if (result.updatedCount > 0) {
      req.flash('success', req.t('{updated} products updated. {unchanged} unchanged.', {
        updated: result.updatedCount,
        unchanged: result.unchangedCount,
      }));
    } else if (result.unchangedCount > 0) {
      req.flash('info', req.t('No stock values changed.'));
    } else {
      req.flash('info', req.t('No stock values were entered.'));
    }
    const queryString = bulkStockFilterQueryString(bulkStockFilters(req.query));
    return res.redirect(`/products/bulk-stock${queryString ? `?${queryString}` : ''}`);
  } catch (err) {
    return next(err);
  }
});

router.use(resourceRouter);

module.exports = router;
