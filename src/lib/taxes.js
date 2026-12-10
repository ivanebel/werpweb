'use strict';

const { query } = require('../db');
const { todayISO } = require('./helpers');

const SALES_STATUSES = ['sent', 'paid', 'overdue'];
const PURCHASE_STATUSES = ['received', 'paid', 'overdue'];
// Non-fiscal purchase documents do not support VAT credits or tax perceptions
// until they are converted into a fiscal document.
const NON_FISCAL_DOCUMENT_CODES = [999];
const WITHHOLDING_TYPE_OPTIONS = [
  { value: 'none', label: 'Unclassified' },
  { value: 'iibb', label: 'IIBB (Ingresos Brutos)' },
  { value: 'vat', label: 'VAT / IVA' },
  { value: 'income', label: 'Income tax' },
  { value: 'municipal', label: 'Municipal tax' },
  { value: 'social_security', label: 'Social security contributions' },
  { value: 'other', label: 'Other' },
];
const WITHHOLDING_TYPES = WITHHOLDING_TYPE_OPTIONS.map((option) => option.value);

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

function validDate(value) {
  const raw = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  return Number.isNaN(new Date(`${raw}T00:00:00Z`).getTime()) ? null : raw;
}

function lastDayOfMonth(period) {
  const [year, month] = String(period).split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

function monthRange(date = todayISO(), offset = 0) {
  const base = validDate(date) || todayISO();
  const [year, month] = base.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1 + Number(offset || 0), 1));
  const period = shifted.toISOString().slice(0, 7);
  return { from: `${period}-01`, to: lastDayOfMonth(period) };
}

function normalizeRange(from, to) {
  const today = todayISO();
  const defaultRange = monthRange(today, 0);
  const start = validDate(from) || defaultRange.from;
  const end = validDate(to) || defaultRange.to;
  return start <= end ? { from: start, to: end } : { from: end, to: start };
}

function isCreditNote(typeName) {
  const normalized = String(typeName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  return normalized.includes('NOTA DE CREDITO');
}

function documentSign(typeName) {
  return isCreditNote(typeName) ? -1 : 1;
}

function isPosCreditNote(ticketType) {
  const text = normalizeTaxText(ticketType);
  return text.includes('CREDITO')
    || text.includes('CREDIT NOTE')
    || text.includes('DEVOLUCION')
    || text.includes('RETURN');
}

function normalizeTaxText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
}

/**
 * Some legacy purchase levies were saved with tax_type "other" even though
 * their name clearly identifies an IIBB perception. Only "other" rows are
 * inferred; an explicit VAT, municipal or income classification is respected.
 */
function looksLikeIibb(row) {
  const text = normalizeTaxText(`${row && row.code || ''} ${row && row.name || ''}`);
  return /\bIIBB\b/.test(text) || /\bINGRESOS BRUTOS\b/.test(text);
}

function resolveJurisdiction(jurisdictions, { id = null, code = '', name = '' } = {}) {
  const list = Array.isArray(jurisdictions) ? jurisdictions : [];
  if (id !== null && id !== undefined && id !== '') {
    const match = list.find((row) => Number(row.id) === Number(id));
    if (match) return match;
  }
  const normalizedCode = normalizeTaxText(code).trim();
  if (normalizedCode) {
    const match = list.find((row) => normalizeTaxText(row.code).trim() === normalizedCode);
    if (match) return match;
  }
  const normalizedName = normalizeTaxText(name).trim();
  if (normalizedName) {
    const match = list.find((row) => normalizeTaxText(row.name).trim() === normalizedName);
    if (match) return match;
  }
  return null;
}

function classifyPurchaseLevy(row, jurisdictions) {
  const rawType = String(row.definition_tax_type || row.tax_type || 'other').toLowerCase();
  const inferred = rawType === 'other' && looksLikeIibb(row);
  const classified = rawType === 'iibb' || inferred ? 'iibb' : rawType;
  const jurisdiction = classified === 'iibb'
    ? resolveJurisdiction(jurisdictions, {
      id: row.definition_jurisdiction_id ?? row.jurisdiction_id ?? null,
      code: row.definition_jurisdiction_code || row.jurisdiction_code || '',
      name: row.definition_jurisdiction_name || row.jurisdiction_name || '',
    })
    : null;
  return {
    classified_tax_type: classified,
    classification_inferred: inferred,
    effective_jurisdiction_id: jurisdiction ? Number(jurisdiction.id) : null,
    effective_jurisdiction_name: jurisdiction
      ? jurisdiction.name
      : (row.definition_jurisdiction_name || row.jurisdiction_name || null),
  };
}

function includedStatus(kind, status) {
  return (kind === 'sales' ? SALES_STATUSES : PURCHASE_STATUSES).includes(String(status));
}

function isNonFiscalDocumentType(code) {
  const value = Number.parseInt(code, 10);
  return Number.isInteger(value) && NON_FISCAL_DOCUMENT_CODES.includes(value);
}

function invoiceTax(invoice, items) {
  const subtotal = Math.max(0, Number(invoice.subtotal) || 0);
  const total = Math.max(0, Number(invoice.total) || 0);
  const levyTotal = Math.max(0, Number(invoice.levy_total) || 0);
  const totalBeforeLevies = Math.max(0, total - levyTotal);
  const ratio = subtotal > 0 ? Math.min(1, Math.max(0, totalBeforeLevies / subtotal)) : 1;
  const sign = documentSign(invoice.document_type_name);
  const byRate = new Map();
  let vatRaw = 0;

  for (const item of items || []) {
    const rate = Math.max(0, Number(item.tax_rate) || 0);
    const lineTotal = Math.max(0, Number(item.line_total) || 0) * ratio;
    const base = rate > 0 ? lineTotal / (1 + rate / 100) : lineTotal;
    const itemVat = lineTotal - base;
    vatRaw += itemVat;
    const entry = byRate.get(rate) || { rate, base: 0, vat: 0 };
    entry.base += base;
    entry.vat += itemVat;
    byRate.set(rate, entry);
  }

  // Fall back to the stored invoice tax if an old invoice has no item rows.
  if (!byRate.size && Number(invoice.tax_total) > 0) {
    const vat = Number(invoice.tax_total) * ratio;
    vatRaw = vat;
    byRate.set(0, { rate: 0, base: total - vat, vat });
  }

  const gross = round2(totalBeforeLevies * sign);
  const vat = round2(vatRaw * sign);
  return {
    sign,
    ratio,
    gross,
    net: round2(gross - vat),
    vat,
    levy: round2(levyTotal * sign),
    by_rate: [...byRate.values()]
      .map((entry) => ({
        rate: entry.rate,
        base: round2(entry.base * sign),
        vat: round2(entry.vat * sign),
      }))
      .sort((a, b) => a.rate - b.rate),
  };
}

function addVatRate(target, entry, kind) {
  const current = target.get(entry.rate) || {
    rate: entry.rate,
    sales_base: 0,
    sales_vat: 0,
    purchase_base: 0,
    purchase_vat: 0,
  };
  if (kind === 'sales') {
    current.sales_base += entry.base;
    current.sales_vat += entry.vat;
  } else {
    current.purchase_base += entry.base;
    current.purchase_vat += entry.vat;
  }
  target.set(entry.rate, current);
}

function buildVatByRate(salesInvoices, purchaseInvoices) {
  const rates = new Map();
  for (const invoice of salesInvoices) {
    for (const entry of invoice.by_rate) addVatRate(rates, entry, 'sales');
  }
  for (const invoice of purchaseInvoices) {
    for (const entry of invoice.by_rate) addVatRate(rates, entry, 'purchase');
  }
  return [...rates.values()]
    .map((entry) => ({
      ...entry,
      sales_base: round2(entry.sales_base),
      sales_vat: round2(entry.sales_vat),
      purchase_base: round2(entry.purchase_base),
      purchase_vat: round2(entry.purchase_vat),
      net_vat: round2(entry.sales_vat - entry.purchase_vat),
    }))
    .sort((a, b) => a.rate - b.rate);
}

function buildIibbRows({
  taxBase,
  defaultJurisdiction,
  jurisdictions,
  coefficients = new Map(),
  perceptions,
  withholdings,
  levies = new Map(),
}) {
  const rows = new Map();
  const defaultId = defaultJurisdiction ? Number(defaultJurisdiction.id) : null;
  const ensure = (jurisdiction) => {
    const id = jurisdiction && jurisdiction.id !== null && jurisdiction.id !== undefined ? Number(jurisdiction.id) : null;
    const key = id === null ? 'unassigned' : String(id);
    if (!rows.has(key)) {
      rows.set(key, {
        jurisdiction_id: id,
        code: jurisdiction ? jurisdiction.code : '',
        name: jurisdiction ? jurisdiction.name : '',
        unassigned: id === null,
        coefficient: 0,
        coefficient_source: 'none',
        tax_base: 0,
        rate: 0,
        calculated: 0,
        perceptions: 0,
        withholdings: 0,
        levies: 0,
        net: 0,
        is_default: id !== null && id === defaultId,
      });
    }
    return rows.get(key);
  };

  for (const jurisdiction of jurisdictions || []) {
    const id = Number(jurisdiction.id);
    const isActive = jurisdiction.status === 'active';
    const hasActivity = perceptions.has(id) || withholdings.has(id) || levies.has(id);
    if (!isActive && !hasActivity) continue;
    const hasAnnual = isActive && coefficients.has(id);
    const coefficient = isActive
      ? Math.max(0, Number(hasAnnual ? coefficients.get(id) : jurisdiction.sales_share) || 0)
      : 0;
    if (coefficient <= 0 && id !== defaultId && !hasActivity) continue;
    const row = ensure(jurisdiction);
    row.coefficient = round2(coefficient);
    row.coefficient_source = hasAnnual ? 'annual' : (isActive ? 'default' : 'inactive');
    row.tax_base = round2(taxBase * coefficient / 100);
    row.rate = Number(jurisdiction.iibb_rate) || 0;
    row.calculated = round2(row.tax_base * row.rate / 100);
  }

  for (const [key, amount] of perceptions.entries()) {
    const jurisdiction = (jurisdictions || []).find((item) => Number(item.id) === Number(key));
    const row = ensure(jurisdiction || { id: Number(key), code: '', name: '' });
    row.perceptions = round2(row.perceptions + amount);
  }

  for (const [key, amount] of withholdings.entries()) {
    if (key === null || key === undefined) {
      ensure(null);
    } else {
      const jurisdiction = (jurisdictions || []).find((item) => Number(item.id) === Number(key));
      ensure(jurisdiction || { id: Number(key), code: '', name: '' });
    }
    const row = rows.get(key === null || key === undefined ? 'unassigned' : String(key));
    row.withholdings = round2(row.withholdings + amount);
  }

  for (const [key, amount] of levies.entries()) {
    if (key === null || key === undefined) {
      ensure(null);
    } else {
      const jurisdiction = (jurisdictions || []).find((item) => Number(item.id) === Number(key));
      ensure(jurisdiction || { id: Number(key), code: '', name: '' });
    }
    const row = rows.get(key === null || key === undefined ? 'unassigned' : String(key));
    row.levies = round2(row.levies + amount);
  }

  const result = [...rows.values()].map((row) => ({
    ...row,
    net: round2(row.calculated - row.perceptions - row.withholdings - row.levies),
  }));
  result.sort((a, b) => {
    if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
    if (a.unassigned !== b.unassigned) return a.unassigned ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
  return result;
}

async function loadTaxSettings() {
  const rows = await query('SELECT * FROM tax_settings WHERE id = 1 LIMIT 1');
  return rows[0] || null;
}

async function loadJurisdictions({ activeOnly = false } = {}) {
  return query(
    `SELECT * FROM tax_jurisdictions
      ${activeOnly ? "WHERE status = 'active'" : ''}
      ORDER BY name`,
  );
}

function normalizeFiscalYear(value, fallback = new Date().getUTCFullYear()) {
  const year = Number.parseInt(value, 10);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return fallback;
  return year;
}

async function loadJurisdictionCoefficients(fiscalYear) {
  const year = normalizeFiscalYear(fiscalYear);
  const rows = await query(
    `SELECT jurisdiction_id, coefficient, notes
       FROM tax_jurisdiction_coefficients
      WHERE fiscal_year = ?
      ORDER BY jurisdiction_id`,
    [year],
  );
  return new Map(rows.map((row) => [Number(row.jurisdiction_id), Number(row.coefficient) || 0]));
}

async function loadInvoiceItems(table, foreignKey, ids) {
  if (!ids.length) return new Map();
  const placeholders = ids.map(() => '?').join(',');
  const rows = await query(
    `SELECT \`${foreignKey}\` AS invoice_id, tax_rate, line_total
       FROM \`${table}\`
      WHERE \`${foreignKey}\` IN (${placeholders})`,
    ids,
  );
  const map = new Map();
  for (const row of rows) {
    const id = Number(row.invoice_id);
    const list = map.get(id) || [];
    list.push(row);
    map.set(id, list);
  }
  return map;
}

async function loadSalesInvoices(from, to) {
  return query(
    `SELECT i.id, i.invoice_no AS number, i.invoice_date AS date, i.subtotal, i.discount_total,
            i.tax_total, i.total, i.status, i.document_type_code,
            fdt.name AS document_type_name, c.company_name AS party_name
       FROM sales_invoices i
       JOIN customers c ON c.id = i.customer_id
       LEFT JOIN fiscal_document_types fdt ON fdt.code = i.document_type_code
      WHERE i.invoice_date BETWEEN ? AND ?
        AND i.status IN (${SALES_STATUSES.map(() => '?').join(',')})
      ORDER BY i.invoice_date, i.id`,
    [from, to, ...SALES_STATUSES],
  );
}

async function loadPurchaseInvoices(from, to) {
  return query(
    `SELECT i.id, i.bill_no AS number, i.invoice_date AS date, i.subtotal, i.discount_total,
            i.tax_total, i.levy_total, i.total, i.status, i.document_type_code,
            fdt.name AS document_type_name, s.company_name AS party_name
       FROM purchase_invoices i
       JOIN suppliers s ON s.id = i.supplier_id
       LEFT JOIN fiscal_document_types fdt ON fdt.code = i.document_type_code
      WHERE i.invoice_date BETWEEN ? AND ?
        AND i.status IN (${PURCHASE_STATUSES.map(() => '?').join(',')})
        AND COALESCE(i.document_type_code, 0) <> 999
      ORDER BY i.invoice_date, i.id`,
    [from, to, ...PURCHASE_STATUSES],
  );
}

async function loadPosSales(from, to) {
  return query(
    `SELECT s.id, s.ticket_type, s.ticket_number, s.sale_date AS date,
            s.subtotal, s.discount_total, s.tax_total, s.total,
            l.code AS pos_code, l.name AS pos_name
       FROM pos_sales s
       JOIN pos_locations l ON l.id = s.pos_id
      WHERE s.sale_date >= ?
        AND s.sale_date < DATE_ADD(?, INTERVAL 1 DAY)
      ORDER BY s.sale_date, s.id`,
    [from, to],
  );
}

async function loadPerceptions(from, to) {
  return query(
    `SELECT p.id, p.invoice_id, p.amount, p.reference, p.certificate_number, p.notes,
            j.id AS jurisdiction_id, j.code AS jurisdiction_code, j.name AS jurisdiction_name,
            i.bill_no AS number, i.invoice_date AS date,
            fdt.name AS document_type_name, s.company_name AS party_name
       FROM purchase_invoice_perceptions p
       JOIN purchase_invoices i ON i.id = p.invoice_id
       JOIN suppliers s ON s.id = i.supplier_id
       JOIN tax_jurisdictions j ON j.id = p.jurisdiction_id
       LEFT JOIN fiscal_document_types fdt ON fdt.code = i.document_type_code
      WHERE i.invoice_date BETWEEN ? AND ?
        AND i.status IN (${PURCHASE_STATUSES.map(() => '?').join(',')})
        AND COALESCE(i.document_type_code, 0) <> 999
      ORDER BY i.invoice_date, i.id, j.name`,
    [from, to, ...PURCHASE_STATUSES],
  );
}

async function loadPurchaseLevies(from, to) {
  return query(
    `SELECT l.id, l.invoice_id, l.levy_id, l.code, l.name, l.tax_type, l.jurisdiction_id,
            l.jurisdiction_code, l.jurisdiction_name, l.percentage, l.base_amount, l.amount,
            l.certificate_number,
            tl.tax_type AS definition_tax_type,
            tl.jurisdiction_id AS definition_jurisdiction_id,
            cj.code AS definition_jurisdiction_code,
            cj.name AS definition_jurisdiction_name,
            i.bill_no AS number, i.invoice_date AS date,
            fdt.name AS document_type_name, s.company_name AS party_name
       FROM purchase_invoice_levies l
       JOIN purchase_invoices i ON i.id = l.invoice_id
       JOIN suppliers s ON s.id = i.supplier_id
       JOIN tax_levies tl ON tl.id = l.levy_id
       LEFT JOIN tax_jurisdictions cj ON cj.id = tl.jurisdiction_id
       LEFT JOIN fiscal_document_types fdt ON fdt.code = i.document_type_code
      WHERE i.invoice_date BETWEEN ? AND ?
        AND i.status IN (${PURCHASE_STATUSES.map(() => '?').join(',')})
        AND COALESCE(i.document_type_code, 0) <> 999
      ORDER BY i.invoice_date, i.id, l.sort_order, l.id`,
    [from, to, ...PURCHASE_STATUSES],
  );
}

async function loadDraftPurchaseSummary(from, to) {
  const rows = await query(
    `SELECT COUNT(*) AS count,
            COALESCE(SUM(total), 0) AS total,
            COALESCE(SUM(levy_total), 0) AS levies
       FROM purchase_invoices
      WHERE invoice_date BETWEEN ? AND ?
        AND status = 'draft'
        AND COALESCE(document_type_code, 0) <> 999`,
    [from, to],
  );
  return rows[0] || { count: 0, total: 0, levies: 0 };
}

async function loadNonFiscalPurchaseSummary(from, to) {
  const rows = await query(
    `SELECT COUNT(*) AS count,
            COALESCE(SUM(total), 0) AS total
       FROM purchase_invoices
      WHERE invoice_date BETWEEN ? AND ?
        AND status IN (${PURCHASE_STATUSES.map(() => '?').join(',')})
        AND document_type_code = 999`,
    [from, to, ...PURCHASE_STATUSES],
  );
  return rows[0] || { count: 0, total: 0 };
}

async function loadWithholdings(from, to) {
  return query(
    `SELECT pa.id, pa.payment_id, pa.amount, pa.percentage, pa.reference, pa.certificate_number,
            pa.notes, pa.tax_type, pa.jurisdiction_id, pa.tax_levy_id,
            j.code AS jurisdiction_code, j.name AS jurisdiction_name,
            tl.code AS tax_levy_code, tl.name AS tax_levy_name,
            p.payment_no AS number, p.payment_date AS date, c.company_name AS party_name
       FROM payment_adjustments pa
       JOIN payments p ON p.id = pa.payment_id
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN tax_jurisdictions j ON j.id = pa.jurisdiction_id
       LEFT JOIN tax_levies tl ON tl.id = pa.tax_levy_id
      WHERE pa.kind = 'withholding'
        AND p.direction = 'customer'
        AND p.payment_date BETWEEN ? AND ?
      ORDER BY p.payment_date, p.id, pa.sort_order, pa.id`,
    [from, to],
  );
}

async function buildTaxReport(from, to) {
  const range = normalizeRange(from, to);
  const fiscalYear = normalizeFiscalYear(String(range.from).slice(0, 4));
  const [settings, jurisdictions, salesInvoices, posSaleRows, purchaseInvoices, purchaseLevies, perceptions, withholdings, annualCoefficients, draftPurchases, nonFiscalPurchases] = await Promise.all([
    loadTaxSettings(),
    loadJurisdictions(),
    loadSalesInvoices(range.from, range.to),
    loadPosSales(range.from, range.to),
    loadPurchaseInvoices(range.from, range.to),
    loadPurchaseLevies(range.from, range.to),
    loadPerceptions(range.from, range.to),
    loadWithholdings(range.from, range.to),
    loadJurisdictionCoefficients(fiscalYear),
    loadDraftPurchaseSummary(range.from, range.to),
    loadNonFiscalPurchaseSummary(range.from, range.to),
  ]);

  const [salesItems, posSaleItems, purchaseItems] = await Promise.all([
    loadInvoiceItems('sales_invoice_items', 'invoice_id', salesInvoices.map((row) => Number(row.id))),
    loadInvoiceItems('pos_sale_items', 'sale_id', posSaleRows.map((row) => Number(row.id))),
    loadInvoiceItems('purchase_invoice_items', 'invoice_id', purchaseInvoices.map((row) => Number(row.id))),
  ]);

  const sales = salesInvoices.map((invoice) => ({
    ...invoice,
    ...invoiceTax(invoice, salesItems.get(Number(invoice.id)) || []),
  }));
  const posSales = posSaleRows.map((sale) => {
    const documentTypeName = isPosCreditNote(sale.ticket_type) ? 'NOTA DE CREDITO' : 'FACTURA';
    return {
      ...sale,
      document_type_name: documentTypeName,
      ...invoiceTax(
        { ...sale, levy_total: 0, document_type_name: documentTypeName },
        posSaleItems.get(Number(sale.id)) || [],
      ),
    };
  });
  const purchases = purchaseInvoices.map((invoice) => ({
    ...invoice,
    ...invoiceTax(invoice, purchaseItems.get(Number(invoice.id)) || []),
  }));
  const levyRows = purchaseLevies.map((row) => {
    const sign = documentSign(row.document_type_name);
    return {
      ...row,
      ...classifyPurchaseLevy(row, jurisdictions),
      sign,
      signed_amount: round2(Number(row.amount) * sign),
    };
  });
  const levyByJurisdiction = new Map();
  let iibbLevyTotal = 0;
  let purchaseVatLevyTotal = 0;
  let otherLevyTotal = 0;
  let unassignedIibbLevyCount = 0;
  let inferredIibbLevyCount = 0;
  for (const row of levyRows) {
    if (row.classified_tax_type === 'iibb') {
      const jurisdictionId = row.effective_jurisdiction_id;
      const key = jurisdictionId === null || jurisdictionId === undefined ? null : Number(jurisdictionId);
      levyByJurisdiction.set(
        key,
        round2((levyByJurisdiction.get(key) || 0) + row.signed_amount),
      );
      iibbLevyTotal = round2(iibbLevyTotal + row.signed_amount);
      if (key === null) unassignedIibbLevyCount += 1;
      if (row.classification_inferred) inferredIibbLevyCount += 1;
    } else if (row.classified_tax_type === 'vat') {
      purchaseVatLevyTotal = round2(purchaseVatLevyTotal + row.signed_amount);
    } else {
      otherLevyTotal = round2(otherLevyTotal + row.signed_amount);
    }
  }
  const purchaseLevyTotal = round2(iibbLevyTotal + purchaseVatLevyTotal + otherLevyTotal);

  const invoiceGross = round2(sales.reduce((sum, invoice) => sum + invoice.gross, 0));
  const invoiceNet = round2(sales.reduce((sum, invoice) => sum + invoice.net, 0));
  const invoiceVat = round2(sales.reduce((sum, invoice) => sum + invoice.vat, 0));
  const includePosSales = !settings
    || settings.include_pos_sales === null
    || settings.include_pos_sales === undefined
    ? true
    : Number(settings.include_pos_sales) === 1;
  const posGross = round2(posSales.reduce((sum, sale) => sum + sale.gross, 0));
  const posNet = round2(posSales.reduce((sum, sale) => sum + sale.net, 0));
  const posVat = round2(posSales.reduce((sum, sale) => sum + sale.vat, 0));
  const grossSales = round2(invoiceGross + (includePosSales ? posGross : 0));
  const netSales = round2(invoiceNet + (includePosSales ? posNet : 0));
  const outputVat = round2(invoiceVat + (includePosSales ? posVat : 0));
  const grossPurchases = round2(purchases.reduce((sum, invoice) => sum + invoice.gross, 0));
  const netPurchases = round2(purchases.reduce((sum, invoice) => sum + invoice.net, 0));
  const inputVat = round2(purchases.reduce((sum, invoice) => sum + invoice.vat, 0));
  const vatByRate = buildVatByRate(
    includePosSales ? [...sales, ...posSales] : sales,
    purchases,
  );
  const vatWithholdings = round2(withholdings.reduce((sum, row) => {
    const type = WITHHOLDING_TYPES.includes(row.tax_type) ? row.tax_type : 'none';
    return type === 'vat' ? sum + Number(row.amount || 0) : sum;
  }, 0));
  const vatNetBeforeWithholdings = round2(outputVat - inputVat);
  const vatNet = round2(vatNetBeforeWithholdings - purchaseVatLevyTotal - vatWithholdings);

  const perceptionByJurisdiction = new Map();
  const perceptionRows = perceptions.map((row) => {
    const sign = documentSign(row.document_type_name);
    const signed = round2(Number(row.amount) * sign);
    const jurisdictionId = Number(row.jurisdiction_id);
    perceptionByJurisdiction.set(
      jurisdictionId,
      round2((perceptionByJurisdiction.get(jurisdictionId) || 0) + signed),
    );
    return {
      ...row,
      sign,
      signed_amount: signed,
      is_credit_note: sign < 0,
    };
  });

  const withholdingByJurisdiction = new Map();
  const withholdingByType = Object.fromEntries(WITHHOLDING_TYPES.map((type) => [type, 0]));
  let unclassifiedCount = 0;
  let unassignedIibbCount = 0;
  const withholdingRows = withholdings.map((row) => {
    const type = WITHHOLDING_TYPES.includes(row.tax_type) ? row.tax_type : 'none';
    const amount = round2(Number(row.amount) || 0);
    const jurisdictionId = row.jurisdiction_id === null || row.jurisdiction_id === undefined
      ? null
      : Number(row.jurisdiction_id);
    withholdingByType[type] = round2(withholdingByType[type] + amount);
    if (type === 'none') unclassifiedCount += 1;
    if (type === 'iibb') {
      if (jurisdictionId === null) {
        unassignedIibbCount += 1;
        withholdingByJurisdiction.set(null, round2((withholdingByJurisdiction.get(null) || 0) + amount));
      } else {
        withholdingByJurisdiction.set(
          jurisdictionId,
          round2((withholdingByJurisdiction.get(jurisdictionId) || 0) + amount),
        );
      }
    }
    return { ...row, tax_type: type, jurisdiction_id: jurisdictionId };
  });

  const defaultId = settings && settings.default_jurisdiction_id
    ? Number(settings.default_jurisdiction_id)
    : null;
  const defaultJurisdiction = defaultId
    ? jurisdictions.find((row) => Number(row.id) === defaultId && row.status === 'active') || null
    : null;

  const iibbRows = buildIibbRows({
    taxBase: netSales,
    defaultJurisdiction,
    jurisdictions,
    coefficients: annualCoefficients,
    perceptions: perceptionByJurisdiction,
    withholdings: withholdingByJurisdiction,
    levies: levyByJurisdiction,
  });
  const activeJurisdictions = jurisdictions.filter((row) => row.status === 'active');
  const effectiveCoefficient = (jurisdiction) => (
    annualCoefficients.has(Number(jurisdiction.id))
      ? Number(annualCoefficients.get(Number(jurisdiction.id))) || 0
      : Math.max(0, Number(jurisdiction.sales_share) || 0)
  );
  const coefficientTotal = round2(
    activeJurisdictions.reduce((sum, row) => sum + effectiveCoefficient(row), 0),
  );
  const annualCoefficientCount = activeJurisdictions
    .filter((row) => annualCoefficients.has(Number(row.id)))
    .length;
  const missingCoefficientCount = activeJurisdictions.length - annualCoefficientCount;
  const coefficientSource = activeJurisdictions.length === 0
    ? 'none'
    : missingCoefficientCount === 0
      ? 'annual'
      : annualCoefficientCount > 0 ? 'mixed' : 'default';
  const iibbTaxBase = netSales;
  const iibbAllocatedBase = round2(iibbRows.reduce((sum, row) => sum + row.tax_base, 0));
  const iibbCalculated = round2(iibbRows.reduce((sum, row) => sum + row.calculated, 0));
  const iibbPerceptions = round2(iibbRows.reduce((sum, row) => sum + row.perceptions, 0));
  const iibbWithholdings = round2(iibbRows.reduce((sum, row) => sum + row.withholdings, 0));
  const iibbLevies = round2(iibbRows.reduce((sum, row) => sum + row.levies, 0));
  const iibbNet = round2(iibbRows.reduce((sum, row) => sum + row.net, 0));

  const municipalRate = defaultJurisdiction ? Number(defaultJurisdiction.municipal_rate) || 0 : 0;
  const municipalTax = round2(grossSales * municipalRate / 100);
  const totalPosition = round2(vatNet + iibbNet + municipalTax - otherLevyTotal);

  const alerts = [];
  if (!defaultJurisdiction) {
    alerts.push({ code: 'no_default_jurisdiction', tone: 'warning' });
  } else {
    if (Number(defaultJurisdiction.municipal_rate) <= 0) {
      alerts.push({ code: 'zero_municipal_rate', tone: 'info', jurisdiction: defaultJurisdiction.name });
    }
  }
  const zeroRateJurisdictions = activeJurisdictions.filter(
    (row) => effectiveCoefficient(row) > 0 && Number(row.iibb_rate) <= 0,
  );
  if (zeroRateJurisdictions.length) {
    alerts.push({
      code: 'zero_iibb_rate',
      tone: 'warning',
      jurisdiction: zeroRateJurisdictions.map((row) => row.name).join(', '),
    });
  }
  if (activeJurisdictions.length && Math.abs(coefficientTotal - 100) > 0.01) {
    alerts.push({ code: 'coefficient_total', tone: 'warning', total: coefficientTotal, year: fiscalYear });
  }
  if (activeJurisdictions.length && missingCoefficientCount > 0) {
    alerts.push({
      code: 'missing_coefficients',
      tone: 'warning',
      count: missingCoefficientCount,
      year: fiscalYear,
      using_defaults: annualCoefficientCount === 0,
    });
  }
  if (String(range.from).slice(0, 4) !== String(range.to).slice(0, 4)) {
    alerts.push({ code: 'multi_year_range', tone: 'warning', year: fiscalYear });
  }
  if (!sales.length && !posSales.length) alerts.push({ code: 'no_sales', tone: 'info' });
  if (!includePosSales && posSales.length) {
    alerts.push({ code: 'pos_sales_excluded', tone: 'info', count: posSales.length });
  }
  if (!purchases.length) alerts.push({ code: 'no_purchases', tone: 'info' });
  if (unclassifiedCount > 0) alerts.push({ code: 'unclassified_withholdings', tone: 'warning', count: unclassifiedCount });
  if (unassignedIibbCount > 0) alerts.push({ code: 'unassigned_iibb', tone: 'warning', count: unassignedIibbCount });
  if (inferredIibbLevyCount > 0) {
    alerts.push({ code: 'inferred_iibb_levies', tone: 'warning', count: inferredIibbLevyCount });
  }
  if (unassignedIibbLevyCount > 0) {
    alerts.push({ code: 'unassigned_iibb_levies', tone: 'warning', count: unassignedIibbLevyCount });
  }
  if (Number(draftPurchases.count) > 0) {
    alerts.push({
      code: 'draft_purchases',
      tone: 'info',
      count: Number(draftPurchases.count),
      levies: Number(draftPurchases.levies) || 0,
    });
  }
  if (Number(nonFiscalPurchases.count) > 0) {
    alerts.push({
      code: 'non_fiscal_purchases',
      tone: 'info',
      count: Number(nonFiscalPurchases.count),
    });
  }

  return {
    range,
    settings: settings || null,
    jurisdictions,
    defaultJurisdiction,
    sales: {
      invoices: sales,
      pos: {
        rows: posSales,
        gross: posGross,
        net: posNet,
        vat: posVat,
        count: posSales.length,
        included: includePosSales,
      },
      invoiceGross,
      invoiceNet,
      invoiceVat,
      gross: grossSales,
      net: netSales,
      vat: outputVat,
      count: sales.length,
    },
    purchases: {
      invoices: purchases,
      gross: grossPurchases,
      net: netPurchases,
      vat: inputVat,
      levies: purchaseLevyTotal,
      count: purchases.length,
      draft: {
        count: Number(draftPurchases.count) || 0,
        total: Number(draftPurchases.total) || 0,
        levies: Number(draftPurchases.levies) || 0,
      },
      nonFiscal: {
        count: Number(nonFiscalPurchases.count) || 0,
        total: Number(nonFiscalPurchases.total) || 0,
      },
    },
    levies: {
      rows: levyRows,
      total: purchaseLevyTotal,
      iibb: iibbLevyTotal,
      vat: purchaseVatLevyTotal,
      other: otherLevyTotal,
      count: levyRows.length,
      inferred_iibb_count: inferredIibbLevyCount,
      unassigned_iibb_count: unassignedIibbLevyCount,
    },
    vat: {
      output: outputVat,
      input: inputVat,
      purchaseLevies: purchaseVatLevyTotal,
      withholdings: vatWithholdings,
      net: vatNet,
      netBeforeWithholdings: vatNetBeforeWithholdings,
      payable: Math.max(0, vatNet),
      credit: Math.max(0, round2(-vatNet)),
      byRate: vatByRate,
    },
    perceptions: {
      rows: perceptionRows,
      byJurisdiction: [...perceptionByJurisdiction.entries()].map(([jurisdictionId, amount]) => {
        const jurisdiction = jurisdictions.find((row) => Number(row.id) === Number(jurisdictionId));
        return {
          jurisdiction_id: Number(jurisdictionId),
          code: jurisdiction ? jurisdiction.code : '',
          name: jurisdiction ? jurisdiction.name : '',
          amount,
        };
      }),
      total: round2(perceptionRows.reduce((sum, row) => sum + row.signed_amount, 0)),
      count: perceptionRows.length,
    },
    withholdings: {
      rows: withholdingRows,
      byType: withholdingByType,
      byJurisdiction: [...withholdingByJurisdiction.entries()].map(([jurisdictionId, amount]) => {
        const jurisdiction = jurisdictionId === null
          ? null
          : jurisdictions.find((row) => Number(row.id) === Number(jurisdictionId));
        return {
          jurisdiction_id: jurisdictionId,
          code: jurisdiction ? jurisdiction.code : '',
          name: jurisdiction ? jurisdiction.name : '',
          amount,
        };
      }),
      total: round2(withholdingRows.reduce((sum, row) => sum + Number(row.amount || 0), 0)),
      count: withholdingRows.length,
      unclassified_count: unclassifiedCount,
      unassigned_iibb_count: unassignedIibbCount,
    },
    iibb: {
      rate: defaultJurisdiction ? Number(defaultJurisdiction.iibb_rate) || 0 : 0,
      tax_base: iibbTaxBase,
      allocated_base: iibbAllocatedBase,
      coefficient_year: fiscalYear,
      coefficient_total: coefficientTotal,
      coefficient_source: coefficientSource,
      annual_coefficient_count: annualCoefficientCount,
      active_jurisdiction_count: activeJurisdictions.length,
      calculated: iibbCalculated,
      perceptions: iibbPerceptions,
      withholdings: iibbWithholdings,
      levies: iibbLevies,
      net: iibbNet,
      payable: Math.max(0, iibbNet),
      credit: Math.max(0, round2(-iibbNet)),
      rows: iibbRows,
    },
    municipal: {
      rate: municipalRate,
      base: grossSales,
      amount: municipalTax,
    },
    otherWithholdings: {
      income: withholdingByType.income,
      vat: withholdingByType.vat,
      municipal: withholdingByType.municipal,
      social_security: withholdingByType.social_security,
      other: withholdingByType.other,
      unclassified: withholdingByType.none,
      rows: withholdingRows.filter((row) => row.tax_type !== 'iibb'),
    },
    totalPosition,
    alerts,
  };
}

module.exports = {
  SALES_STATUSES,
  PURCHASE_STATUSES,
  WITHHOLDING_TYPES,
  WITHHOLDING_TYPE_OPTIONS,
  round2,
  validDate,
  monthRange,
  normalizeRange,
  isCreditNote,
  isPosCreditNote,
  documentSign,
  normalizeTaxText,
  looksLikeIibb,
  resolveJurisdiction,
  classifyPurchaseLevy,
  includedStatus,
  isNonFiscalDocumentType,
  invoiceTax,
  buildVatByRate,
  buildIibbRows,
  loadTaxSettings,
  loadJurisdictions,
  normalizeFiscalYear,
  loadJurisdictionCoefficients,
  loadSalesInvoices,
  loadPosSales,
  loadPurchaseInvoices,
  loadPerceptions,
  loadWithholdings,
  buildTaxReport,
};
