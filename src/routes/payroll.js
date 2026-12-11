'use strict';

const express = require('express');
const { query, one, withTransaction } = require('../db');
const { todayISO, monthBounds, formatMoney, toNumber } = require('../lib/helpers');
const { nextNumber } = require('../lib/sequences');

const router = express.Router();
const basePath = '/payroll/contractors';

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

async function loadContractors(includeIds = []) {
  const ids = [...new Set(includeIds.map((id) => Number(id)).filter((id) => id > 0))];
  const includeSql = ids.length ? ` OR id IN (${ids.map(() => '?').join(',')})` : '';
  return query(
    `SELECT id, employee_no, first_name, last_name, dni, cuil, status, worker_type, contract_end_date
       FROM employees
      WHERE worker_type = 'contractor'${includeSql}
      ORDER BY status = 'inactive', last_name, first_name`,
    ids,
  );
}

async function loadPayroll(id) {
  return one(
    `SELECT p.*, u.name AS created_by_name
       FROM contractor_payrolls p
       LEFT JOIN users u ON u.id = p.created_by
      WHERE p.id = ? LIMIT 1`,
    [id],
  );
}

async function loadPayrollItems(id) {
  return query(
    `SELECT i.*, e.employee_no, e.first_name, e.last_name, e.dni, e.cuil,
            e.status AS employee_status, e.contract_end_date
       FROM contractor_payroll_items i
       JOIN employees e ON e.id = i.employee_id
      WHERE i.payroll_id = ?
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

function parseSettlement(body, contractors, req) {
  const errors = {};
  const payrollDate = validDate(body.payroll_date);
  if (!payrollDate) errors.payroll_date = req.t('Enter a valid date.');
  const notes = String(body.notes || '').trim().slice(0, 500);
  const lines = {};
  const selectedLines = [];

  for (const contractor of contractors) {
    const key = String(contractor.id);
    const selected = body[`employee_id_${key}`] !== undefined;
    const amountRaw = body[`amount_${key}`];
    const conceptRaw = body[`concept_${key}`];
    const amount = round2(toNumber(amountRaw, 0));
    const concept = String(conceptRaw || '').trim().slice(0, 255) || req.t('Professional fees');
    lines[key] = {
      selected,
      amount: amountRaw === undefined ? '' : amountRaw,
      concept: conceptRaw === undefined ? '' : conceptRaw,
    };
    if (!selected) continue;
    if (!Number.isFinite(amount) || amount <= 0) {
      errors.lines = req.t('Enter an amount greater than zero for every selected contractor.');
      continue;
    }
    selectedLines.push({
      employee_id: Number(contractor.id),
      amount,
      concept,
    });
  }

  if (!selectedLines.length && !errors.lines) {
    errors.lines = req.t('Select at least one contractor.');
  }

  return {
    payrollDate,
    notes,
    lines,
    selectedLines,
    errors,
  };
}

function renderForm(req, res, {
  status = 200,
  mode = 'create',
  payroll = null,
  contractors = [],
  lines = {},
  form = null,
  errors = {},
} = {}) {
  const selectedCount = Object.values(lines).filter((line) => line.selected).length;
  return res.status(status).render('payroll/contractors/form', {
    title: mode === 'edit' ? req.t('Edit contractor settlement') : req.t('New contractor settlement'),
    active: 'contractor-payroll',
    breadcrumbs: [
      { label: req.t('Contractor payroll'), href: basePath },
      { label: mode === 'edit' ? req.t('Edit contractor settlement') : req.t('New contractor settlement') },
    ],
    mode,
    action: mode === 'edit' ? `${basePath}/${payroll.id}` : basePath,
    payroll,
    contractors,
    lines,
    form: form || { payroll_date: todayISO(), notes: '' },
    errors,
    selectedCount,
    money: moneyFor(req, res),
  });
}

async function saveSettlement({ id = null, payrollNo = null, payrollDate, notes, userId, lines }) {
  const total = round2(lines.reduce((sum, line) => sum + line.amount, 0));
  return withTransaction(async (conn) => {
    let payrollId = id;
    if (!payrollId) {
      const [result] = await conn.query(
        `INSERT INTO contractor_payrolls
           (payroll_no, payroll_date, notes, total_amount, created_by)
         VALUES (?, ?, ?, ?, ?)`,
        [payrollNo, payrollDate, notes || null, total, userId || null],
      );
      payrollId = result.insertId;
    } else {
      await conn.query(
        `UPDATE contractor_payrolls
            SET payroll_date = ?, notes = ?, total_amount = ?
          WHERE id = ?`,
        [payrollDate, notes || null, total, payrollId],
      );
      await conn.query('DELETE FROM contractor_payroll_items WHERE payroll_id = ?', [payrollId]);
    }

    if (lines.length) {
      await conn.query(
        `INSERT INTO contractor_payroll_items
           (payroll_id, employee_id, amount, concept, sort_order)
         VALUES ?`,
        [
          lines.map((line, index) => [
            payrollId,
            line.employee_id,
            line.amount,
            line.concept,
            index,
          ]),
        ],
      );
    }
    return payrollId;
  });
}

// ------------------------------------------------------------------- index
router.get('/', async (req, res, next) => {
  try {
    const range = resolveRange(req);
    const rows = await query(
      `SELECT p.*, u.name AS created_by_name,
              (SELECT COUNT(*) FROM contractor_payroll_items i WHERE i.payroll_id = p.id) AS item_count
         FROM contractor_payrolls p
         LEFT JOIN users u ON u.id = p.created_by
        WHERE p.payroll_date BETWEEN ? AND ?
        ORDER BY p.payroll_date DESC, p.id DESC`,
      [range.from, range.to],
    );
    const periodTotal = round2(rows.reduce((sum, row) => sum + Number(row.total_amount || 0), 0));
    return res.render('payroll/contractors/index', {
      title: req.t('Contractor payroll'),
      active: 'contractor-payroll',
      breadcrumbs: [{ label: req.t('Contractor payroll') }],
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
    const contractors = await loadContractors();
    return renderForm(req, res, { mode: 'create', contractors });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const contractors = await loadContractors();
    const parsed = parseSettlement(req.body, contractors, req);
    if (Object.keys(parsed.errors).length) {
      return renderForm(req, res, {
        status: 422,
        mode: 'create',
        contractors,
        lines: parsed.lines,
        form: { payroll_date: req.body.payroll_date || '', notes: req.body.notes || '' },
        errors: parsed.errors,
      });
    }
    const payrollNo = await nextNumber({
      prefix: 'LIQ',
      table: 'contractor_payrolls',
      column: 'payroll_no',
      year: false,
      pad: 4,
    });
    const payrollId = await saveSettlement({
      payrollNo,
      payrollDate: parsed.payrollDate,
      notes: parsed.notes,
      userId: req.session.user.id,
      lines: parsed.selectedLines,
    });
    req.flash('success', req.t('Contractor settlement created.'));
    return res.redirect(`${basePath}/${payrollId}`);
  } catch (err) {
    next(err);
  }
});

// -------------------------------------------------------------------- edit
router.get('/:id(\\d+)/edit', async (req, res, next) => {
  try {
    const payroll = await loadPayroll(req.params.id);
    if (!payroll) {
      return next(Object.assign(new Error(req.t('Contractor settlement not found.')), { status: 404 }));
    }
    const items = await loadPayrollItems(payroll.id);
    const contractors = await loadContractors(items.map((item) => item.employee_id));
    return renderForm(req, res, {
      mode: 'edit',
      payroll,
      contractors,
      lines: linesFromItems(items),
      form: { payroll_date: payroll.payroll_date, notes: payroll.notes || '' },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)', async (req, res, next) => {
  try {
    const payroll = await loadPayroll(req.params.id);
    if (!payroll) {
      return next(Object.assign(new Error(req.t('Contractor settlement not found.')), { status: 404 }));
    }
    const existingItems = await loadPayrollItems(payroll.id);
    const contractors = await loadContractors(existingItems.map((item) => item.employee_id));
    const parsed = parseSettlement(req.body, contractors, req);
    if (Object.keys(parsed.errors).length) {
      return renderForm(req, res, {
        status: 422,
        mode: 'edit',
        payroll,
        contractors,
        lines: parsed.lines,
        form: { payroll_date: req.body.payroll_date || '', notes: req.body.notes || '' },
        errors: parsed.errors,
      });
    }
    await saveSettlement({
      id: payroll.id,
      payrollDate: parsed.payrollDate,
      notes: parsed.notes,
      lines: parsed.selectedLines,
    });
    req.flash('success', req.t('Contractor settlement updated.'));
    return res.redirect(`${basePath}/${payroll.id}`);
  } catch (err) {
    next(err);
  }
});

// -------------------------------------------------------------------- show
router.get('/:id(\\d+)/print', async (req, res, next) => {
  try {
    const payroll = await loadPayroll(req.params.id);
    if (!payroll) {
      return next(Object.assign(new Error(req.t('Contractor settlement not found.')), { status: 404 }));
    }
    const items = await loadPayrollItems(payroll.id);
    return res.render('payroll/contractors/print', {
      title: `${req.t('Contractor settlement')} ${payroll.payroll_no}`,
      payroll,
      items,
      money: moneyFor(req, res),
      locale: req.locale,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id(\\d+)', async (req, res, next) => {
  try {
    const payroll = await loadPayroll(req.params.id);
    if (!payroll) {
      return next(Object.assign(new Error(req.t('Contractor settlement not found.')), { status: 404 }));
    }
    const items = await loadPayrollItems(payroll.id);
    return res.render('payroll/contractors/show', {
      title: `${req.t('Contractor settlement')} ${payroll.payroll_no}`,
      active: 'contractor-payroll',
      breadcrumbs: [
        { label: req.t('Contractor payroll'), href: basePath },
        { label: payroll.payroll_no },
      ],
      payroll,
      items,
      money: moneyFor(req, res),
    });
  } catch (err) {
    next(err);
  }
});

// ------------------------------------------------------------------ delete
router.post('/:id(\\d+)/delete', async (req, res, next) => {
  try {
    const payroll = await one('SELECT id FROM contractor_payrolls WHERE id = ? LIMIT 1', [req.params.id]);
    if (!payroll) {
      return next(Object.assign(new Error(req.t('Contractor settlement not found.')), { status: 404 }));
    }
    await query('DELETE FROM contractor_payrolls WHERE id = ?', [payroll.id]);
    req.flash('success', req.t('Contractor settlement deleted.'));
    return res.redirect(basePath);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
