'use strict';

const express = require('express');
const { query, one } = require('../db');
const { todayISO, formatMoney, toNumber } = require('../lib/helpers');

const router = express.Router();
const basePath = '/payroll/employees';

const MONTH_KEYS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const RECEIPT_TYPES = [
  { value: 'salary', label: 'Salary' },
  { value: 'aguinaldo', label: 'Aguinaldo' },
  { value: 'vacation', label: 'Vacation' },
  { value: 'other', label: 'Other' },
];
const RECEIPT_TYPE_LABELS = {
  salary: 'Salary',
  aguinaldo: 'Aguinaldo',
  vacation: 'Vacation',
  other: 'Other',
};
const PAYMENT_METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'check', label: 'Check' },
  { value: 'other', label: 'Other' },
];
const PAYMENT_METHOD_LABELS = {
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  check: 'Check',
  other: 'Other',
};

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

function validDate(value) {
  const raw = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(new Date(`${raw}T00:00:00Z`).getTime())
    ? raw
    : null;
}

function currencyFor(res) {
  return (res.locals.settings && res.locals.settings.currency) || 'USD';
}

function moneyFor(req, res) {
  const currency = currencyFor(res);
  return (value) => formatMoney(value, currency, req.locale);
}

function dateForDue(year, month) {
  return new Date(Date.UTC(year, month, 10)).toISOString().slice(0, 10);
}

function defaultPeriod() {
  const now = new Date();
  const previous = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return {
    year: previous.getUTCFullYear(),
    month: previous.getUTCMonth() + 1,
    dueDate: dateForDue(previous.getUTCFullYear(), previous.getUTCMonth() + 1),
  };
}

function receiptStatus(receipt) {
  const net = round2(receipt.net_amount);
  const paid = round2(receipt.paid_amount);
  if (paid <= 0.005) return 'pending';
  if (paid >= net - 0.005) return 'paid';
  return 'partial';
}

function receiptTypeLabel(type) {
  return RECEIPT_TYPE_LABELS[type] || type;
}

function paymentMethodLabel(method) {
  return PAYMENT_METHOD_LABELS[method] || method;
}

function filtersFrom(req) {
  const currentYear = new Date().getUTCFullYear();
  const year = Number.parseInt(req.query.year, 10);
  const employeeId = Number.parseInt(req.query.employee_id, 10);
  const receiptType = RECEIPT_TYPES.some((type) => type.value === req.query.type) ? req.query.type : '';
  const status = ['pending', 'partial', 'paid'].includes(req.query.status) ? req.query.status : '';
  return {
    year: Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : currentYear,
    employeeId: Number.isInteger(employeeId) && employeeId > 0 ? employeeId : null,
    type: receiptType,
    status,
  };
}

async function loadEmployees(includeId = null) {
  return query(
    `SELECT id, employee_no, first_name, last_name, status
       FROM employees
      WHERE worker_type = 'employee'
        AND (status <> 'inactive'${includeId ? ' OR id = ?' : ''})
      ORDER BY last_name, first_name`,
    includeId ? [includeId] : [],
  );
}

async function loadReceipt(id) {
  return one(
    `SELECT r.*, e.employee_no, e.first_name, e.last_name, e.dni, e.cuil,
            e.job_title, e.department,
            (SELECT COALESCE(SUM(p.amount), 0)
               FROM employee_payroll_payments p
              WHERE p.receipt_id = r.id) AS paid_amount
       FROM employee_payroll_receipts r
       JOIN employees e ON e.id = r.employee_id
      WHERE r.id = ? LIMIT 1`,
    [id],
  );
}

async function loadPayments(receiptId) {
  return query(
    `SELECT p.*, u.name AS created_by_name
       FROM employee_payroll_payments p
       LEFT JOIN users u ON u.id = p.created_by
      WHERE p.receipt_id = ?
      ORDER BY p.payment_date, p.id`,
    [receiptId],
  );
}

async function renderForm(req, res, {
  status = 200,
  mode = 'create',
  receipt = null,
  employees = [],
  form = null,
  errors = {},
} = {}) {
  const months = MONTH_KEYS.map((key, index) => ({ value: index + 1, label: req.t(key) }));
  const receiptTypes = RECEIPT_TYPES.map((type) => ({ value: type.value, label: req.t(type.label) }));
  return res.status(status).render('payroll/employees/form', {
    title: mode === 'edit' ? req.t('Edit employee payroll receipt') : req.t('New employee payroll receipt'),
    active: 'employee-payroll',
    breadcrumbs: [
      { label: req.t('Employee payroll'), href: basePath },
      { label: mode === 'edit' ? req.t('Edit employee payroll receipt') : req.t('New employee payroll receipt') },
    ],
    mode,
    action: mode === 'edit' ? `${basePath}/${receipt.id}` : basePath,
    receipt,
    employees,
    months,
    receiptTypes,
    form: form || {
      employee_id: '',
      receipt_type: 'salary',
      period_year: defaultPeriod().year,
      period_month: defaultPeriod().month,
      receipt_date: todayISO(),
      due_date: defaultPeriod().dueDate,
      receipt_no: '',
      gross_amount: '',
      deductions_amount: '',
      extras_amount: '',
      notes: '',
    },
    errors,
    money: moneyFor(req, res),
  });
}

async function parseReceipt(body, req, existing = null) {
  const errors = {};
  const employeeId = Number.parseInt(body.employee_id, 10) || 0;
  const employee = employeeId
    ? await one('SELECT id, worker_type FROM employees WHERE id = ? LIMIT 1', [employeeId])
    : null;
  const allowedEmployee = employee
    && (employee.worker_type === 'employee' || (existing && Number(existing.employee_id) === employeeId));
  if (!allowedEmployee) errors.employee_id = req.t('Select a valid employee.');

  const receiptType = RECEIPT_TYPES.some((type) => type.value === body.receipt_type)
    ? body.receipt_type
    : 'salary';
  const periodYear = Number.parseInt(body.period_year, 10);
  const periodMonth = Number.parseInt(body.period_month, 10);
  const receiptDate = validDate(body.receipt_date);
  const dueDateRaw = String(body.due_date || '').trim();
  const dueDate = dueDateRaw ? validDate(dueDateRaw) : null;
  const receiptNo = String(body.receipt_no || '').trim().slice(0, 60) || null;
  const gross = round2(toNumber(body.gross_amount, 0));
  const deductions = round2(toNumber(body.deductions_amount, 0));
  const extras = round2(toNumber(body.extras_amount, 0));
  const net = round2(gross + extras - deductions);
  const notes = String(body.notes || '').trim().slice(0, 500);

  if (!Number.isInteger(periodYear) || periodYear < 2000 || periodYear > 2100) {
    errors.period_year = req.t('Enter a valid year.');
  }
  if (!Number.isInteger(periodMonth) || periodMonth < 1 || periodMonth > 12) {
    errors.period_month = req.t('Select a valid month.');
  }
  if (!receiptDate) errors.receipt_date = req.t('Enter a valid receipt date.');
  if (dueDateRaw && !dueDate) errors.due_date = req.t('Enter a valid due date.');
  if (![gross, deductions, extras].every((value) => Number.isFinite(value) && value >= 0)) {
    errors.gross_amount = req.t('Amounts must be zero or greater.');
  }
  if (net < 0) errors.net_amount = req.t('The net amount cannot be negative.');
  if (gross === 0 && extras === 0) errors.gross_amount = req.t('Enter a gross amount or non-remunerative extras.');

  return {
    values: {
      employee_id: employeeId,
      receipt_type: receiptType,
      period_year: periodYear,
      period_month: periodMonth,
      receipt_date: receiptDate,
      due_date: dueDate,
      receipt_no: receiptNo,
      gross_amount: gross,
      deductions_amount: deductions,
      extras_amount: extras,
      net_amount: net,
      notes,
    },
    errors,
  };
}

// ------------------------------------------------------------------- index
router.get('/', async (req, res, next) => {
  try {
    const filters = filtersFrom(req);
    const params = [filters.year];
    const where = ['r.period_year = ?'];
    if (filters.employeeId) {
      where.push('r.employee_id = ?');
      params.push(filters.employeeId);
    }
    if (filters.type) {
      where.push('r.receipt_type = ?');
      params.push(filters.type);
    }
    const rows = await query(
      `SELECT r.*, e.employee_no, e.first_name, e.last_name,
              (SELECT COALESCE(SUM(p.amount), 0)
                 FROM employee_payroll_payments p
                WHERE p.receipt_id = r.id) AS paid_amount
         FROM employee_payroll_receipts r
         JOIN employees e ON e.id = r.employee_id
        WHERE ${where.join(' AND ')}
        ORDER BY r.period_year DESC, r.period_month DESC, e.last_name, e.first_name`,
      params,
    );
    const decorated = rows.map((row) => ({
      ...row,
      status: receiptStatus(row),
      type_label: req.t(receiptTypeLabel(row.receipt_type)),
      balance: round2(Number(row.net_amount || 0) - Number(row.paid_amount || 0)),
    })).filter((row) => !filters.status || row.status === filters.status);
    const employees = await loadEmployees();
    const totals = decorated.reduce((acc, row) => ({
      net: round2(acc.net + Number(row.net_amount || 0)),
      paid: round2(acc.paid + Number(row.paid_amount || 0)),
      balance: round2(acc.balance + Number(row.balance || 0)),
    }), { net: 0, paid: 0, balance: 0 });

    return res.render('payroll/employees/index', {
      title: req.t('Employee payroll'),
      active: 'employee-payroll',
      breadcrumbs: [{ label: req.t('Employee payroll') }],
      rows: decorated,
      employees,
      filters,
      totals,
      receiptTypes: RECEIPT_TYPES.map((type) => ({ value: type.value, label: req.t(type.label) })),
      money: moneyFor(req, res),
    });
  } catch (err) {
    next(err);
  }
});

// --------------------------------------------------------------------- new
router.get('/new', async (req, res, next) => {
  try {
    const employees = await loadEmployees();
    return renderForm(req, res, { mode: 'create', employees });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const employees = await loadEmployees();
    const parsed = await parseReceipt(req.body, req);
    if (Object.keys(parsed.errors).length) {
      return renderForm(req, res, {
        status: 422,
        mode: 'create',
        employees,
        form: req.body,
        errors: parsed.errors,
      });
    }
    const value = parsed.values;
    const result = await query(
      `INSERT INTO employee_payroll_receipts
         (receipt_no, employee_id, receipt_type, period_year, period_month,
          receipt_date, due_date, gross_amount, deductions_amount, extras_amount,
          net_amount, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        value.receipt_no,
        value.employee_id,
        value.receipt_type,
        value.period_year,
        value.period_month,
        value.receipt_date,
        value.due_date,
        value.gross_amount,
        value.deductions_amount,
        value.extras_amount,
        value.net_amount,
        value.notes || null,
        req.session.user.id,
      ],
    );
    req.flash('success', req.t('Employee payroll receipt created.'));
    return res.redirect(`${basePath}/${result.insertId}`);
  } catch (err) {
    next(err);
  }
});

// -------------------------------------------------------------------- edit
router.get('/:id(\\d+)/edit', async (req, res, next) => {
  try {
    const receipt = await loadReceipt(req.params.id);
    if (!receipt) {
      return next(Object.assign(new Error(req.t('Employee payroll receipt not found.')), { status: 404 }));
    }
    const employees = await loadEmployees(receipt.employee_id);
    return renderForm(req, res, {
      mode: 'edit',
      receipt,
      employees,
      form: receipt,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)', async (req, res, next) => {
  try {
    const receipt = await loadReceipt(req.params.id);
    if (!receipt) {
      return next(Object.assign(new Error(req.t('Employee payroll receipt not found.')), { status: 404 }));
    }
    const employees = await loadEmployees(receipt.employee_id);
    const parsed = await parseReceipt(req.body, req, receipt);
    if (Object.keys(parsed.errors).length) {
      return renderForm(req, res, {
        status: 422,
        mode: 'edit',
        receipt,
        employees,
        form: req.body,
        errors: parsed.errors,
      });
    }
    if (parsed.values.net_amount < Number(receipt.paid_amount || 0) - 0.005) {
      return renderForm(req, res, {
        status: 422,
        mode: 'edit',
        receipt,
        employees,
        form: req.body,
        errors: {
          net_amount: req.t('The net amount cannot be lower than the amount already paid.'),
        },
      });
    }
    const value = parsed.values;
    await query(
      `UPDATE employee_payroll_receipts
          SET receipt_no = ?, employee_id = ?, receipt_type = ?, period_year = ?,
              period_month = ?, receipt_date = ?, due_date = ?, gross_amount = ?,
              deductions_amount = ?, extras_amount = ?, net_amount = ?, notes = ?
        WHERE id = ?`,
      [
        value.receipt_no,
        value.employee_id,
        value.receipt_type,
        value.period_year,
        value.period_month,
        value.receipt_date,
        value.due_date,
        value.gross_amount,
        value.deductions_amount,
        value.extras_amount,
        value.net_amount,
        value.notes || null,
        receipt.id,
      ],
    );
    req.flash('success', req.t('Employee payroll receipt updated.'));
    return res.redirect(`${basePath}/${receipt.id}`);
  } catch (err) {
    next(err);
  }
});

// -------------------------------------------------------------------- show
router.get('/:id(\\d+)', async (req, res, next) => {
  try {
    const receipt = await loadReceipt(req.params.id);
    if (!receipt) {
      return next(Object.assign(new Error(req.t('Employee payroll receipt not found.')), { status: 404 }));
    }
    const payments = await loadPayments(receipt.id);
    const paid = round2(Number(receipt.paid_amount || 0));
    const balance = round2(Number(receipt.net_amount || 0) - paid);
    const status = receiptStatus(receipt);
    return res.render('payroll/employees/show', {
      title: `${req.t('Employee payroll receipt')} ${receipt.receipt_no || `#${receipt.id}`}`,
      active: 'employee-payroll',
      breadcrumbs: [
        { label: req.t('Employee payroll'), href: basePath },
        { label: receipt.receipt_no || `#${receipt.id}` },
      ],
      receipt,
      payments,
      paid,
      balance,
      status,
      typeLabel: receiptTypeLabel(receipt.receipt_type),
      methodLabels: PAYMENT_METHOD_LABELS,
      paymentMethods: PAYMENT_METHODS.map((method) => ({ value: method.value, label: req.t(method.label) })),
      todayDate: todayISO(),
      money: moneyFor(req, res),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------- payments
router.post('/:id(\\d+)/payments', async (req, res, next) => {
  try {
    const receipt = await loadReceipt(req.params.id);
    if (!receipt) {
      return next(Object.assign(new Error(req.t('Employee payroll receipt not found.')), { status: 404 }));
    }
    const paymentDate = validDate(req.body.payment_date);
    const amount = round2(toNumber(req.body.amount, 0));
    const method = PAYMENT_METHODS.some((item) => item.value === req.body.method)
      ? req.body.method
      : 'bank_transfer';
    const reference = String(req.body.reference || '').trim().slice(0, 120) || null;
    const notes = String(req.body.notes || '').trim().slice(0, 255) || null;
    const paid = round2(Number(receipt.paid_amount || 0));
    const balance = round2(Number(receipt.net_amount || 0) - paid);
    const errors = {};
    if (!paymentDate) errors.payment_date = req.t('Enter a valid payment date.');
    if (!Number.isFinite(amount) || amount <= 0) errors.amount = req.t('Enter an amount greater than zero.');
    if (amount > balance + 0.005) errors.amount = req.t('The payment cannot exceed the outstanding balance.');

    if (Object.keys(errors).length) {
      req.flash('error', Object.values(errors).join(' '));
      return res.redirect(`${basePath}/${receipt.id}`);
    }

    await query(
      `INSERT INTO employee_payroll_payments
         (receipt_id, payment_date, amount, method, reference, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [receipt.id, paymentDate, amount, method, reference, notes, req.session.user.id],
    );
    req.flash('success', req.t('Payroll payment recorded.'));
    return res.redirect(`${basePath}/${receipt.id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/payments/:paymentId(\\d+)/delete', async (req, res, next) => {
  try {
    const receipt = await one('SELECT id FROM employee_payroll_receipts WHERE id = ? LIMIT 1', [req.params.id]);
    if (!receipt) {
      return next(Object.assign(new Error(req.t('Employee payroll receipt not found.')), { status: 404 }));
    }
    const payment = await one(
      'SELECT id FROM employee_payroll_payments WHERE id = ? AND receipt_id = ? LIMIT 1',
      [req.params.paymentId, receipt.id],
    );
    if (!payment) {
      return next(Object.assign(new Error(req.t('Payroll payment not found.')), { status: 404 }));
    }
    await query('DELETE FROM employee_payroll_payments WHERE id = ?', [payment.id]);
    req.flash('success', req.t('Payroll payment deleted.'));
    return res.redirect(`${basePath}/${receipt.id}`);
  } catch (err) {
    next(err);
  }
});

// ------------------------------------------------------------------ delete
router.post('/:id(\\d+)/delete', async (req, res, next) => {
  try {
    const receipt = await one('SELECT id FROM employee_payroll_receipts WHERE id = ? LIMIT 1', [req.params.id]);
    if (!receipt) {
      return next(Object.assign(new Error(req.t('Employee payroll receipt not found.')), { status: 404 }));
    }
    const payments = await one(
      'SELECT COUNT(*) AS total FROM employee_payroll_payments WHERE receipt_id = ?',
      [receipt.id],
    );
    if (Number(payments.total) > 0) {
      req.flash('error', req.t('Delete the payroll payments before deleting this receipt.'));
      return res.redirect(`${basePath}/${receipt.id}`);
    }
    await query('DELETE FROM employee_payroll_receipts WHERE id = ?', [receipt.id]);
    req.flash('success', req.t('Employee payroll receipt deleted.'));
    return res.redirect(basePath);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
