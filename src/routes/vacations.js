'use strict';

const express = require('express');
const { query, one } = require('../db');
const { todayISO, addDaysISO } = require('../lib/helpers');

const router = express.Router();
const basePath = '/vacations';

function validDate(value) {
  const raw = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === raw ? raw : null;
}

function normalizeMonth(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12) return null;
  return `${year}-${String(month).padStart(2, '0')}`;
}

function currentMonth() {
  return todayISO().slice(0, 7);
}

function shiftMonth(month, offset) {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + offset, 1)).toISOString().slice(0, 7);
}

function monthBounds(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  const from = `${month}-01`;
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return { from, to: addDaysISO(from, days - 1), days };
}

function inclusiveDays(startDate, endDate) {
  return Math.round(
    (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86400000,
  ) + 1;
}

function monthLabel(month, locale) {
  const date = new Date(`${month}-01T00:00:00Z`);
  let label;
  try {
    label = new Intl.DateTimeFormat(locale || 'es-AR', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  } catch (error) {
    label = month;
  }
  return label.charAt(0).toUpperCase() + label.slice(1);
}

async function loadEmployees() {
  return query(
    `SELECT id, employee_no, first_name, last_name, status
       FROM employees
      ORDER BY last_name ASC, first_name ASC`,
  );
}

async function loadVacations(from, to, employeeId = 0) {
  const params = [to, from];
  let filter = '';
  if (employeeId) {
    filter = 'AND v.employee_id = ?';
    params.push(employeeId);
  }
  const rows = await query(
    `SELECT v.id, v.employee_id, v.notes,
            DATE_FORMAT(v.start_date, '%Y-%m-%d') AS start_date,
            DATE_FORMAT(v.end_date, '%Y-%m-%d') AS end_date,
            e.employee_no, e.first_name, e.last_name,
            CONCAT(e.first_name, ' ', e.last_name) AS full_name
       FROM employee_vacations v
       JOIN employees e ON e.id = v.employee_id
      WHERE v.start_date <= ? AND v.end_date >= ? ${filter}
      ORDER BY v.start_date ASC, e.last_name ASC, e.first_name ASC`,
    params,
  );
  return rows.map((row) => ({
    ...row,
    days: inclusiveDays(row.start_date, row.end_date),
  }));
}

function buildCalendar(month, vacations, today = todayISO()) {
  const { from, to } = monthBounds(month);
  const [year, monthNumber] = month.split('-').map(Number);
  const firstWeekday = (new Date(`${from}T00:00:00Z`).getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const cellCount = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  const gridStart = addDaysISO(from, -firstWeekday);
  const days = [];
  for (let index = 0; index < cellCount; index += 1) {
    const date = addDaysISO(gridStart, index);
    const dayVacations = vacations.filter((vacation) => (
      vacation.start_date <= date && vacation.end_date >= date
    ));
    days.push({
      date,
      day: Number(date.slice(8, 10)),
      weekday: index % 7,
      inMonth: date >= from && date <= to,
      isToday: date === today,
      vacations: dayVacations,
    });
  }
  return { days, weeks: days.length / 7, from, to };
}

function parseEmployeeFilter(value) {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

async function validateVacation(values, req, existingId = 0) {
  const errors = {};
  const employeeId = Number.parseInt(values.employee_id, 10) || 0;
  if (!employeeId) {
    errors.employee_id = req.t('Select an employee.');
  } else {
    const employee = await one('SELECT id FROM employees WHERE id = ? LIMIT 1', [employeeId]);
    if (!employee) errors.employee_id = req.t('Select a valid employee.');
  }

  const startDate = validDate(values.start_date);
  const endDate = validDate(values.end_date);
  if (!startDate) errors.start_date = req.t('Enter a valid start date.');
  if (!endDate) errors.end_date = req.t('Enter a valid end date.');
  if (startDate && endDate && endDate < startDate) {
    errors.end_date = req.t('End date cannot be before start date.');
  }

  if (employeeId && startDate && endDate && endDate >= startDate && !Object.keys(errors).length) {
    const overlapping = await one(
      `SELECT id
         FROM employee_vacations
        WHERE employee_id = ?
          AND start_date <= ?
          AND end_date >= ?
          ${existingId ? 'AND id <> ?' : ''}
        LIMIT 1`,
      existingId ? [employeeId, endDate, startDate, existingId] : [employeeId, endDate, startDate],
    );
    if (overlapping) {
      errors.end_date = req.t('This employee already has a vacation overlapping those dates.');
    }
  }

  return {
    errors,
    normalized: {
      employee_id: employeeId || null,
      start_date: startDate,
      end_date: endDate,
      notes: String(values.notes || '').trim().slice(0, 500) || null,
    },
  };
}

function valuesFromBody(body = {}) {
  return {
    employee_id: body.employee_id ? String(body.employee_id) : '',
    start_date: String(body.start_date || '').trim().slice(0, 10),
    end_date: String(body.end_date || '').trim().slice(0, 10),
    notes: String(body.notes || '').trim().slice(0, 500),
  };
}

async function renderCalendarPage(req, res, status = 200, options = {}) {
  const month = normalizeMonth(options.month)
    || normalizeMonth(req.query.month)
    || normalizeMonth(req.body && req.body.return_month)
    || currentMonth();
  const employeeFilterId = options.employeeFilterId !== undefined
    ? parseEmployeeFilter(options.employeeFilterId)
    : parseEmployeeFilter(req.query.employee_id);
  const { from, to } = monthBounds(month);
  const [employees, vacations] = await Promise.all([
    loadEmployees(),
    loadVacations(from, to, employeeFilterId),
  ]);
  const calendar = buildCalendar(month, vacations);
  const nowMonth = currentMonth();
  const form = options.form || {
    employee_id: employeeFilterId ? String(employeeFilterId) : '',
    start_date: todayISO(),
    end_date: todayISO(),
    notes: '',
  };
  const queryForMonth = (targetMonth) => {
    const params = new URLSearchParams({ month: targetMonth });
    if (employeeFilterId) params.set('employee_id', String(employeeFilterId));
    return `${basePath}?${params.toString()}`;
  };

  return res.status(status).render('vacations/index', {
    title: req.t('Vacations'),
    active: 'vacations',
    breadcrumbs: [
      { label: req.t('Contacts') },
      { label: req.t('Vacations') },
    ],
    month,
    monthLabel: monthLabel(month, req.locale),
    currentMonth: nowMonth,
    prevMonth: shiftMonth(month, -1),
    nextMonth: shiftMonth(month, 1),
    prevUrl: queryForMonth(shiftMonth(month, -1)),
    nextUrl: queryForMonth(shiftMonth(month, 1)),
    currentUrl: queryForMonth(nowMonth),
    calendar,
    vacations,
    employees,
    employeeFilterId,
    form,
    errors: options.errors || {},
    weekdayLabels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((key) => req.t(key)),
  });
}

router.get('/', async (req, res, next) => {
  try {
    return await renderCalendarPage(req, res);
  } catch (err) {
    return next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const values = valuesFromBody(req.body);
    const { errors, normalized } = await validateVacation(values, req);
    if (Object.keys(errors).length) {
      const returnMonth = normalizeMonth(req.body.return_month)
        || (validDate(values.start_date) || '').slice(0, 7)
        || currentMonth();
      return await renderCalendarPage(req, res, 422, {
        month: returnMonth,
        employeeFilterId: parseEmployeeFilter(req.body.return_employee_id),
        form: values,
        errors,
      });
    }
    await query(
      `INSERT INTO employee_vacations (employee_id, start_date, end_date, notes, created_by)
       VALUES (?, ?, ?, ?, ?)`,
      [normalized.employee_id, normalized.start_date, normalized.end_date, normalized.notes, req.session.user.id],
    );
    req.flash('success', req.t('Vacation saved.'));
    return res.redirect(`${basePath}?month=${normalized.start_date.slice(0, 7)}`);
  } catch (err) {
    return next(err);
  }
});

router.get('/:id(\\d+)/edit', async (req, res, next) => {
  try {
    const vacation = await one(
      `SELECT v.id, v.employee_id, v.notes,
              DATE_FORMAT(v.start_date, '%Y-%m-%d') AS start_date,
              DATE_FORMAT(v.end_date, '%Y-%m-%d') AS end_date
         FROM employee_vacations v
        WHERE v.id = ? LIMIT 1`,
      [req.params.id],
    );
    if (!vacation) {
      return next(Object.assign(new Error(req.t('Vacation not found.')), { status: 404 }));
    }
    const employees = await loadEmployees();
    const month = normalizeMonth(req.query.month) || vacation.start_date.slice(0, 7);
    return res.render('vacations/form', {
      title: req.t('Edit vacation'),
      active: 'vacations',
      breadcrumbs: [
        { label: req.t('Contacts') },
        { label: req.t('Vacations'), href: `${basePath}?month=${month}` },
        { label: req.t('Edit vacation') },
      ],
      mode: 'edit',
      action: `${basePath}/${vacation.id}`,
      cancelUrl: `${basePath}?month=${month}`,
      row: vacation,
      employees,
      errors: {},
      returnMonth: month,
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id(\\d+)', async (req, res, next) => {
  try {
    const existing = await one('SELECT id FROM employee_vacations WHERE id = ? LIMIT 1', [req.params.id]);
    if (!existing) {
      return next(Object.assign(new Error(req.t('Vacation not found.')), { status: 404 }));
    }
    const values = valuesFromBody(req.body);
    const { errors, normalized } = await validateVacation(values, req, existing.id);
    const returnMonth = normalizeMonth(req.body.return_month) || currentMonth();
    if (Object.keys(errors).length) {
      const employees = await loadEmployees();
      return res.status(422).render('vacations/form', {
        title: req.t('Edit vacation'),
        active: 'vacations',
        breadcrumbs: [
          { label: req.t('Contacts') },
          { label: req.t('Vacations'), href: `${basePath}?month=${returnMonth}` },
          { label: req.t('Edit vacation') },
        ],
        mode: 'edit',
        action: `${basePath}/${existing.id}`,
        cancelUrl: `${basePath}?month=${returnMonth}`,
        row: { ...values, id: existing.id },
        employees,
        errors,
        returnMonth,
      });
    }
    await query(
      `UPDATE employee_vacations
          SET employee_id = ?, start_date = ?, end_date = ?, notes = ?
        WHERE id = ?`,
      [normalized.employee_id, normalized.start_date, normalized.end_date, normalized.notes, existing.id],
    );
    req.flash('success', req.t('Vacation updated.'));
    return res.redirect(`${basePath}?month=${normalized.start_date.slice(0, 7)}`);
  } catch (err) {
    return next(err);
  }
});

router.post('/:id(\\d+)/delete', async (req, res, next) => {
  try {
    const vacation = await one(
      `SELECT id, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date
         FROM employee_vacations
        WHERE id = ? LIMIT 1`,
      [req.params.id],
    );
    if (!vacation) {
      return next(Object.assign(new Error(req.t('Vacation not found.')), { status: 404 }));
    }
    await query('DELETE FROM employee_vacations WHERE id = ?', [vacation.id]);
    req.flash('success', req.t('Vacation deleted.'));
    const month = normalizeMonth(req.query.month) || vacation.start_date.slice(0, 7);
    return res.redirect(`${basePath}?month=${month}`);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
module.exports.buildCalendar = buildCalendar;
module.exports.monthBounds = monthBounds;
module.exports.inclusiveDays = inclusiveDays;
module.exports.validateVacation = validateVacation;
