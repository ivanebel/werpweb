'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { query, one, withTransaction } = require('../db');
const { todayISO, formatMoney } = require('../lib/helpers');
const { requireRole } = require('../middleware/web');
const taxes = require('../lib/taxes');
const taxBooks = require('../lib/taxBooks');
const { renderTaxBookExcel } = require('../lib/taxBookExcel');

const router = express.Router();
const adminOnly = requireRole('admin');
const manageTaxes = requireRole('admin', 'manager');
const basePath = '/finance/taxes';

const withholdingTypeOptions = taxes.WITHHOLDING_TYPE_OPTIONS;

function currencyFor(res) {
  return (res.locals.settings && res.locals.settings.currency) || 'USD';
}

function moneyFor(req, res) {
  const currency = currencyFor(res);
  return (value) => formatMoney(value, currency, req.locale);
}

const LEVY_TYPES = ['levy', 'withholding'];
const LEVY_STATUSES = ['active', 'inactive'];
const LEVY_TAX_TYPES = [
  { value: 'iibb', label: 'IIBB (Ingresos Brutos)' },
  { value: 'vat', label: 'VAT / IVA' },
  { value: 'income', label: 'Income tax (Ganancias)' },
  { value: 'municipal', label: 'Municipal tax' },
  { value: 'social_security', label: 'Social security contributions' },
  { value: 'other', label: 'Other' },
];
const LEVY_TAX_TYPE_VALUES = LEVY_TAX_TYPES.map((item) => item.value);

function levyDefaults() {
  return {
    code: '',
    name: '',
    levy_type: 'levy',
    tax_type: 'other',
    jurisdiction_id: '',
    default_percentage: 0,
    notes: '',
    expiry_date: '',
    status: 'active',
  };
}

function normalizeLevy(body) {
  const jurisdictionId = Number.parseInt(body.jurisdiction_id, 10);
  return {
    code: String(body.code || '').trim().toUpperCase().slice(0, 20),
    name: String(body.name || '').trim().slice(0, 150),
    levy_type: LEVY_TYPES.includes(body.levy_type) ? body.levy_type : 'levy',
    tax_type: LEVY_TAX_TYPE_VALUES.includes(body.tax_type) ? body.tax_type : 'other',
    jurisdiction_id: jurisdictionId > 0 ? jurisdictionId : null,
    default_percentage: Number(body.default_percentage) || 0,
    notes: String(body.notes || '').trim().slice(0, 500) || null,
    expiry_date: String(body.expiry_date || '').slice(0, 10) || null,
    status: LEVY_STATUSES.includes(body.status) ? body.status : 'active',
  };
}

function validateLevy(values, req) {
  const errors = {};
  if (!values.code) errors.code = req.t('Code is required.');
  else if (!/^[A-Z0-9._-]{1,20}$/.test(values.code)) {
    errors.code = req.t('Use up to 20 letters, numbers, dots, hyphens or underscores.');
  }
  if (!values.name) errors.name = req.t('Name is required.');
  if (!Number.isFinite(Number(values.default_percentage)) || values.default_percentage < 0 || values.default_percentage > 100) {
    errors.default_percentage = req.t('Enter a percentage between 0 and 100.');
  }
  if (values.expiry_date && (!/^\d{4}-\d{2}-\d{2}$/.test(values.expiry_date) || Number.isNaN(new Date(`${values.expiry_date}T00:00:00Z`).getTime()))) {
    errors.expiry_date = req.t('Enter a valid expiry date.');
  }
  if (values.tax_type === 'iibb' && !values.jurisdiction_id) {
    errors.jurisdiction_id = req.t('Select the jurisdiction for an IIBB levy.');
  }
  return errors;
}

async function validateLevyWithDatabase(values, req) {
  const errors = validateLevy(values, req);
  if (values.jurisdiction_id) {
    const jurisdiction = await one('SELECT id FROM tax_jurisdictions WHERE id = ? LIMIT 1', [values.jurisdiction_id]);
    if (!jurisdiction) errors.jurisdiction_id = req.t('Select a valid jurisdiction.');
  }
  return errors;
}

function rangeFromQuery(req) {
  return taxes.normalizeRange(req.query.from, req.query.to);
}

function rangeFromBody(req) {
  return taxes.normalizeRange(req.body.from, req.body.to);
}

function rangeQuery(range) {
  return `from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`;
}

function periodLinks() {
  const today = todayISO();
  return {
    thisMonth: taxes.monthRange(today, 0),
    previousMonth: taxes.monthRange(today, -1),
  };
}

function dashboardAlerts(report, req, range, canManageTaxes) {
  const t = req.t;
  const settingsHref = `${basePath}/settings`;
  const rangeQs = rangeQuery(range);
  const alerts = [];
  for (const alert of report.alerts) {
    if (alert.code === 'no_default_jurisdiction') {
      alerts.push({
        tone: 'warning',
        title: t('No default tax jurisdiction'),
        message: canManageTaxes
          ? t('Choose a default jurisdiction and set its IIBB and municipal rates to calculate these taxes.')
          : t('Ask an administrator to configure the default jurisdiction and its rates.'),
        href: canManageTaxes ? settingsHref : null,
        action: canManageTaxes ? t('Tax settings') : null,
      });
    } else if (alert.code === 'zero_iibb_rate') {
      alerts.push({
        tone: 'warning',
        title: t('IIBB rate is not configured'),
        message: canManageTaxes
          ? t('Set the IIBB rate for {jurisdiction} so the Ingresos Brutos estimate is calculated.', { jurisdiction: alert.jurisdiction })
          : t('The IIBB rate for {jurisdiction} is zero. Ask an administrator to configure it.', { jurisdiction: alert.jurisdiction }),
        href: canManageTaxes ? settingsHref : null,
        action: canManageTaxes ? t('Tax settings') : null,
      });
    } else if (alert.code === 'zero_municipal_rate') {
      alerts.push({
        tone: 'info',
        title: t('Municipal rate is not configured'),
        message: canManageTaxes
          ? t('Set the municipal rate for {jurisdiction} to include the municipal tax estimate.', { jurisdiction: alert.jurisdiction })
          : t('The municipal rate for {jurisdiction} is zero. Ask an administrator to configure it.', { jurisdiction: alert.jurisdiction }),
        href: canManageTaxes ? settingsHref : null,
        action: canManageTaxes ? t('Tax settings') : null,
      });
    } else if (alert.code === 'coefficient_total') {
      alerts.push({
        tone: 'warning',
        title: t('Convenio Multilateral coefficients do not total 100%'),
        message: canManageTaxes
          ? t('The active jurisdictions for {year} total {total}%. Adjust the coefficients so the whole IIBB tax base is allocated.', { year: alert.year, total: alert.total })
          : t('The active jurisdictions for {year} total {total}%. Ask an administrator to adjust the coefficients.', { year: alert.year, total: alert.total }),
        href: canManageTaxes ? `${settingsHref}?coefficient_year=${alert.year}` : null,
        action: canManageTaxes ? t('Tax settings') : null,
      });
    } else if (alert.code === 'missing_coefficients') {
      alerts.push({
        tone: 'warning',
        title: t('Convenio Multilateral coefficients are incomplete'),
        message: canManageTaxes
          ? t('{count} active jurisdictions have no coefficient for {year}. The default coefficient is being used for them.', { count: alert.count, year: alert.year })
          : t('{count} active jurisdictions have no coefficient for {year}. Ask an administrator to configure them.', { count: alert.count, year: alert.year }),
        href: canManageTaxes ? `${settingsHref}?coefficient_year=${alert.year}` : null,
        action: canManageTaxes ? t('Tax settings') : null,
      });
    } else if (alert.code === 'multi_year_range') {
      alerts.push({
        tone: 'warning',
        title: t('The selected range spans more than one year'),
        message: t('Convenio Multilateral coefficients for {year} are applied to the whole range. Run a separate report per year to use each year coefficients.', { year: alert.year }),
      });
    } else if (alert.code === 'no_sales') {
      alerts.push({
        tone: 'info',
        title: t('No sales invoices in this period'),
        message: t('VAT output and gross sales are zero. Issue or select a period with sales invoices.'),
      });
    } else if (alert.code === 'no_purchases') {
      alerts.push({
        tone: 'info',
        title: t('No purchase invoices in this period'),
        message: t('VAT input and purchase perceptions may be incomplete for this period.'),
      });
    } else if (alert.code === 'unclassified_withholdings') {
      alerts.push({
        tone: 'warning',
        title: t('Unclassified withholdings'),
        message: t('{count} customer payment withholdings are unclassified and are not reducing IIBB.', { count: alert.count }),
        href: `${basePath}/withholdings?${rangeQs}`,
        action: t('Classify withholdings'),
      });
    } else if (alert.code === 'unassigned_iibb') {
      alerts.push({
        tone: 'warning',
        title: t('IIBB withholdings without a jurisdiction'),
        message: t('{count} IIBB withholdings have no jurisdiction. Assign one so they reduce the correct jurisdiction.', { count: alert.count }),
        href: `${basePath}/withholdings?${rangeQs}`,
        action: t('Classify withholdings'),
      });
    } else if (alert.code === 'inferred_iibb_levies') {
      alerts.push({
        tone: 'warning',
        title: t('IIBB levies classified as other'),
        message: canManageTaxes
          ? t('{count} purchase levies are marked as Other but their name identifies them as IIBB. They are included in IIBB; set their tax affected to IIBB and choose the jurisdiction.', { count: alert.count })
          : t('{count} purchase levies look like IIBB but are classified as Other. Ask an administrator to review them.', { count: alert.count }),
        href: canManageTaxes ? `${basePath}/levies` : null,
        action: canManageTaxes ? t('Review levies') : null,
      });
    } else if (alert.code === 'unassigned_iibb_levies') {
      alerts.push({
        tone: 'warning',
        title: t('IIBB levies without a jurisdiction'),
        message: canManageTaxes
          ? t('{count} IIBB purchase levies have no jurisdiction. They are credited to the unassigned row; assign a jurisdiction to recognise the credit correctly.', { count: alert.count })
          : t('{count} IIBB purchase levies have no jurisdiction. Ask an administrator to assign one.', { count: alert.count }),
        href: canManageTaxes ? `${basePath}/levies` : null,
        action: canManageTaxes ? t('Review levies') : null,
      });
    } else if (alert.code === 'draft_purchases') {
      alerts.push({
        tone: 'info',
        title: t('Draft purchase invoices'),
        message: t('{count} purchase invoices in this period are still drafts. Their VAT, perceptions and levies are not included in the report.', { count: alert.count }),
        href: '/purchases?status=draft',
        action: t('Review purchase invoices'),
      });
    } else if (alert.code === 'non_fiscal_purchases') {
      alerts.push({
        tone: 'info',
        title: t('Non-fiscal purchase documents excluded'),
        message: t('{count} purchase documents of type “Non-fiscal document” are excluded from VAT, IIBB and perceptions until they are converted into fiscal documents.', { count: alert.count }),
        href: '/purchases',
        action: t('Review purchase invoices'),
      });
    } else if (alert.code === 'pos_sales_excluded') {
      alerts.push({
        tone: 'info',
        title: t('POS sales are excluded'),
        message: canManageTaxes
          ? t('{count} POS sales are not included in this estimate. Enable them in Tax settings.', { count: alert.count })
          : t('{count} POS sales are not included in this estimate. Ask an administrator to enable them in Tax settings.', { count: alert.count }),
        href: canManageTaxes ? `${basePath}/settings` : null,
        action: canManageTaxes ? t('Tax settings') : null,
      });
    }
  }
  return alerts;
}

function invoiceStatusError(t) {
  return t('Select a received, paid or overdue purchase invoice.');
}

async function loadPurchaseInvoice(invoiceId) {
  if (!invoiceId) return null;
  return one(
    `SELECT i.*, fdt.name AS document_type_name
       FROM purchase_invoices i
       LEFT JOIN fiscal_document_types fdt ON fdt.code = i.document_type_code
      WHERE i.id = ? LIMIT 1`,
    [invoiceId],
  );
}

async function loadJurisdiction(jurisdictionId) {
  if (!jurisdictionId) return null;
  return one("SELECT * FROM tax_jurisdictions WHERE id = ? AND status = 'active' LIMIT 1", [jurisdictionId]);
}

function parseJurisdiction(body, req) {
  const values = {
    code: String(body.code || '').trim().toUpperCase(),
    name: String(body.name || '').trim(),
    sales_share: String(body.sales_share === undefined ? '' : body.sales_share).trim(),
    iibb_rate: String(body.iibb_rate === undefined ? '' : body.iibb_rate).trim(),
    municipal_rate: String(body.municipal_rate === undefined ? '' : body.municipal_rate).trim(),
    status: body.status === 'inactive' ? 'inactive' : 'active',
  };
  const errors = {};
  if (!/^[A-Z0-9_-]{2,20}$/.test(values.code)) {
    errors.code = req.t('Use 2-20 letters, numbers, hyphens or underscores.');
  }
  if (!values.name) errors.name = req.t('Name is required.');
  else if (values.name.length > 120) errors.name = req.t('Name must be 120 characters or fewer.');
  const salesShare = Number(values.sales_share);
  if (values.sales_share === '' || !Number.isFinite(salesShare) || salesShare < 0 || salesShare > 100) {
    errors.sales_share = req.t('The default coefficient must be between 0 and 100.');
  }
  const iibbRate = Number(values.iibb_rate);
  if (values.iibb_rate === '' || !Number.isFinite(iibbRate) || iibbRate < 0 || iibbRate > 100) {
    errors.iibb_rate = req.t('The rate must be between 0 and 100.');
  }
  const municipalRate = Number(values.municipal_rate);
  if (values.municipal_rate === '' || !Number.isFinite(municipalRate) || municipalRate < 0 || municipalRate > 100) {
    errors.municipal_rate = req.t('The rate must be between 0 and 100.');
  }
  return { values, errors };
}

async function jurisdictionReferenceCounts(id) {
  const rows = await query(
    `SELECT
       (SELECT COUNT(*) FROM purchase_invoice_perceptions WHERE jurisdiction_id = ?) AS perceptions,
       (SELECT COUNT(*) FROM payment_adjustments WHERE jurisdiction_id = ?) AS withholdings`,
    [id, id],
  );
  return rows[0] || { perceptions: 0, withholdings: 0 };
}

async function loadSettingsData({ defaultId = null, coefficientYear = null } = {}) {
  const year = taxes.normalizeFiscalYear(coefficientYear);
  const [settings, rows, coefficientRows] = await Promise.all([
    taxes.loadTaxSettings(),
    query(
      `SELECT j.*,
              (SELECT COUNT(*) FROM purchase_invoice_perceptions p WHERE p.jurisdiction_id = j.id) AS perception_count,
              (SELECT COUNT(*) FROM payment_adjustments pa WHERE pa.jurisdiction_id = j.id) AS withholding_count
         FROM tax_jurisdictions j
        ORDER BY j.name`,
    ),
    query(
      `SELECT jurisdiction_id, coefficient
         FROM tax_jurisdiction_coefficients
        WHERE fiscal_year = ?`,
      [year],
    ),
  ]);
  const coefficientById = new Map(
    coefficientRows.map((row) => [Number(row.jurisdiction_id), Number(row.coefficient) || 0]),
  );
  const selectedDefault = defaultId || (settings ? Number(settings.default_jurisdiction_id) : null);
  const jurisdictions = rows.map((row) => ({
    ...row,
    is_default: selectedDefault !== null && Number(row.id) === Number(selectedDefault),
    annual_coefficient: coefficientById.has(Number(row.id))
      ? coefficientById.get(Number(row.id))
      : null,
  }));
  const activeJurisdictions = jurisdictions.filter((row) => row.status === 'active');
  const effectiveCoefficient = (row) => (
    row.annual_coefficient !== null
      ? row.annual_coefficient
      : Math.max(0, Number(row.sales_share) || 0)
  );
  const activeCoefficientTotal = taxes.round2(
    activeJurisdictions.reduce((sum, row) => sum + effectiveCoefficient(row), 0),
  );
  const annualCoefficientCount = activeJurisdictions
    .filter((row) => row.annual_coefficient !== null)
    .length;
  return {
    taxSettings: settings,
    defaultId: settings ? Number(settings.default_jurisdiction_id) : null,
    coefficientYear: year,
    jurisdictions,
    activeCoefficientTotal,
    annualCoefficientCount,
    activeJurisdictionCount: activeJurisdictions.length,
  };
}

async function renderSettings(req, res, options = {}) {
  const {
    status = 200,
    values = null,
    errors = {},
    errorForm = null,
    editId = null,
    coefficientYear = null,
    coefficientValues = null,
    coefficientErrors = {},
    coefficientFormError = null,
  } = options;
  const data = await loadSettingsData({ coefficientYear });
  const editRow = editId
    ? data.jurisdictions.find((row) => Number(row.id) === Number(editId)) || null
    : null;
  const currency = currencyFor(res);
  return res.status(status).render('finance/taxes/settings', {
    title: req.t('Tax settings'),
    active: 'finance-taxes',
    breadcrumbs: [
      { label: req.t('Taxes'), href: basePath },
      { label: req.t('Tax settings') },
    ],
    ...data,
    editJurisdiction: editRow,
    errorForm,
    values: values || (editRow ? { ...editRow } : {
      code: '',
      name: '',
      sales_share: '0.00',
      iibb_rate: '0.00',
      municipal_rate: '0.00',
      status: 'active',
    }),
    errors,
    coefficientValues,
    coefficientErrors,
    coefficientFormError,
    money: (value) => formatMoney(value, currency, req.locale),
  });
}

// ------------------------------------------------------------------ dashboard
router.get('/', async (req, res, next) => {
  try {
    const range = rangeFromQuery(req);
    const report = await taxes.buildTaxReport(range.from, range.to);
    const canManageTaxes = req.session.user.role === 'admin';
    const links = periodLinks();
    res.render('finance/taxes/index', {
      title: req.t('Taxes'),
      active: 'finance-taxes',
      breadcrumbs: [{ label: req.t('Taxes') }],
      report,
      range,
      thisMonth: links.thisMonth,
      previousMonth: links.previousMonth,
      money: moneyFor(req, res),
      currency: currencyFor(res),
      canManageTaxes,
      alerts: dashboardAlerts(report, req, range, canManageTaxes),
    });
  } catch (error) {
    next(error);
  }
});

// ----------------------------------------------------------------- perceptions
async function renderPerceptions(req, res, options = {}) {
  const {
    status = 200,
    range = null,
    values = null,
    errors = {},
  } = options;
  const selectedRange = range || rangeFromQuery(req);
  const [report, jurisdictions] = await Promise.all([
    taxes.buildTaxReport(selectedRange.from, selectedRange.to),
    taxes.loadJurisdictions({ activeOnly: true }),
  ]);
  const purchaseInvoices = report.purchases.invoices;
  const currency = currencyFor(res);
  return res.status(status).render('finance/taxes/perceptions', {
    title: req.t('IIBB perceptions'),
    active: 'finance-taxes',
    breadcrumbs: [
      { label: req.t('Taxes'), href: basePath },
      { label: req.t('IIBB perceptions') },
    ],
    report,
    range: selectedRange,
    purchaseInvoices,
    jurisdictions,
    values: values || { invoice_id: '', jurisdiction_id: '', amount: '', reference: '', certificate_number: '', notes: '' },
    errors,
    money: (value) => formatMoney(value, currency, req.locale),
  });
}

router.get('/perceptions', async (req, res, next) => {
  try {
    return renderPerceptions(req, res);
  } catch (error) {
    next(error);
  }
});

router.post('/perceptions', async (req, res, next) => {
  try {
    const range = rangeFromBody(req);
    const values = {
      invoice_id: String(req.body.invoice_id || ''),
      jurisdiction_id: String(req.body.jurisdiction_id || ''),
      amount: String(req.body.amount || ''),
      reference: String(req.body.reference || '').trim(),
      certificate_number: String(req.body.certificate_number || '').trim(),
      notes: String(req.body.notes || '').trim(),
    };
    const errors = {};
    const invoiceId = Number(values.invoice_id);
    const jurisdictionId = Number(values.jurisdiction_id);
    const amount = Number(values.amount);
    const invoice = await loadPurchaseInvoice(invoiceId);
    const jurisdiction = await loadJurisdiction(jurisdictionId);

    if (!invoice || !taxes.includedStatus('purchase', invoice.status)) {
      errors.invoice_id = invoiceStatusError(req.t);
    } else if (taxes.isNonFiscalDocumentType(invoice.document_type_code)) {
      errors.invoice_id = req.t('Non-fiscal purchase documents cannot be included in the tax report.');
    }
    if (!jurisdiction) errors.jurisdiction_id = req.t('Select an active jurisdiction.');
    if (!Number.isFinite(amount) || amount <= 0) errors.amount = req.t('Enter an amount greater than zero.');
    if (values.reference.length > 120) errors.reference = req.t('Reference must be 120 characters or fewer.');
    if (values.certificate_number.length > 60) {
      errors.certificate_number = req.t('Certificate number must be 60 characters or fewer.');
    }
    if (values.notes.length > 255) errors.notes = req.t('Notes must be 255 characters or fewer.');

    if (Object.keys(errors).length) {
      return renderPerceptions(req, res, { status: 422, range, values, errors });
    }

    await query(
      `INSERT INTO purchase_invoice_perceptions
         (invoice_id, jurisdiction_id, amount, reference, certificate_number, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        invoiceId,
        jurisdictionId,
        taxes.round2(amount),
        values.reference || null,
        values.certificate_number || null,
        values.notes || null,
        req.session.user.id,
      ],
    );
    req.flash('success', 'IIBB perception added.');
    return res.redirect(`${basePath}/perceptions?${rangeQuery(range)}`);
  } catch (error) {
    next(error);
  }
});

router.post('/perceptions/:id(\\d+)/delete', async (req, res, next) => {
  try {
    const range = rangeFromBody(req);
    await query('DELETE FROM purchase_invoice_perceptions WHERE id = ?', [req.params.id]);
    req.flash('success', 'IIBB perception deleted.');
    return res.redirect(`${basePath}/perceptions?${rangeQuery(range)}`);
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------- withholdings
async function renderWithholdings(req, res, options = {}) {
  const { status = 200, range = null } = options;
  const selectedRange = range || rangeFromQuery(req);
  const [report, jurisdictions] = await Promise.all([
    taxes.buildTaxReport(selectedRange.from, selectedRange.to),
    taxes.loadJurisdictions({ activeOnly: true }),
  ]);
  const currency = currencyFor(res);
  return res.status(status).render('finance/taxes/withholdings', {
    title: req.t('Tax withholdings'),
    active: 'finance-taxes',
    breadcrumbs: [
      { label: req.t('Taxes'), href: basePath },
      { label: req.t('Tax withholdings') },
    ],
    report,
    range: selectedRange,
    jurisdictions,
    withholdingTypeOptions,
    money: (value) => formatMoney(value, currency, req.locale),
  });
}

router.get('/withholdings', async (req, res, next) => {
  try {
    return renderWithholdings(req, res);
  } catch (error) {
    next(error);
  }
});

router.post('/withholdings/:id(\\d+)', async (req, res, next) => {
  try {
    const range = rangeFromBody(req);
    const row = await one(
      `SELECT pa.*, p.direction
         FROM payment_adjustments pa
         JOIN payments p ON p.id = pa.payment_id
        WHERE pa.id = ? AND pa.kind = 'withholding'
        LIMIT 1`,
      [req.params.id],
    );
    if (!row || row.direction !== 'customer') {
      return next(Object.assign(new Error(req.t('Withholding not found.')), { status: 404 }));
    }

    const taxType = taxes.WITHHOLDING_TYPES.includes(req.body.tax_type) ? req.body.tax_type : 'none';
    let jurisdictionId = null;
    if (taxType === 'iibb') {
      jurisdictionId = Number(req.body.jurisdiction_id);
      const jurisdiction = await loadJurisdiction(jurisdictionId);
      if (!jurisdiction) {
        req.flash('error', 'Select an active jurisdiction for IIBB withholdings.');
        return res.redirect(`${basePath}/withholdings?${rangeQuery(range)}`);
      }
    }

    await query(
      'UPDATE payment_adjustments SET tax_type = ?, jurisdiction_id = ? WHERE id = ?',
      [taxType, jurisdictionId, row.id],
    );
    req.flash('success', 'Withholding classification updated.');
    return res.redirect(`${basePath}/withholdings?${rangeQuery(range)}`);
  } catch (error) {
    next(error);
  }
});

// ------------------------------------------------------------ levies registry
// ------------------------------------------------- customer withholding defaults
const customerWithholdingsPath = `${basePath}/customer-withholdings`;

async function customerWithholdingOptions(includeTaxLevyId = null) {
  const levyParams = [];
  let levyWhere = "l.levy_type = 'withholding' AND l.status = 'active'";
  if (includeTaxLevyId) {
    levyWhere += ' OR (l.levy_type = \'withholding\' AND l.id = ?)';
    levyParams.push(includeTaxLevyId);
  }
  const [customers, concepts] = await Promise.all([
    query(
      `SELECT id, customer_no, company_name, status
         FROM customers
        ORDER BY company_name`,
    ),
    query(
      `SELECT l.id, l.code, l.name, l.tax_type, l.jurisdiction_id, l.default_percentage,
              l.status, j.name AS jurisdiction_name, j.code AS jurisdiction_code
         FROM tax_levies l
         LEFT JOIN tax_jurisdictions j ON j.id = l.jurisdiction_id
        WHERE ${levyWhere}
        ORDER BY l.tax_type, l.code, l.name`,
      levyParams,
    ),
  ]);
  return { customers, concepts };
}

async function renderCustomerWithholdingForm(req, res, { row, errors = {}, status = 200 } = {}) {
  const { customers, concepts } = await customerWithholdingOptions(row.tax_levy_id || null);
  return res.status(status).render('finance/taxes/customer-withholdings/form', {
    title: row.id ? req.t('Edit customer withholding') : req.t('New customer withholding'),
    active: 'finance-taxes',
    breadcrumbs: [
      { label: req.t('Taxes'), href: basePath },
      { label: req.t('Customer withholding defaults'), href: customerWithholdingsPath },
      { label: row.id ? req.t('Edit') : req.t('New') },
    ],
    row,
    errors,
    customers,
    concepts,
    withholdingTypeOptions,
  });
}

async function validateCustomerWithholding(body, existingId, req) {
  const rawPercentage = String(body.percentage ?? '').trim();
  const percentage = Number(rawPercentage);
  const values = {
    customer_id: Number.parseInt(body.customer_id, 10) || 0,
    tax_levy_id: Number.parseInt(body.tax_levy_id, 10) || 0,
    percentage: Number.isFinite(percentage)
      ? Math.round((percentage + Number.EPSILON) * 10000) / 10000
      : 0,
    status: body.status === 'inactive' ? 'inactive' : 'active',
  };
  const errors = {};

  const customer = values.customer_id
    ? await one('SELECT id FROM customers WHERE id = ? LIMIT 1', [values.customer_id])
    : null;
  if (!customer) errors.customer_id = req.t('Select a customer.');

  const concept = values.tax_levy_id
    ? await one(
      "SELECT id FROM tax_levies WHERE id = ? AND levy_type = 'withholding' LIMIT 1",
      [values.tax_levy_id],
    )
    : null;
  if (!concept) errors.tax_levy_id = req.t('Select a withholding concept.');

  if (!rawPercentage || !Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    errors.percentage = req.t('Percentage must be between 0 and 100.');
  }

  if (!errors.customer_id && !errors.tax_levy_id) {
    const duplicate = await one(
      `SELECT id FROM customer_tax_withholdings
        WHERE customer_id = ? AND tax_levy_id = ?${existingId ? ' AND id <> ?' : ''}
        LIMIT 1`,
      existingId
        ? [values.customer_id, values.tax_levy_id, existingId]
        : [values.customer_id, values.tax_levy_id],
    );
    if (duplicate) errors.tax_levy_id = req.t('This customer already has this withholding assigned.');
  }

  return { values, errors };
}

router.get('/customer-withholdings', async (req, res, next) => {
  try {
    const customerId = Number.parseInt(req.query.customer_id, 10) || 0;
    const rows = await query(
      `SELECT ctw.*, c.customer_no, c.company_name,
              l.code AS levy_code, l.name AS levy_name, l.tax_type, l.default_percentage,
              l.status AS levy_status, j.name AS jurisdiction_name, j.code AS jurisdiction_code
         FROM customer_tax_withholdings ctw
         JOIN customers c ON c.id = ctw.customer_id
         JOIN tax_levies l ON l.id = ctw.tax_levy_id
         LEFT JOIN tax_jurisdictions j ON j.id = l.jurisdiction_id
        ${customerId ? 'WHERE ctw.customer_id = ?' : ''}
        ORDER BY c.company_name, l.name`,
      customerId ? [customerId] : [],
    );
    const customers = await query(
      'SELECT id, customer_no, company_name FROM customers ORDER BY company_name',
    );
    return res.render('finance/taxes/customer-withholdings/index', {
      title: req.t('Customer withholding defaults'),
      active: 'finance-taxes',
      breadcrumbs: [
        { label: req.t('Taxes'), href: basePath },
        { label: req.t('Customer withholding defaults') },
      ],
      rows,
      customers,
      selectedCustomerId: customerId,
      withholdingTypeOptions,
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/customer-withholdings/new', (req, res, next) => {
  renderCustomerWithholdingForm(req, res, {
    row: {
      id: null,
      customer_id: req.query.customer_id || '',
      tax_levy_id: '',
      percentage: '',
      status: 'active',
    },
  }).catch(next);
});

router.post('/customer-withholdings', async (req, res, next) => {
  try {
    const { values, errors } = await validateCustomerWithholding(req.body, 0, req);
    if (Object.keys(errors).length) {
      return renderCustomerWithholdingForm(req, res, {
        row: { ...values, id: null },
        errors,
        status: 422,
      });
    }
    await query(
      `INSERT INTO customer_tax_withholdings (customer_id, tax_levy_id, percentage, status)
       VALUES (?, ?, ?, ?)`,
      [values.customer_id, values.tax_levy_id, values.percentage, values.status],
    );
    req.flash('success', 'Customer withholding default created.');
    return res.redirect(customerWithholdingsPath);
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'This customer already has this withholding assigned.');
      return res.redirect(`${customerWithholdingsPath}/new`);
    }
    return next(error);
  }
});

router.get('/customer-withholdings/:id(\\d+)/edit', async (req, res, next) => {
  try {
    const row = await one('SELECT * FROM customer_tax_withholdings WHERE id = ? LIMIT 1', [req.params.id]);
    if (!row) {
      return next(Object.assign(new Error(req.t('Customer withholding default not found.')), { status: 404 }));
    }
    return renderCustomerWithholdingForm(req, res, { row });
  } catch (error) {
    return next(error);
  }
});

router.post('/customer-withholdings/:id(\\d+)', async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM customer_tax_withholdings WHERE id = ? LIMIT 1', [req.params.id]);
    if (!existing) {
      return next(Object.assign(new Error(req.t('Customer withholding default not found.')), { status: 404 }));
    }
    const { values, errors } = await validateCustomerWithholding(req.body, existing.id, req);
    if (Object.keys(errors).length) {
      return renderCustomerWithholdingForm(req, res, {
        row: { ...existing, ...values },
        errors,
        status: 422,
      });
    }
    await query(
      `UPDATE customer_tax_withholdings
          SET customer_id = ?, tax_levy_id = ?, percentage = ?, status = ?
        WHERE id = ?`,
      [values.customer_id, values.tax_levy_id, values.percentage, values.status, existing.id],
    );
    req.flash('success', 'Customer withholding default updated.');
    return res.redirect(customerWithholdingsPath);
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'This customer already has this withholding assigned.');
      return res.redirect(`${customerWithholdingsPath}/${req.params.id}/edit`);
    }
    return next(error);
  }
});

router.post('/customer-withholdings/:id(\\d+)/delete', async (req, res, next) => {
  try {
    const existing = await one('SELECT id FROM customer_tax_withholdings WHERE id = ? LIMIT 1', [req.params.id]);
    if (!existing) {
      return next(Object.assign(new Error(req.t('Customer withholding default not found.')), { status: 404 }));
    }
    await query('DELETE FROM customer_tax_withholdings WHERE id = ?', [existing.id]);
    req.flash('success', 'Customer withholding default deleted.');
    return res.redirect(customerWithholdingsPath);
  } catch (error) {
    return next(error);
  }
});

// ------------------------------------------------- supplier perception defaults
const supplierPerceptionsPath = `${basePath}/supplier-perceptions`;

async function supplierLevyOptions(includeTaxLevyId = null) {
  const levyParams = [];
  let levyWhere = "l.levy_type = 'levy' AND l.status = 'active' AND (l.expiry_date IS NULL OR l.expiry_date >= CURDATE())";
  if (includeTaxLevyId) {
    levyWhere += ' OR (l.levy_type = \'levy\' AND l.id = ?)';
    levyParams.push(includeTaxLevyId);
  }
  const [suppliers, concepts] = await Promise.all([
    query(
      `SELECT id, supplier_no, company_name, status
         FROM suppliers
        ORDER BY company_name`,
    ),
    query(
      `SELECT l.id, l.code, l.name, l.tax_type, l.jurisdiction_id, l.default_percentage,
              l.status, l.expiry_date,
              j.name AS jurisdiction_name, j.code AS jurisdiction_code
         FROM tax_levies l
         LEFT JOIN tax_jurisdictions j ON j.id = l.jurisdiction_id
        WHERE ${levyWhere}
        ORDER BY l.code, l.name`,
      levyParams,
    ),
  ]);
  return { suppliers, concepts };
}

async function renderSupplierPerceptionForm(req, res, { row, errors = {}, status = 200 } = {}) {
  const { suppliers, concepts } = await supplierLevyOptions(row.tax_levy_id || null);
  return res.status(status).render('finance/taxes/supplier-perceptions/form', {
    title: row.id ? req.t('Edit supplier perception') : req.t('New supplier perception'),
    active: 'finance-taxes',
    breadcrumbs: [
      { label: req.t('Taxes'), href: basePath },
      { label: req.t('Supplier perception defaults'), href: supplierPerceptionsPath },
      { label: row.id ? req.t('Edit') : req.t('New') },
    ],
    row,
    errors,
    suppliers,
    concepts,
    withholdingTypeOptions,
  });
}

async function validateSupplierPerception(body, existingId, req) {
  const rawPercentage = String(body.percentage ?? '').trim();
  const percentage = Number(rawPercentage);
  const values = {
    supplier_id: Number.parseInt(body.supplier_id, 10) || 0,
    tax_levy_id: Number.parseInt(body.tax_levy_id, 10) || 0,
    percentage: Number.isFinite(percentage)
      ? Math.round((percentage + Number.EPSILON) * 10000) / 10000
      : 0,
    status: body.status === 'inactive' ? 'inactive' : 'active',
  };
  const errors = {};

  const supplier = values.supplier_id
    ? await one('SELECT id FROM suppliers WHERE id = ? LIMIT 1', [values.supplier_id])
    : null;
  if (!supplier) errors.supplier_id = req.t('Select a supplier.');

  const concept = values.tax_levy_id
    ? await one(
      "SELECT id FROM tax_levies WHERE id = ? AND levy_type = 'levy' LIMIT 1",
      [values.tax_levy_id],
    )
    : null;
  if (!concept) errors.tax_levy_id = req.t('Select a levy or perception.');

  if (!rawPercentage || !Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    errors.percentage = req.t('Percentage must be between 0 and 100.');
  }

  if (!errors.supplier_id && !errors.tax_levy_id) {
    const duplicate = await one(
      `SELECT id FROM supplier_tax_levies
        WHERE supplier_id = ? AND tax_levy_id = ?${existingId ? ' AND id <> ?' : ''}
        LIMIT 1`,
      existingId
        ? [values.supplier_id, values.tax_levy_id, existingId]
        : [values.supplier_id, values.tax_levy_id],
    );
    if (duplicate) errors.tax_levy_id = req.t('This supplier already has this perception assigned.');
  }

  return { values, errors };
}

router.get('/supplier-perceptions', async (req, res, next) => {
  try {
    const supplierId = Number.parseInt(req.query.supplier_id, 10) || 0;
    const rows = await query(
      `SELECT stl.*, s.supplier_no, s.company_name,
              l.code AS levy_code, l.name AS levy_name, l.tax_type, l.default_percentage,
              l.status AS levy_status, l.expiry_date,
              j.name AS jurisdiction_name, j.code AS jurisdiction_code
         FROM supplier_tax_levies stl
         JOIN suppliers s ON s.id = stl.supplier_id
         JOIN tax_levies l ON l.id = stl.tax_levy_id
         LEFT JOIN tax_jurisdictions j ON j.id = l.jurisdiction_id
        ${supplierId ? 'WHERE stl.supplier_id = ?' : ''}
        ORDER BY s.company_name, l.code, l.name`,
      supplierId ? [supplierId] : [],
    );
    const suppliers = await query(
      'SELECT id, supplier_no, company_name FROM suppliers ORDER BY company_name',
    );
    return res.render('finance/taxes/supplier-perceptions/index', {
      title: req.t('Supplier perception defaults'),
      active: 'finance-taxes',
      breadcrumbs: [
        { label: req.t('Taxes'), href: basePath },
        { label: req.t('Supplier perception defaults') },
      ],
      rows,
      suppliers,
      selectedSupplierId: supplierId,
      withholdingTypeOptions,
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/supplier-perceptions/new', (req, res, next) => {
  renderSupplierPerceptionForm(req, res, {
    row: {
      id: null,
      supplier_id: req.query.supplier_id || '',
      tax_levy_id: '',
      percentage: '',
      status: 'active',
    },
  }).catch(next);
});

router.post('/supplier-perceptions', async (req, res, next) => {
  try {
    const { values, errors } = await validateSupplierPerception(req.body, 0, req);
    if (Object.keys(errors).length) {
      return renderSupplierPerceptionForm(req, res, {
        row: { ...values, id: null },
        errors,
        status: 422,
      });
    }
    await query(
      `INSERT INTO supplier_tax_levies (supplier_id, tax_levy_id, percentage, status)
       VALUES (?, ?, ?, ?)`,
      [values.supplier_id, values.tax_levy_id, values.percentage, values.status],
    );
    req.flash('success', 'Supplier perception default created.');
    return res.redirect(supplierPerceptionsPath);
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'This supplier already has this perception assigned.');
      return res.redirect(`${supplierPerceptionsPath}/new`);
    }
    return next(error);
  }
});

router.get('/supplier-perceptions/:id(\\d+)/edit', async (req, res, next) => {
  try {
    const row = await one('SELECT * FROM supplier_tax_levies WHERE id = ? LIMIT 1', [req.params.id]);
    if (!row) {
      return next(Object.assign(new Error(req.t('Supplier perception default not found.')), { status: 404 }));
    }
    return renderSupplierPerceptionForm(req, res, { row });
  } catch (error) {
    return next(error);
  }
});

router.post('/supplier-perceptions/:id(\\d+)', async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM supplier_tax_levies WHERE id = ? LIMIT 1', [req.params.id]);
    if (!existing) {
      return next(Object.assign(new Error(req.t('Supplier perception default not found.')), { status: 404 }));
    }
    const { values, errors } = await validateSupplierPerception(req.body, existing.id, req);
    if (Object.keys(errors).length) {
      return renderSupplierPerceptionForm(req, res, {
        row: { ...existing, ...values },
        errors,
        status: 422,
      });
    }
    await query(
      `UPDATE supplier_tax_levies
          SET supplier_id = ?, tax_levy_id = ?, percentage = ?, status = ?
        WHERE id = ?`,
      [values.supplier_id, values.tax_levy_id, values.percentage, values.status, existing.id],
    );
    req.flash('success', 'Supplier perception default updated.');
    return res.redirect(supplierPerceptionsPath);
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'This supplier already has this perception assigned.');
      return res.redirect(`${supplierPerceptionsPath}/${req.params.id}/edit`);
    }
    return next(error);
  }
});

router.post('/supplier-perceptions/:id(\\d+)/delete', async (req, res, next) => {
  try {
    const existing = await one('SELECT id FROM supplier_tax_levies WHERE id = ? LIMIT 1', [req.params.id]);
    if (!existing) {
      return next(Object.assign(new Error(req.t('Supplier perception default not found.')), { status: 404 }));
    }
    await query('DELETE FROM supplier_tax_levies WHERE id = ?', [existing.id]);
    req.flash('success', 'Supplier perception default deleted.');
    return res.redirect(supplierPerceptionsPath);
  } catch (error) {
    return next(error);
  }
});

async function renderLevyForm(req, res, { status = 200, row = null, errors = {} } = {}) {
  const jurisdictions = await taxes.loadJurisdictions();
  return res.status(status).render('finance/taxes/levies/form', {
    title: row && row.id ? req.t('Edit levy or withholding') : req.t('New levy or withholding'),
    active: 'finance-taxes',
    breadcrumbs: [
      { label: req.t('Taxes'), href: basePath },
      { label: req.t('Levies and withholdings'), href: `${basePath}/levies` },
      { label: row && row.id ? req.t('Edit') : req.t('New') },
    ],
    row: { ...levyDefaults(), ...(row || {}) },
    errors,
    jurisdictions,
    taxTypes: LEVY_TAX_TYPES,
  });
}

router.get('/levies', manageTaxes, async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT l.*, j.code AS jurisdiction_code, j.name AS jurisdiction_name,
              (SELECT COUNT(*) FROM purchase_invoice_levies pil WHERE pil.levy_id = l.id) AS usage_count
         FROM tax_levies l
         LEFT JOIN tax_jurisdictions j ON j.id = l.jurisdiction_id
        ORDER BY l.levy_type, l.code, l.name`,
    );
    res.render('finance/taxes/levies/index', {
      title: req.t('Levies and withholdings'),
      active: 'finance-taxes',
      breadcrumbs: [
        { label: req.t('Taxes'), href: basePath },
        { label: req.t('Levies and withholdings') },
      ],
      rows,
      taxTypes: LEVY_TAX_TYPES,
    });
  } catch (error) {
    next(error);
  }
});

router.get('/levies/new', manageTaxes, async (req, res, next) => {
  try {
    return renderLevyForm(req, res);
  } catch (error) {
    next(error);
  }
});

router.post('/levies', manageTaxes, async (req, res, next) => {
  try {
    const values = normalizeLevy(req.body);
    const errors = await validateLevyWithDatabase(values, req);
    const duplicate = await one('SELECT id FROM tax_levies WHERE code = ? LIMIT 1', [values.code]);
    if (duplicate) errors.code = req.t('This code is already in use.');
    if (Object.keys(errors).length) {
      return renderLevyForm(req, res, { status: 422, row: values, errors });
    }
    await query(
      `INSERT INTO tax_levies
         (code, name, levy_type, tax_type, jurisdiction_id, default_percentage, notes, expiry_date, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        values.code, values.name, values.levy_type, values.tax_type, values.jurisdiction_id,
        values.default_percentage, values.notes, values.expiry_date, values.status,
      ],
    );
    req.flash('success', 'Levy or withholding created.');
    return res.redirect(`${basePath}/levies`);
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'This code is already in use.');
      return res.redirect(`${basePath}/levies/new`);
    }
    next(error);
  }
});

router.get('/levies/:id(\\d+)/edit', manageTaxes, async (req, res, next) => {
  try {
    const row = await one('SELECT * FROM tax_levies WHERE id = ? LIMIT 1', [req.params.id]);
    if (!row) return next(Object.assign(new Error(req.t('Levy or withholding not found.')), { status: 404 }));
    return renderLevyForm(req, res, { row });
  } catch (error) {
    next(error);
  }
});

router.post('/levies/:id(\\d+)', manageTaxes, async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM tax_levies WHERE id = ? LIMIT 1', [req.params.id]);
    if (!existing) return next(Object.assign(new Error(req.t('Levy or withholding not found.')), { status: 404 }));
    const values = normalizeLevy(req.body);
    const errors = await validateLevyWithDatabase(values, req);
    const duplicate = await one('SELECT id FROM tax_levies WHERE code = ? AND id <> ? LIMIT 1', [values.code, existing.id]);
    if (duplicate) errors.code = req.t('This code is already in use.');
    if (Object.keys(errors).length) {
      return renderLevyForm(req, res, { status: 422, row: { ...values, id: existing.id }, errors });
    }
    await query(
      `UPDATE tax_levies
          SET code = ?, name = ?, levy_type = ?, tax_type = ?, jurisdiction_id = ?,
              default_percentage = ?, notes = ?, expiry_date = ?, status = ?
        WHERE id = ?`,
      [
        values.code, values.name, values.levy_type, values.tax_type, values.jurisdiction_id,
        values.default_percentage, values.notes, values.expiry_date, values.status, existing.id,
      ],
    );
    const jurisdiction = values.jurisdiction_id
      ? await one('SELECT code, name FROM tax_jurisdictions WHERE id = ? LIMIT 1', [values.jurisdiction_id])
      : null;
    await query(
      `UPDATE purchase_invoice_levies
          SET tax_type = ?, jurisdiction_id = ?, jurisdiction_code = ?, jurisdiction_name = ?
        WHERE levy_id = ?`,
      [
        values.tax_type,
        values.jurisdiction_id,
        jurisdiction ? jurisdiction.code : null,
        jurisdiction ? jurisdiction.name : null,
        existing.id,
      ],
    );
    req.flash('success', 'Levy or withholding updated.');
    return res.redirect(`${basePath}/levies`);
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'This code is already in use.');
      return res.redirect(`${basePath}/levies/${req.params.id}/edit`);
    }
    next(error);
  }
});

router.post('/levies/:id(\\d+)/delete', manageTaxes, async (req, res, next) => {
  try {
    const used = await one(
      'SELECT COUNT(*) AS total FROM purchase_invoice_levies WHERE levy_id = ?',
      [req.params.id],
    );
    if (Number(used.total) > 0) {
      req.flash('error', 'This levy is used by purchase invoices. Mark it inactive instead of deleting it.');
      return res.redirect(`${basePath}/levies`);
    }
    await query('DELETE FROM tax_levies WHERE id = ?', [req.params.id]);
    req.flash('success', 'Levy or withholding deleted.');
    return res.redirect(`${basePath}/levies`);
  } catch (error) {
    next(error);
  }
});

// ------------------------------------------------------------ concept registry
function conceptDefaults() {
  return { code: '', name: '', status: 'active' };
}

function normalizeConcept(body) {
  return {
    code: String(body.code || '').trim().slice(0, 10),
    name: String(body.name || '').trim().slice(0, 150),
    status: body.status === 'inactive' ? 'inactive' : 'active',
  };
}

function validateConcept(values, req) {
  const errors = {};
  if (!values.code) {
    errors.code = req.t('Enter a concept code.');
  } else if (!/^[0-9A-Za-z.-]+$/.test(values.code)) {
    errors.code = req.t('The code can only contain letters, numbers, dots and hyphens.');
  }
  if (!values.name) errors.name = req.t('Enter a concept name.');
  return errors;
}

async function renderConceptForm(req, res, { status = 200, row = null, errors = {} } = {}) {
  return res.status(status).render('finance/taxes/concepts/form', {
    title: row && row.id ? req.t('Edit purchase concept') : req.t('New purchase concept'),
    active: 'finance-taxes',
    breadcrumbs: [
      { label: req.t('Taxes'), href: basePath },
      { label: req.t('Purchase concepts'), href: `${basePath}/concepts` },
      { label: row && row.id ? req.t('Edit') : req.t('New') },
    ],
    row: { ...conceptDefaults(), ...(row || {}) },
    errors,
  });
}

router.get('/concepts', adminOnly, async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT c.*,
              (SELECT COUNT(*) FROM purchase_invoices pi WHERE pi.concept_id = c.id) AS usage_count
         FROM purchase_concepts c
        ORDER BY c.code, c.name`,
    );
    res.render('finance/taxes/concepts/index', {
      title: req.t('Purchase concepts'),
      active: 'finance-taxes',
      breadcrumbs: [
        { label: req.t('Taxes'), href: basePath },
        { label: req.t('Purchase concepts') },
      ],
      rows,
    });
  } catch (error) {
    next(error);
  }
});

router.get('/concepts/new', adminOnly, async (req, res, next) => {
  try {
    return renderConceptForm(req, res);
  } catch (error) {
    next(error);
  }
});

router.post('/concepts', adminOnly, async (req, res, next) => {
  try {
    const values = normalizeConcept(req.body);
    const errors = validateConcept(values, req);
    const duplicate = await one('SELECT id FROM purchase_concepts WHERE code = ? LIMIT 1', [values.code]);
    if (duplicate) errors.code = req.t('This code is already in use.');
    if (Object.keys(errors).length) {
      return renderConceptForm(req, res, { status: 422, row: values, errors });
    }
    await query(
      'INSERT INTO purchase_concepts (code, name, status) VALUES (?, ?, ?)',
      [values.code, values.name, values.status],
    );
    req.flash('success', 'Purchase concept created.');
    return res.redirect(`${basePath}/concepts`);
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'This code is already in use.');
      return res.redirect(`${basePath}/concepts/new`);
    }
    next(error);
  }
});

router.get('/concepts/:id(\\d+)/edit', adminOnly, async (req, res, next) => {
  try {
    const row = await one('SELECT * FROM purchase_concepts WHERE id = ? LIMIT 1', [req.params.id]);
    if (!row) return next(Object.assign(new Error(req.t('Purchase concept not found.')), { status: 404 }));
    return renderConceptForm(req, res, { row });
  } catch (error) {
    next(error);
  }
});

router.post('/concepts/:id(\\d+)', adminOnly, async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM purchase_concepts WHERE id = ? LIMIT 1', [req.params.id]);
    if (!existing) return next(Object.assign(new Error(req.t('Purchase concept not found.')), { status: 404 }));
    const values = normalizeConcept(req.body);
    const errors = validateConcept(values, req);
    const duplicate = await one(
      'SELECT id FROM purchase_concepts WHERE code = ? AND id <> ? LIMIT 1',
      [values.code, existing.id],
    );
    if (duplicate) errors.code = req.t('This code is already in use.');
    if (Object.keys(errors).length) {
      return renderConceptForm(req, res, { status: 422, row: { ...values, id: existing.id }, errors });
    }
    await query(
      'UPDATE purchase_concepts SET code = ?, name = ?, status = ? WHERE id = ?',
      [values.code, values.name, values.status, existing.id],
    );
    req.flash('success', 'Purchase concept updated.');
    return res.redirect(`${basePath}/concepts`);
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'This code is already in use.');
      return res.redirect(`${basePath}/concepts/${req.params.id}/edit`);
    }
    next(error);
  }
});

router.post('/concepts/:id(\\d+)/delete', adminOnly, async (req, res, next) => {
  try {
    const used = await one(
      'SELECT COUNT(*) AS total FROM purchase_invoices WHERE concept_id = ?',
      [req.params.id],
    );
    if (Number(used.total) > 0) {
      req.flash('error', 'This concept is used by purchase invoices. Mark it inactive instead of deleting it.');
      return res.redirect(`${basePath}/concepts`);
    }
    await query('DELETE FROM purchase_concepts WHERE id = ?', [req.params.id]);
    req.flash('success', 'Purchase concept deleted.');
    return res.redirect(`${basePath}/concepts`);
  } catch (error) {
    next(error);
  }
});

// -------------------------------------------------------------------- settings
router.get('/settings', adminOnly, async (req, res, next) => {
  try {
    const editId = req.query.edit ? Number(req.query.edit) : null;
    const coefficientYear = taxes.normalizeFiscalYear(req.query.coefficient_year);
    return renderSettings(req, res, { editId, coefficientYear });
  } catch (error) {
    next(error);
  }
});

router.post('/settings/coefficients', adminOnly, async (req, res, next) => {
  try {
    const coefficientYear = taxes.normalizeFiscalYear(req.body.coefficient_year);
    const activeJurisdictions = await query(
      "SELECT id, name, code FROM tax_jurisdictions WHERE status = 'active' ORDER BY name",
    );
    if (!activeJurisdictions.length) {
      req.flash('error', 'Create an active jurisdiction before setting coefficients.');
      return res.redirect(`${basePath}/settings`);
    }

    const coefficientValues = {};
    const coefficientErrors = {};
    let total = 0;
    for (const jurisdiction of activeJurisdictions) {
      const field = `coefficient_${jurisdiction.id}`;
      const raw = req.body[field] === undefined ? '' : String(req.body[field]).trim();
      coefficientValues[jurisdiction.id] = raw;
      const coefficient = Number(raw);
      if (raw === '' || !Number.isFinite(coefficient) || coefficient < 0 || coefficient > 100) {
        coefficientErrors[jurisdiction.id] = req.t('Enter a coefficient between 0 and 100.');
        continue;
      }
      total += coefficient;
    }
    total = taxes.round2(total);
    let coefficientFormError = null;
    if (!Object.keys(coefficientErrors).length && Math.abs(total - 100) > 0.01) {
      coefficientFormError = req.t('The coefficients must total 100%. Current total: {total}%.', { total });
    }

    if (Object.keys(coefficientErrors).length || coefficientFormError) {
      return renderSettings(req, res, {
        status: 422,
        coefficientYear,
        coefficientValues,
        coefficientErrors,
        coefficientFormError,
      });
    }

    await withTransaction(async (conn) => {
      for (const jurisdiction of activeJurisdictions) {
        const coefficient = taxes.round2(Number(coefficientValues[jurisdiction.id]));
        await conn.query(
          `INSERT INTO tax_jurisdiction_coefficients
             (jurisdiction_id, fiscal_year, coefficient, created_by)
           VALUES (?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             coefficient = VALUES(coefficient),
             created_by = VALUES(created_by)`,
          [jurisdiction.id, coefficientYear, coefficient, req.session.user.id],
        );
      }
    });

    req.flash('success', 'Convenio Multilateral coefficients saved for {year}.', { year: coefficientYear });
    return res.redirect(`${basePath}/settings?coefficient_year=${coefficientYear}`);
  } catch (error) {
    next(error);
  }
});

router.post('/settings', adminOnly, async (req, res, next) => {
  try {
    const jurisdictionId = Number(req.body.default_jurisdiction_id);
    const includePosSales = req.body.include_pos_sales === '1' ? 1 : 0;
    const jurisdiction = await loadJurisdiction(jurisdictionId);
    if (!jurisdiction) {
      req.flash('error', 'Select an active default jurisdiction.');
      return res.redirect(`${basePath}/settings`);
    }
    await query(
      `INSERT INTO tax_settings (id, default_jurisdiction_id, include_pos_sales, updated_by)
       VALUES (1, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         default_jurisdiction_id = VALUES(default_jurisdiction_id),
         include_pos_sales = VALUES(include_pos_sales),
         updated_by = VALUES(updated_by)`,
      [jurisdictionId, includePosSales, req.session.user.id],
    );
    req.flash('success', 'Tax settings saved.');
    return res.redirect(`${basePath}/settings`);
  } catch (error) {
    next(error);
  }
});

router.post('/jurisdictions', adminOnly, async (req, res, next) => {
  try {
    const { values, errors } = parseJurisdiction(req.body, req);
    const duplicate = values.code || values.name
      ? await one('SELECT id FROM tax_jurisdictions WHERE code = ? OR name = ? LIMIT 1', [values.code, values.name])
      : null;
    if (duplicate) errors.code = req.t('A jurisdiction with this code or name already exists.');
    if (Object.keys(errors).length) {
      return renderSettings(req, res, { status: 422, values, errors, errorForm: 'create' });
    }
    await query(
      `INSERT INTO tax_jurisdictions (code, name, sales_share, iibb_rate, municipal_rate, status)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        values.code,
        values.name,
        Number(values.sales_share),
        Number(values.iibb_rate),
        Number(values.municipal_rate),
        values.status,
      ],
    );
    req.flash('success', 'Jurisdiction created.');
    return res.redirect(`${basePath}/settings`);
  } catch (error) {
    next(error);
  }
});

router.post('/jurisdictions/:id(\\d+)', adminOnly, async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM tax_jurisdictions WHERE id = ? LIMIT 1', [req.params.id]);
    if (!existing) {
      return next(Object.assign(new Error(req.t('Jurisdiction not found.')), { status: 404 }));
    }
    const { values, errors } = parseJurisdiction(req.body, req);
    const settings = await taxes.loadTaxSettings();
    const isDefault = settings && Number(settings.default_jurisdiction_id) === Number(existing.id);
    if (isDefault && values.status === 'inactive') {
      errors.status = req.t('The default jurisdiction must remain active.');
    }
    const duplicate = values.code || values.name
      ? await one('SELECT id FROM tax_jurisdictions WHERE (code = ? OR name = ?) AND id <> ? LIMIT 1', [
          values.code,
          values.name,
          existing.id,
        ])
      : null;
    if (duplicate) errors.code = req.t('A jurisdiction with this code or name already exists.');
    if (Object.keys(errors).length) {
      return renderSettings(req, res, {
        status: 422,
        values,
        errors,
        errorForm: 'edit',
        editId: existing.id,
      });
    }
    await query(
      `UPDATE tax_jurisdictions
          SET code = ?, name = ?, sales_share = ?, iibb_rate = ?, municipal_rate = ?, status = ?
        WHERE id = ?`,
      [
        values.code,
        values.name,
        Number(values.sales_share),
        Number(values.iibb_rate),
        Number(values.municipal_rate),
        values.status,
        existing.id,
      ],
    );
    req.flash('success', 'Jurisdiction updated.');
    return res.redirect(`${basePath}/settings`);
  } catch (error) {
    next(error);
  }
});

router.post('/jurisdictions/:id(\\d+)/delete', adminOnly, async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM tax_jurisdictions WHERE id = ? LIMIT 1', [req.params.id]);
    if (!existing) {
      return next(Object.assign(new Error(req.t('Jurisdiction not found.')), { status: 404 }));
    }
    const settings = await taxes.loadTaxSettings();
    if (settings && Number(settings.default_jurisdiction_id) === Number(existing.id)) {
      req.flash('error', 'The default jurisdiction cannot be deleted. Choose another default first.');
      return res.redirect(`${basePath}/settings`);
    }
    const counts = await jurisdictionReferenceCounts(existing.id);
    if (Number(counts.perceptions) > 0 || Number(counts.withholdings) > 0) {
      req.flash('error', 'This jurisdiction is used by perceptions or withholdings. Mark it inactive instead.');
      return res.redirect(`${basePath}/settings`);
    }
    await query('DELETE FROM tax_jurisdictions WHERE id = ?', [existing.id]);
    req.flash('success', 'Jurisdiction deleted.');
    return res.redirect(`${basePath}/settings`);
  } catch (error) {
    next(error);
  }
});

// ------------------------------------------------------------------ IVA books
function shiftPeriod(period, offset) {
  const [year, month] = String(period).split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1 + offset, 1));
  return shifted.toISOString().slice(0, 7);
}

function periodLabel(period) {
  const [year, month] = String(period).split('-').map(Number);
  const names = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
  ];
  return `${names[month - 1] || month} ${year}`;
}

const BOOK_DESCRIPTIONS = {
  purchases: 'Comprobantes de compra recibidos, con IVA por alícuota y percepciones.',
  sales: 'Facturas, notas de crédito y débito emitidas desde el ERP.',
  pos: 'Tickets y notas de crédito del punto de venta, sin documentos no fiscales ni recibos.',
  withholdings: 'Retenciones aplicadas por clientes, agrupadas por tipo.',
};

router.get('/books', manageTaxes, async (req, res, next) => {
  try {
    const parsed = taxBooks.parsePeriod(req.query.period);
    const books = await taxBooks.buildAllTaxBooks(parsed.period);
    const list = taxBooks.BOOK_TYPES.map((type) => books[type]);
    res.render('finance/taxes/books/index', {
      title: 'Libros de IVA',
      active: 'finance-taxes',
      breadcrumbs: [
        { label: req.t('Taxes'), href: basePath },
        { label: 'Libros de IVA' },
      ],
      period: parsed.period,
      periodLabel: periodLabel(parsed.period),
      previousPeriod: shiftPeriod(parsed.period, -1),
      nextPeriod: shiftPeriod(parsed.period, 1),
      books: list,
      descriptions: BOOK_DESCRIPTIONS,
      money: moneyFor(req, res),
    });
  } catch (error) {
    next(error);
  }
});

router.get('/books/:book/export', manageTaxes, async (req, res, next) => {
  try {
    const bookType = String(req.params.book || '');
    if (!taxBooks.BOOK_TYPES.includes(bookType)) {
      return next(Object.assign(new Error('Unknown tax book.'), { status: 404 }));
    }
    const parsed = taxBooks.parsePeriod(req.query.period);
    const book = await taxBooks.buildTaxBook(bookType, parsed.period);
    if (book.errors && book.errors.length) {
      req.flash('error', 'El libro tiene errores pendientes de corrección y no se puede descargar.');
      return res.redirect(`${basePath}/books?period=${encodeURIComponent(parsed.period)}`);
    }
    const { buffer, fileName } = await renderTaxBookExcel(book);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    await query(
      `INSERT INTO tax_book_exports
         (book_type, period, file_name, row_count, totals_json, warnings_json,
          template_version, file_sha256, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 'v1', ?, ?)`,
      [
        book.book,
        book.period,
        fileName,
        book.rows.length,
        JSON.stringify(book.totals || {}),
        JSON.stringify(book.warnings || []),
        hash,
        req.session.user.id,
      ],
    );
    const safeName = fileName.replace(/["\r\n]/g, '_');
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );
    res.setHeader('Content-Length', String(buffer.length));
    return res.send(buffer);
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
