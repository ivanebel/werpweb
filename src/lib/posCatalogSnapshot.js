'use strict';

const { query } = require('../db');

// Bump this when the snapshot shape changes so agents invalidate their ETag
// and download the new fields.
const SNAPSHOT_SCHEMA_VERSION = 2;

const DOCUMENT_TYPES = [
  { value: 'Ticket CF', label: 'Ticket CF', letter: 'B', requiresFiscalCustomer: false },
  { value: 'Ticket Factura A', label: 'Ticket Factura A', letter: 'A', requiresFiscalCustomer: true },
  { value: 'Ticket Factura B', label: 'Ticket Factura B', letter: 'B', requiresFiscalCustomer: true },
  { value: 'Ticket Nota de Crédito A', label: 'Ticket Nota de Crédito A', letter: 'A', requiresFiscalCustomer: true },
  { value: 'Ticket Nota de Crédito B', label: 'Ticket Nota de Crédito B', letter: 'B', requiresFiscalCustomer: true },
  { value: 'DNFH', label: 'DNFH', letter: 'X', requiresFiscalCustomer: false },
  { value: 'Recibo', label: 'Recibo', letter: 'R', requiresFiscalCustomer: false },
];

const PAYMENT_METHODS = [
  { id: 'cash', label: 'Efectivo', icon: 'cash' },
  { id: 'wallet', label: 'Billetera virtual', icon: 'wallet' },
  { id: 'credit', label: 'Tarjeta crédito', icon: 'card' },
  { id: 'debit', label: 'Tarjeta débito', icon: 'card' },
  { id: 'transfer', label: 'Transferencia', icon: 'transfer' },
];

const TICKET_TYPES = {
  'TIQUE (*)': 'Ticket CF',
  'Ticket': 'Ticket CF',
  'TIQUE FACTURA A (*)': 'Ticket Factura A',
  'TIQUE FACTURA B (*)': 'Ticket Factura B',
  'Invoice': 'Ticket Factura B',
  'TIQUE NOTA DE CREDITO B (*)': 'Ticket Nota de Crédito B',
  'Credit note': 'Ticket Nota de Crédito B',
  'DOCUMENTO NO FISCAL': 'DNFH',
  'RECIBO B': 'Recibo',
};

const PAYMENT_LABELS = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
  other: 'Otro',
};

const VAT_LABELS = {
  RI: 'Responsable Inscripto',
  RM: 'Monotributista',
  CF: 'Consumidor Final',
  EX: 'Exento',
};

function money(value) {
  return Number(Number(value || 0).toFixed(2));
}

function quantity(value) {
  return Number(Number(value || 0).toFixed(3));
}

function documentTypeFor(ticketType) {
  return DOCUMENT_TYPES.find((type) => type.value === ticketType) || DOCUMENT_TYPES[0];
}

function mapTicketType(value) {
  const raw = String(value || '').trim();
  return TICKET_TYPES[raw] || 'Ticket CF';
}

function mapPaymentMethod(value) {
  return PAYMENT_LABELS[String(value || '').toLowerCase()] || String(value || 'Efectivo');
}

function mapVatSituation(value) {
  return VAT_LABELS[String(value || '').toUpperCase()] || 'Consumidor Final';
}

function mapDocType(taxId) {
  const digits = String(taxId || '').replace(/\D/g, '');
  if (digits.length === 11) return 'CUIT';
  if (digits.length === 8 || digits.length === 7) return 'DNI';
  return taxId ? 'DOC' : '';
}

function displayUnit(value, weighted) {
  const raw = String(value || '').trim().toLowerCase();
  if (weighted) return raw === 'g' ? 'g' : 'kg';
  if (['', 'pcs', 'pc', 'un', 'unit', 'unidad', 'u'].includes(raw)) return 'un';
  return raw || 'un';
}

function formatDate(value = new Date()) {
  return new Intl.DateTimeFormat('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(value);
}

function timeFrom(value) {
  const raw = String(value || '');
  return raw.length >= 16 ? raw.slice(11, 16) : '';
}

async function loadCatalogVersion() {
  const rows = await query(
    `SELECT DATE_FORMAT(MAX(updated_at), '%Y%m%d%H%i%s') AS version
       FROM (
         SELECT updated_at FROM products
         UNION ALL SELECT updated_at FROM customers
         UNION ALL SELECT updated_at FROM product_categories
         UNION ALL SELECT updated_at FROM brands
       ) changed`,
  );
  return rows[0]?.version || '';
}

async function buildSnapshot({ locationCode } = {}) {
  const locations = await query(
    `SELECT id, code, name, legacy_pos_number
       FROM pos_locations
      WHERE status = 'active'
      ORDER BY id ASC`,
  );

  const requested = String(locationCode || '').trim().toUpperCase().slice(0, 20);
  const location = requested
    ? locations.find((row) => String(row.code || '').toUpperCase() === requested)
    : (locations[0] || { id: null, code: 'POS-01', name: 'POS', legacy_pos_number: null });

  if (requested && !location) {
    const error = new Error(`POS location "${requested}" is not active or does not exist.`);
    error.code = 'POS_LOCATION_NOT_FOUND';
    throw error;
  }

  const recentSalesSql = location.id
    ? `SELECT s.id, s.ticket_type, s.ticket_number, s.sale_date, s.payment_method,
              s.customer_name, s.total, s.pos_id, l.code AS pos_code,
              l.legacy_pos_number
         FROM pos_sales s
         LEFT JOIN pos_locations l ON l.id = s.pos_id
        WHERE s.pos_id = ?
        ORDER BY s.sale_date DESC, s.id DESC
        LIMIT 12`
    : `SELECT s.id, s.ticket_type, s.ticket_number, s.sale_date, s.payment_method,
              s.customer_name, s.total, s.pos_id, l.code AS pos_code,
              l.legacy_pos_number
         FROM pos_sales s
         LEFT JOIN pos_locations l ON l.id = s.pos_id
        ORDER BY s.sale_date DESC, s.id DESC
        LIMIT 12`;

  const [
    users,
    shifts,
    categories,
    products,
    favoriteRows,
    customers,
    supplies,
    sales,
    catalogVersion,
  ] = await Promise.all([
    query(
      `SELECT id, name, role
         FROM users
        WHERE is_active = 1
        ORDER BY (role = 'admin') DESC, id ASC`,
    ),
    query('SELECT id, name FROM shifts ORDER BY id ASC'),
    query(
      `SELECT DISTINCT c.name
         FROM product_categories c
         JOIN products p ON p.category_id = c.id
        WHERE p.status = 'active' AND p.is_sellable = 1
        ORDER BY c.name ASC`,
    ),
    query(
      `SELECT p.id, p.sku, p.ean13, p.plu, p.name,
              b.name AS brand, c.name AS category,
              p.sale_price, p.sale_vat_rate, p.sold_by_weight, p.unit,
              p.stock_qty, p.units_per_pack
         FROM products p
         LEFT JOIN brands b ON b.id = p.brand_id
         LEFT JOIN product_categories c ON c.id = p.category_id
        WHERE p.status = 'active' AND p.is_sellable = 1
        ORDER BY p.name ASC`,
    ),
    query(
      `SELECT i.product_id, p.name, SUM(i.quantity) AS qty
         FROM pos_sale_items i
         JOIN pos_sales s ON s.id = i.sale_id
         JOIN products p ON p.id = i.product_id
        WHERE p.status = 'active' AND p.is_sellable = 1
        GROUP BY i.product_id, p.name
        ORDER BY qty DESC
        LIMIT 30`,
    ),
    query(
      `SELECT id, customer_no, agent_customer_id, company_name, tax_id, tax_id_type, vat_situation, address_line1
         FROM customers
        WHERE status = 'active'
        ORDER BY id ASC`,
    ),
    query(
      `SELECT id, code, name, unit, sort_order
         FROM internal_supplies
        WHERE active = 1
        ORDER BY sort_order ASC, name ASC`,
    ),
    query(recentSalesSql, location.id ? [location.id] : []),
    loadCatalogVersion(),
  ]);

  const cashier = users[0] || { name: 'Cajero' };
  const shift = shifts.find((item) => /tarde/i.test(item.name)) || shifts[0] || { name: 'Turno actual' };

  const favoriteIds = [];
  const favoriteNames = new Set();
  for (const row of favoriteRows) {
    const key = String(row.name || '').trim().toLowerCase();
    if (!key || favoriteNames.has(key)) continue;
    favoriteNames.add(key);
    favoriteIds.push(String(row.product_id));
    if (favoriteIds.length === 6) break;
  }
  if (favoriteIds.length < 6) {
    for (const product of products) {
      const key = String(product.name || '').trim().toLowerCase();
      if (!key || favoriteNames.has(key)) continue;
      favoriteNames.add(key);
      favoriteIds.push(String(product.id));
      if (favoriteIds.length === 6) break;
    }
  }

  const normalizedProducts = products.map((product) => ({
    id: String(product.id),
    sku: String(product.sku || ''),
    code: String(product.sku || ''),
    barcode: String(product.ean13 || ''),
    plu: product.plu === null || product.plu === undefined ? '' : String(product.plu),
    name: String(product.name || ''),
    brand: String(product.brand || ''),
    category: String(product.category || ''),
    price: money(product.sale_price),
    taxRate: Number(product.sale_vat_rate || 0),
    unit: displayUnit(product.unit, Number(product.sold_by_weight) === 1),
    weighted: Number(product.sold_by_weight) === 1,
    inStock: Number(product.stock_qty || 0) > 0,
    unitsPerPack: Math.max(1, Number(product.units_per_pack || 1)),
  }));

  const normalizedCustomers = customers.map((customer) => {
    const isDefault = String(customer.customer_no || '').toUpperCase() === 'CUS-00001'
      || /^consumidor final$/i.test(String(customer.company_name || '').trim());
    return {
      id: isDefault ? 'cf' : String(customer.id),
      agentCustomerId: isDefault ? null : (customer.agent_customer_id || null),
      name: isDefault ? 'CONSUMIDOR FINAL' : String(customer.company_name || ''),
      docType: isDefault ? '' : String(customer.tax_id_type || mapDocType(customer.tax_id)),
      docNumber: isDefault ? '' : String(customer.tax_id || ''),
      vat: isDefault ? 'Consumidor Final' : mapVatSituation(customer.vat_situation),
      address: isDefault ? '' : String(customer.address_line1 || ''),
      isDefault,
    };
  });

  if (!normalizedCustomers.some((customer) => customer.isDefault)) {
    normalizedCustomers.unshift({
      id: 'cf',
      name: 'CONSUMIDOR FINAL',
      docType: '',
      docNumber: '',
      vat: 'Consumidor Final',
      address: '',
      isDefault: true,
    });
  }

  const saleIds = sales.map((sale) => sale.id);
  let saleItems = [];
  if (saleIds.length) {
    saleItems = await query(
      `SELECT i.sale_id, i.product_id, i.description, i.quantity, i.unit_price,
              p.name AS product_name
         FROM pos_sale_items i
         LEFT JOIN products p ON p.id = i.product_id
        WHERE i.sale_id IN (${saleIds.map(() => '?').join(', ')})
        ORDER BY i.id ASC`,
      saleIds,
    );
  }

  const itemsBySale = new Map();
  for (const item of saleItems) {
    const list = itemsBySale.get(item.sale_id) || [];
    list.push({
      name: String(item.product_name || item.description || 'Producto'),
      qty: quantity(item.quantity),
      price: money(item.unit_price),
    });
    itemsBySale.set(item.sale_id, list);
  }

  const recentSales = sales.map((sale) => {
    const ticketType = mapTicketType(sale.ticket_type);
    const documentType = documentTypeFor(ticketType);
    return {
      id: String(sale.id),
      time: timeFrom(sale.sale_date),
      type: ticketType,
      letter: documentType.letter,
      pos: String(sale.legacy_pos_number || sale.pos_code || sale.pos_id || ''),
      number: String(sale.ticket_number || ''),
      total: money(sale.total),
      payment: mapPaymentMethod(sale.payment_method),
      status: ticketType === 'Recibo' ? 'Recibo' : 'Fiscalizada',
      customer: String(sale.customer_name || 'Consumidor Final'),
      items: itemsBySale.get(sale.id) || [],
    };
  });

  const versionBase = `real-${catalogVersion || new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}-s${SNAPSHOT_SCHEMA_VERSION}`;
  const resolvedVersion = requested ? `${versionBase}-${location.code}` : versionBase;

  return {
    source: 'erp',
    catalogVersion: resolvedVersion,
    generatedAt: new Date().toISOString(),
    store: {
      name: String(location.name || 'POS').toUpperCase(),
      pointOfSale: location.legacy_pos_number ? `PV ${location.legacy_pos_number}` : String(location.code || ''),
      locationCode: String(location.code || ''),
      cashier: String(cashier.name || 'Cajero'),
      shift: String(shift.name || 'Turno actual'),
      date: formatDate(),
    },
    locations: locations.map((row) => ({
      code: String(row.code || ''),
      name: String(row.name || ''),
      legacyPosNumber: row.legacy_pos_number || null,
    })),
    categories: categories.map((category) => String(category.name)),
    favorites: favoriteIds,
    products: normalizedProducts,
    customers: normalizedCustomers,
    supplies: supplies.map((supply) => ({
      id: String(supply.id),
      code: String(supply.code || ''),
      name: String(supply.name || ''),
      unit: String(supply.unit || 'un'),
    })),
    recentSales,
    documentTypes: DOCUMENT_TYPES,
    paymentMethods: PAYMENT_METHODS,
  };
}

module.exports = { buildSnapshot, DOCUMENT_TYPES, PAYMENT_METHODS };
