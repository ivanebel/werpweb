'use strict';

const { query, one, getPool, withTransaction } = require('../db');
const { todayISO } = require('./helpers');

const AREAS = [
  { value: 'production', label: 'Production', labelKey: 'Task area production' },
  { value: 'pos', label: 'Point of sale', labelKey: 'Task area pos' },
  { value: 'warehouse', label: 'Warehouse', labelKey: 'Task area warehouse' },
  { value: 'quality', label: 'Quality', labelKey: 'Task area quality' },
  { value: 'maintenance', label: 'Maintenance', labelKey: 'Task area maintenance' },
  { value: 'systems', label: 'Systems', labelKey: 'Task area systems' },
  { value: 'safety', label: 'Safety', labelKey: 'Task area safety' },
  { value: 'administration', label: 'Administration', labelKey: 'Task area administration' },
  { value: 'other', label: 'Other', labelKey: 'Task area other' },
];

const PRIORITIES = [
  { value: 'low', label: 'Low', labelKey: 'Task priority low', tone: 'gray' },
  { value: 'medium', label: 'Medium', labelKey: 'Task priority medium', tone: 'info' },
  { value: 'high', label: 'High', labelKey: 'Task priority high', tone: 'error' },
];

const RECURRENCE_UNITS = [
  { value: 'none', label: 'One-time', labelKey: 'Task recurrence one-time' },
  { value: 'day', label: 'Day', labelKey: 'Task recurrence day' },
  { value: 'week', label: 'Week', labelKey: 'Task recurrence week' },
  { value: 'month', label: 'Month', labelKey: 'Task recurrence month' },
  { value: 'year', label: 'Year', labelKey: 'Task recurrence year' },
];

const TASK_STATUSES = [
  { value: 'active', label: 'Active', labelKey: 'Task status active', tone: 'success' },
  { value: 'inactive', label: 'Inactive', labelKey: 'Task status inactive', tone: 'gray' },
];

const OCCURRENCE_STATUSES = [
  { value: 'pending', label: 'Pending', labelKey: 'Task occurrence pending', tone: 'warning' },
  { value: 'completed', label: 'Completed', labelKey: 'Task occurrence completed', tone: 'success' },
];

const AREA_VALUES = new Set(AREAS.map((item) => item.value));
const PRIORITY_VALUES = new Set(PRIORITIES.map((item) => item.value));
const RECURRENCE_VALUES = new Set(RECURRENCE_UNITS.map((item) => item.value));
const TASK_STATUS_VALUES = new Set(TASK_STATUSES.map((item) => item.value));
const OCCURRENCE_STATUS_VALUES = new Set(OCCURRENCE_STATUSES.map((item) => item.value));
const WEEKDAY_KEYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
// Materialize occurrences far enough ahead to show an upcoming agenda while
// keeping the task_occurrences table small for daily tasks.
const HORIZON_DAYS = 30;

function validDate(value) {
  const raw = String(value || '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(new Date(`${raw}T00:00:00Z`).getTime());
}

function parseDateInput(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const date = `${iso[1]}-${iso[2]}-${iso[3]}`;
    return validDate(date) ? date : null;
  }
  const dayFirst = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dayFirst) {
    const date = `${dayFirst[3]}-${dayFirst[2].padStart(2, '0')}-${dayFirst[1].padStart(2, '0')}`;
    return validDate(date) ? date : null;
  }
  return null;
}

function utcDate(iso) {
  return new Date(`${iso}T00:00:00Z`);
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

function addDaysISO(iso, days) {
  const date = utcDate(iso);
  date.setUTCDate(date.getUTCDate() + Number(days));
  return isoDate(date);
}

function addMonthsClamped(iso, months) {
  const [year, month, day] = iso.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + Number(months), 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return isoDate(target);
}

function weekdayOf(iso) {
  const day = utcDate(iso).getUTCDay();
  return day === 0 ? 7 : day;
}

function nextWeekdayOnOrAfter(iso, weekday) {
  const target = Number(weekday);
  if (!Number.isInteger(target) || target < 1 || target > 7) return iso;
  const current = weekdayOf(iso);
  return addDaysISO(iso, (target - current + 7) % 7);
}

function positiveIntOrNull(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function weekdayName(value, t = (key) => key) {
  const index = Number(value);
  return WEEKDAY_KEYS[index - 1] ? t(WEEKDAY_KEYS[index - 1]) : '';
}

function normalizeTaskInput(body = {}) {
  const recurrenceUnit = RECURRENCE_VALUES.has(body.recurrence_unit) ? body.recurrence_unit : 'none';
  const interval = Math.min(365, Math.max(1, Number.parseInt(body.recurrence_interval, 10) || 1));
  const requestedWeekday = recurrenceUnit === 'week' && positiveIntOrNull(body.weekday)
    ? Math.min(7, Math.max(1, Number.parseInt(body.weekday, 10)))
    : null;
  let startDate = parseDateInput(body.start_date) || '';
  const endDate = parseDateInput(body.end_date) || '';
  if (startDate && recurrenceUnit === 'week' && requestedWeekday) {
    startDate = nextWeekdayOnOrAfter(startDate, requestedWeekday);
  }
  return {
    title: String(body.title || '').trim().slice(0, 180),
    description: String(body.description || '').trim(),
    area: AREA_VALUES.has(body.area) ? body.area : 'other',
    priority: PRIORITY_VALUES.has(body.priority) ? body.priority : 'medium',
    recurrence_unit: recurrenceUnit,
    recurrence_interval: recurrenceUnit === 'none' ? 1 : interval,
    weekday: recurrenceUnit === 'week'
      ? (requestedWeekday || (startDate ? weekdayOf(startDate) : null))
      : null,
    start_date: startDate,
    end_date: recurrenceUnit === 'none' ? null : (endDate || null),
    assigned_to: positiveIntOrNull(body.assigned_to),
    assigned_employee_id: positiveIntOrNull(body.assigned_employee_id),
    status: TASK_STATUS_VALUES.has(body.status) ? body.status : 'active',
  };
}

function validateTaskInput(values, t = (key) => key) {
  const errors = {};
  if (!values.title) errors.title = t('Title is required.');
  if (!values.start_date) errors.start_date = t('Select a valid start date.');
  if (values.end_date && values.start_date && values.end_date < values.start_date) {
    errors.end_date = t('The end date must be on or after the start date.');
  }
  if (values.recurrence_unit !== 'none') {
    if (!Number.isInteger(values.recurrence_interval) || values.recurrence_interval < 1) {
      errors.recurrence_interval = t('Enter a recurrence interval of at least 1.');
    }
  }
  if (values.recurrence_unit === 'week' && (!values.weekday || values.weekday < 1 || values.weekday > 7)) {
    errors.weekday = t('Select the weekday for a weekly task.');
  }
  return errors;
}

function recurrenceLabel(task, t = (key) => key) {
  const unit = String(task.recurrence_unit || 'none');
  const interval = Math.max(1, Number(task.recurrence_interval) || 1);
  if (unit === 'none') return t('One-time');
  if (unit === 'day') {
    return interval === 1 ? t('Every day') : t('Every {count} days', { count: interval });
  }
  if (unit === 'week') {
    const day = weekdayName(task.weekday || weekdayOf(task.start_date), t);
    return interval === 1
      ? t('Every week on {weekday}', { weekday: day })
      : t('Every {count} weeks on {weekday}', { count: interval, weekday: day });
  }
  if (unit === 'month') {
    const day = Number(String(task.start_date || '').slice(8, 10)) || 1;
    return interval === 1
      ? t('Every month on day {day}', { day })
      : t('Every {count} months on day {day}', { count: interval, day });
  }
  return interval === 1 ? t('Every year') : t('Every {count} years', { count: interval });
}

/**
 * Every due date generated by a task definition up to `until`.
 *
 * One-time tasks always return their single start date, even when it is in the
 * future. Recurring tasks only return dates inside the window so callers can
 * materialise occurrences incrementally.
 */
function occurrenceDates(task, until = todayISO(), limit = 2000) {
  const start = validDate(task.start_date) ? String(task.start_date).slice(0, 10) : null;
  if (!start) return [];
  const unit = RECURRENCE_VALUES.has(task.recurrence_unit) ? task.recurrence_unit : 'none';
  if (unit === 'none') return [start];
  if (start > until) return [];
  const interval = Math.max(1, Number(task.recurrence_interval) || 1);
  const end = validDate(task.end_date) ? String(task.end_date).slice(0, 10) : null;
  const dates = [];
  for (let index = 0; index < limit; index += 1) {
    let date;
    if (unit === 'day') date = addDaysISO(start, index * interval);
    else if (unit === 'week') date = addDaysISO(start, index * 7 * interval);
    else if (unit === 'year') date = addMonthsClamped(start, index * 12 * interval);
    else date = addMonthsClamped(start, index * interval);
    if (date > until) break;
    if (end && date > end) break;
    dates.push(date);
  }
  return dates;
}

function localizedTaskMeta(t, locale = 'en-US') {
  const spanish = String(locale || '').toLowerCase().startsWith('es');
  const map = (items) => Object.fromEntries(items.map((item) => [
    item.value,
    { ...item, label: spanish ? t(item.labelKey) : item.label },
  ]));
  return {
    area: map(AREAS),
    priority: map(PRIORITIES),
    recurrence: map(RECURRENCE_UNITS),
    taskStatus: map(TASK_STATUSES),
    occurrenceStatus: map(OCCURRENCE_STATUSES),
  };
}

async function ensureTaskOccurrences(executor, task, { until = todayISO() } = {}) {
  const dates = occurrenceDates(task, until);
  if (!dates.length) return 0;
  const values = dates.map((date) => [
    task.id,
    date,
    task.assigned_to || null,
    task.assigned_employee_id || null,
  ]);
  await executor.query(
    `INSERT IGNORE INTO task_occurrences
       (task_id, due_date, assigned_to, assigned_employee_id)
     VALUES ?`,
    [values],
  );
  return dates.length;
}

async function ensureAllTaskOccurrences(until = addDaysISO(todayISO(), HORIZON_DAYS)) {
  const tasks = await query("SELECT * FROM tasks WHERE status = 'active'");
  const pool = getPool();
  let created = 0;
  for (const task of tasks) {
    created += await ensureTaskOccurrences(pool, task, { until });
  }
  return created;
}

async function createTask({ values, userId = null }) {
  return withTransaction(async (conn) => {
    const [result] = await conn.query(
      `INSERT INTO tasks
         (title, description, area, priority, recurrence_unit, recurrence_interval, weekday,
          start_date, end_date, assigned_to, assigned_employee_id, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        values.title,
        values.description || null,
        values.area,
        values.priority,
        values.recurrence_unit,
        values.recurrence_interval,
        values.weekday,
        values.start_date,
        values.end_date,
        values.assigned_to,
        values.assigned_employee_id,
        values.status,
        userId,
      ],
    );
    const [rows] = await conn.query('SELECT * FROM tasks WHERE id = ?', [result.insertId]);
    const task = rows[0];
    if (task && task.status === 'active') {
      await ensureTaskOccurrences(conn, task, { until: addDaysISO(todayISO(), HORIZON_DAYS) });
    }
    return { id: Number(result.insertId) };
  });
}

async function updateTask({ id, values }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM tasks WHERE id = ? FOR UPDATE', [id]);
    const current = rows[0];
    if (!current) throw Object.assign(new Error('Task not found.'), { status: 404 });

    const recurrenceChanged = current.recurrence_unit !== values.recurrence_unit
      || Number(current.recurrence_interval) !== Number(values.recurrence_interval)
      || Number(current.weekday || 0) !== Number(values.weekday || 0)
      || String(current.start_date).slice(0, 10) !== String(values.start_date || '')
      || String(current.end_date || '').slice(0, 10) !== String(values.end_date || '');
    const assignmentChanged = Number(current.assigned_to || 0) !== Number(values.assigned_to || 0)
      || Number(current.assigned_employee_id || 0) !== Number(values.assigned_employee_id || 0);

    await conn.query(
      `UPDATE tasks
          SET title = ?, description = ?, area = ?, priority = ?, recurrence_unit = ?,
              recurrence_interval = ?, weekday = ?, start_date = ?, end_date = ?,
              assigned_to = ?, assigned_employee_id = ?, status = ?
        WHERE id = ?`,
      [
        values.title,
        values.description || null,
        values.area,
        values.priority,
        values.recurrence_unit,
        values.recurrence_interval,
        values.weekday,
        values.start_date,
        values.end_date,
        values.assigned_to,
        values.assigned_employee_id,
        values.status,
        id,
      ],
    );

    if (values.status === 'inactive') {
      // Inactive definitions should not keep clutter in the pending agenda.
      await conn.query("DELETE FROM task_occurrences WHERE task_id = ? AND status = 'pending'", [id]);
    } else if (recurrenceChanged) {
      // Completed history is preserved; pending dates are rebuilt from the new rule.
      await conn.query("DELETE FROM task_occurrences WHERE task_id = ? AND status = 'pending'", [id]);
    } else if (assignmentChanged) {
      await conn.query(
        `UPDATE task_occurrences
            SET assigned_to = ?, assigned_employee_id = ?
          WHERE task_id = ? AND status = 'pending'`,
        [values.assigned_to, values.assigned_employee_id, id],
      );
    }

    if (values.status === 'active') {
      const [updatedRows] = await conn.query('SELECT * FROM tasks WHERE id = ?', [id]);
      if (updatedRows[0]) {
        await ensureTaskOccurrences(conn, updatedRows[0], { until: addDaysISO(todayISO(), HORIZON_DAYS) });
      }
    }
    const [finalRows] = await conn.query('SELECT * FROM tasks WHERE id = ?', [id]);
    return finalRows[0];
  });
}

async function setTaskStatus(id, status) {
  if (!TASK_STATUS_VALUES.has(status)) {
    throw Object.assign(new Error('Invalid task status.'), { status: 422 });
  }
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM tasks WHERE id = ? FOR UPDATE', [id]);
    const task = rows[0];
    if (!task) throw Object.assign(new Error('Task not found.'), { status: 404 });
    await conn.query('UPDATE tasks SET status = ? WHERE id = ?', [status, id]);
    if (status === 'inactive') {
      await conn.query("DELETE FROM task_occurrences WHERE task_id = ? AND status = 'pending'", [id]);
    } else {
      await ensureTaskOccurrences(conn, { ...task, status }, { until: addDaysISO(todayISO(), HORIZON_DAYS) });
    }
    return { ...task, status };
  });
}

async function deleteTask(id) {
  await query('DELETE FROM tasks WHERE id = ?', [id]);
}

async function completeOccurrence({ id, userId = null, employeeId = null, notes = null }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM task_occurrences WHERE id = ? FOR UPDATE', [id]);
    const occurrence = rows[0];
    if (!occurrence) throw Object.assign(new Error('Task occurrence not found.'), { status: 404 });
    if (occurrence.status !== 'pending') {
      throw Object.assign(new Error('This task occurrence is already completed.'), { status: 422 });
    }
    await conn.query(
      `UPDATE task_occurrences
          SET status = 'completed', completed_at = NOW(), completed_by = ?,
              completed_by_employee_id = ?, completion_notes = ?
        WHERE id = ?`,
      [
        userId,
        employeeId,
        String(notes || '').trim().slice(0, 5000) || null,
        id,
      ],
    );
    const [taskRows] = await conn.query('SELECT * FROM tasks WHERE id = ?', [occurrence.task_id]);
    const task = taskRows[0];
    if (task && task.status === 'active') {
      await ensureTaskOccurrences(conn, task, { until: addDaysISO(todayISO(), HORIZON_DAYS) });
    }
    return { ...occurrence, status: 'completed' };
  });
}

async function reopenOccurrence(id) {
  const occurrence = await one('SELECT * FROM task_occurrences WHERE id = ? LIMIT 1', [id]);
  if (!occurrence) throw Object.assign(new Error('Task occurrence not found.'), { status: 404 });
  await query(
    `UPDATE task_occurrences
        SET status = 'pending', completed_at = NULL, completed_by = NULL,
            completed_by_employee_id = NULL, completion_notes = NULL
      WHERE id = ?`,
    [id],
  );
  return { ...occurrence, status: 'pending' };
}

async function loadTask(id) {
  return one(
    `SELECT t.*, u.name AS assigned_name,
            e.first_name AS assigned_employee_first, e.last_name AS assigned_employee_last,
            e.employee_no AS assigned_employee_no,
            cb.name AS created_by_name,
            (SELECT MIN(due_date) FROM task_occurrences WHERE task_id = t.id AND status = 'pending') AS next_due,
            (SELECT MAX(completed_at) FROM task_occurrences WHERE task_id = t.id AND status = 'completed') AS last_completed,
            (SELECT COUNT(*) FROM task_occurrences WHERE task_id = t.id AND status = 'pending') AS pending_count,
            (SELECT COUNT(*) FROM task_occurrences WHERE task_id = t.id AND status = 'completed') AS completed_count
       FROM tasks t
       LEFT JOIN users u ON u.id = t.assigned_to
       LEFT JOIN employees e ON e.id = t.assigned_employee_id
       LEFT JOIN users cb ON cb.id = t.created_by
      WHERE t.id = ? LIMIT 1`,
    [id],
  );
}

async function loadOccurrence(id) {
  return one(
    `SELECT o.*, t.title, t.description, t.area, t.priority, t.recurrence_unit,
            t.recurrence_interval, t.weekday, t.start_date, t.end_date,
            u.name AS assigned_name,
            e.first_name AS assigned_employee_first, e.last_name AS assigned_employee_last,
            cu.name AS completed_by_name
       FROM task_occurrences o
       JOIN tasks t ON t.id = o.task_id
       LEFT JOIN users u ON u.id = o.assigned_to
       LEFT JOIN employees e ON e.id = o.assigned_employee_id
       LEFT JOIN users cu ON cu.id = o.completed_by
      WHERE o.id = ? LIMIT 1`,
    [id],
  );
}

module.exports = {
  AREAS,
  PRIORITIES,
  RECURRENCE_UNITS,
  TASK_STATUSES,
  OCCURRENCE_STATUSES,
  AREA_VALUES,
  PRIORITY_VALUES,
  RECURRENCE_VALUES,
  TASK_STATUS_VALUES,
  OCCURRENCE_STATUS_VALUES,
  WEEKDAY_KEYS,
  validDate,
  parseDateInput,
  addDaysISO,
  addMonthsClamped,
  weekdayOf,
  nextWeekdayOnOrAfter,
  weekdayName,
  normalizeTaskInput,
  validateTaskInput,
  recurrenceLabel,
  occurrenceDates,
  localizedTaskMeta,
  ensureTaskOccurrences,
  ensureAllTaskOccurrences,
  createTask,
  updateTask,
  setTaskStatus,
  deleteTask,
  completeOccurrence,
  reopenOccurrence,
  loadTask,
  loadOccurrence,
};
