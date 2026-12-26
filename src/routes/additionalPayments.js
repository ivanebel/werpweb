'use strict';

const express = require('express');
const { query, one, withTransaction } = require('../db');
const { todayISO, monthBounds, formatMoney, toNumber } = require('../lib/helpers');
const { nextNumber } = require('../lib/sequences');

const router = express.Router();
const basePath = '/payroll/additional';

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

function resolveRange(req) {
  const current = monthBounds(0);
  let from = validDate(req.query.from) || current.from;
  let to = validDate(req.query.to) || current.to;
  if (from > to) [from, to] = [to, from];
  return { from, to };
}

async function loadEmployees() {
  return query(
    `SELECT id, employee_no, first_name, last_name, dni, cuil, status, worker_type,
            employment_type, job_title, contract_end_date
       FROM employees
      ORDER BY status = 'inactive', last_name, first_name`,
  );
}

async function loadPayment(id) {
  return one(
    `SELECT p.*, u.name AS created_by_name
       FROM employee_additional_payments p
       LEFT JOIN users u ON u.id = p.created_by
      WHERE p.id = ? LIMIT 1`,
    [id],
  );
}

async function loadPaymentItems(id) {
  return query(
    `SELECT i.*, e.employee_no, e.first_name, e.last_name, e.dni, e.cuil,
            e.status AS employee_status, e.worker_type, e.employment_type
       FROM employee_additional_payment_items i
       JOIN employees e ON e.id = i.employee_id
      WHERE i.payment_id = ?
      ORDER BY i.sort_order, i.id`,
    [id],
  );
}

function linesFromItems(items) {
  const lines = {};
  for (const item of items) {
    lines[String(item.employee_id)] = {
      selected: true,
      amount: Number(item.amount),
      concept: item.concept,
    };
  }
  return lines;
}

function parsePayment(body, employees, req) {
  const errors = {};
  const paymentDate = validDate(body.payment_date);
  if (!paymentDate) errors.payment_date = req.t('Enter a valid date.');
  const notes = String(body.notes || '').trim().slice(0, 500);
  const lines = {};
  const selectedLines = [];

  for (const employee of employees) {
    const key = String(employee.id);
    const selected = body[`employee_id_${key}`] !== undefined;
    const amountRaw = body[`amount_${key}`];
    const conceptRaw = body[`concept_${key}`];
    const amount = round2(toNumber(amountRaw, 0));
    const concept = String(conceptRaw || '').trim().slice(0, 255) || req.t('Additional payment');
    lines[key] = {
      selected,
      amount: amountRaw === undefined ? '' : amountRaw,
      concept: conceptRaw === undefined ? '' : conceptRaw,
    };
    if (!selected) continue;
    if (!Number.isFinite(amount) || amount <= 0) {
      errors.lines = req.t('Enter an amount greater than zero for every selected employee.');
      continue;
    }
    selectedLines.push({
      employee_id: Number(employee.id),
      amount,
      concept,
    });
  }

  if (!selectedLines.length && !errors.lines) {
    errors.lines = req.t('Select at least one employee.');
  }

  return {
    paymentDate,
    notes,
    lines,
    selectedLines,
    errors,
  };
}

function renderForm(req, res, {
  status = 200,
  mode = 'create',
  payment = null,
  employees = [],
  lines = {},
  form = null,
  errors = {},
} = {}) {
  const selectedCount = Object.values(lines).filter((line) => line.selected).length;
  return res.status(status).render('payroll/additional/form', {
    title: mode === 'edit' ? req.t('Edit additional payment') : req.t('New additional payment'),
    active: 'additional-payments',
    breadcrumbs: [
      { label: req.t('Additional payments'), href: basePath },
      { label: mode === 'edit' ? req.t('Edit additional payment') : req.t('New additional payment') },
    ],
    mode,
    action: mode === 'edit' ? `${basePath}/${payment.id}` : basePath,
    payment,
    employees,
    lines,
    form: form || { payment_date: todayISO(), notes: '' },
    errors,
    selectedCount,
    money: moneyFor(req, res),
  });
}

async function savePayment({ id = null, paymentNo = null, paymentDate, notes, userId, lines }) {
  const total = round2(lines.reduce((sum, line) => sum + line.amount, 0));
  return withTransaction(async (conn) => {
    let paymentId = id;
    if (!paymentId) {
      const [result] = await conn.query(
        `INSERT INTO employee_additional_payments
           (payment_no, payment_date, notes, total_amount, created_by)
         VALUES (?, ?, ?, ?, ?)`,
        [paymentNo, paymentDate, notes || null, total, userId || null],
      );
      paymentId = result.insertId;
    } else {
      await conn.query(
        `UPDATE employee_additional_payments
            SET payment_date = ?, notes = ?, total_amount = ?
          WHERE id = ?`,
        [paymentDate, notes || null, total, paymentId],
      );
      await conn.query('DELETE FROM employee_additional_payment_items WHERE payment_id = ?', [paymentId]);
    }

    if (lines.length) {
      await conn.query(
        `INSERT INTO employee_additional_payment_items
           (payment_id, employee_id, amount, concept, sort_order)
         VALUES ?`,
        [
          lines.map((line, index) => [
            paymentId,
            line.employee_id,
            line.amount,
            line.concept,
            index,
          ]),
        ],
      );
    }
    return paymentId;
  });
}

// ------------------------------------------------------------------- index
router.get('/', async (req, res, next) => {
  try {
    const range = resolveRange(req);
    const rows = await query(
      `SELECT p.*, u.name AS created_by_name,
              (SELECT COUNT(*) FROM employee_additional_payment_items i WHERE i.payment_id = p.id) AS item_count
         FROM employee_additional_payments p
         LEFT JOIN users u ON u.id = p.created_by
        WHERE p.payment_date BETWEEN ? AND ?
        ORDER BY p.payment_date DESC, p.id DESC`,
      [range.from, range.to],
    );
    const periodTotal = round2(rows.reduce((sum, row) => sum + Number(row.total_amount || 0), 0));
    return res.render('payroll/additional/index', {
      title: req.t('Additional payments'),
      active: 'additional-payments',
      breadcrumbs: [{ label: req.t('Additional payments') }],
      rows,
      range,
      periodTotal,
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
    const parsed = parsePayment(req.body, employees, req);
    if (Object.keys(parsed.errors).length) {
      return renderForm(req, res, {
        status: 422,
        mode: 'create',
        employees,
        lines: parsed.lines,
        form: { payment_date: req.body.payment_date || '', notes: req.body.notes || '' },
        errors: parsed.errors,
      });
    }
    const paymentNo = await nextNumber({
      prefix: 'PAD',
      table: 'employee_additional_payments',
      column: 'payment_no',
      year: false,
      pad: 4,
    });
    const paymentId = await savePayment({
      paymentNo,
      paymentDate: parsed.paymentDate,
      notes: parsed.notes,
      userId: req.session.user.id,
      lines: parsed.selectedLines,
    });
    req.flash('success', req.t('Additional payment created.'));
    return res.redirect(`${basePath}/${paymentId}`);
  } catch (err) {
    next(err);
  }
});

// -------------------------------------------------------------------- edit
router.get('/:id(\\d+)/edit', async (req, res, next) => {
  try {
    const payment = await loadPayment(req.params.id);
    if (!payment) {
      return next(Object.assign(new Error(req.t('Additional payment not found.')), { status: 404 }));
    }
    const items = await loadPaymentItems(payment.id);
    const employees = await loadEmployees();
    return renderForm(req, res, {
      mode: 'edit',
      payment,
      employees,
      lines: linesFromItems(items),
      form: { payment_date: payment.payment_date, notes: payment.notes || '' },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)', async (req, res, next) => {
  try {
    const payment = await loadPayment(req.params.id);
    if (!payment) {
      return next(Object.assign(new Error(req.t('Additional payment not found.')), { status: 404 }));
    }
    const employees = await loadEmployees();
    const parsed = parsePayment(req.body, employees, req);
    if (Object.keys(parsed.errors).length) {
      return renderForm(req, res, {
        status: 422,
        mode: 'edit',
        payment,
        employees,
        lines: parsed.lines,
        form: { payment_date: req.body.payment_date || '', notes: req.body.notes || '' },
        errors: parsed.errors,
      });
    }
    await savePayment({
      id: payment.id,
      paymentDate: parsed.paymentDate,
      notes: parsed.notes,
      lines: parsed.selectedLines,
    });
    req.flash('success', req.t('Additional payment updated.'));
    return res.redirect(`${basePath}/${payment.id}`);
  } catch (err) {
    next(err);
  }
});

// -------------------------------------------------------------------- print
router.get('/:id(\\d+)/print', async (req, res, next) => {
  try {
    const payment = await loadPayment(req.params.id);
    if (!payment) {
      return next(Object.assign(new Error(req.t('Additional payment not found.')), { status: 404 }));
    }
    const items = await loadPaymentItems(payment.id);
    return res.render('payroll/additional/print', {
      title: `${req.t('Additional payment')} ${payment.payment_no}`,
      payment,
      items,
      money: moneyFor(req, res),
      locale: req.locale,
    });
  } catch (err) {
    next(err);
  }
});

// --------------------------------------------------------------------- show
router.get('/:id(\\d+)', async (req, res, next) => {
  try {
    const payment = await loadPayment(req.params.id);
    if (!payment) {
      return next(Object.assign(new Error(req.t('Additional payment not found.')), { status: 404 }));
    }
    const items = await loadPaymentItems(payment.id);
    return res.render('payroll/additional/show', {
      title: `${req.t('Additional payment')} ${payment.payment_no}`,
      active: 'additional-payments',
      breadcrumbs: [
        { label: req.t('Additional payments'), href: basePath },
        { label: payment.payment_no },
      ],
      payment,
      items,
      money: moneyFor(req, res),
    });
  } catch (err) {
    next(err);
  }
});

// ------------------------------------------------------------------- delete
router.post('/:id(\\d+)/delete', async (req, res, next) => {
  try {
    const payment = await one('SELECT id FROM employee_additional_payments WHERE id = ? LIMIT 1', [req.params.id]);
    if (!payment) {
      return next(Object.assign(new Error(req.t('Additional payment not found.')), { status: 404 }));
    }
    await query('DELETE FROM employee_additional_payments WHERE id = ?', [payment.id]);
    req.flash('success', req.t('Additional payment deleted.'));
    return res.redirect(basePath);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
