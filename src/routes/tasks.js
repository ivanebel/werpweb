'use strict';

const express = require('express');
const { query, one } = require('../db');
const { pagination } = require('../lib/helpers');
const { requireRole } = require('../middleware/web');
const tasks = require('../lib/tasks');
const telegramNotifications = require('../lib/telegram/notifications');

const router = express.Router();
const manageTasks = requireRole('admin', 'manager');

function metaFor(req) {
  return tasks.localizedTaskMeta((key) => req.t(key), req.locale);
}

function emptyTask() {
  return {
    title: '',
    description: '',
    area: 'other',
    priority: 'medium',
    recurrence_unit: 'none',
    recurrence_interval: 1,
    weekday: '',
    start_date: new Date().toISOString().slice(0, 10),
    end_date: '',
    assigned_to: '',
    assigned_employee_id: '',
    status: 'active',
  };
}

async function loadFormOptions() {
  const [users, employees] = await Promise.all([
    query('SELECT id, name, role FROM users WHERE is_active = 1 ORDER BY name'),
    query(
      `SELECT id, employee_no, first_name, last_name
         FROM employees
        WHERE status = 'active'
        ORDER BY last_name, first_name`,
    ),
  ]);
  return { users, employees };
}

function safeReturnTo(value, fallback = '/tasks') {
  const target = String(value || '');
  return target.startsWith('/') && !target.startsWith('//') ? target : fallback;
}

function occurrenceFilters(source = {}) {
  const view = ['open', 'overdue', 'today', 'week', 'upcoming', 'completed', 'all'].includes(source.view)
    ? source.view
    : 'open';
  return {
    view,
    search: String(source.q || '').trim(),
    area: String(source.area || ''),
    priority: String(source.priority || ''),
    assignee: String(source.assignee || ''),
  };
}

function occurrenceWhere(filters, userId) {
  const where = [];
  const params = [];
  const today = 'CURDATE()';
  if (filters.view === 'open') {
    where.push(`o.status = 'pending' AND o.due_date <= DATE_ADD(${today}, INTERVAL 30 DAY)`);
  } else if (filters.view === 'overdue') {
    where.push(`o.status = 'pending' AND o.due_date < ${today}`);
  } else if (filters.view === 'today') {
    where.push(`o.status = 'pending' AND o.due_date = ${today}`);
  } else if (filters.view === 'week') {
    where.push(`o.status = 'pending' AND o.due_date BETWEEN ${today} AND DATE_ADD(${today}, INTERVAL 7 DAY)`);
  } else if (filters.view === 'upcoming') {
    where.push(`o.status = 'pending' AND o.due_date > ${today}`);
  } else if (filters.view === 'completed') {
    where.push("o.status = 'completed'");
  }
  if (filters.search) {
    where.push('(t.title LIKE ? OR t.description LIKE ?)');
    params.push(`%${filters.search}%`, `%${filters.search}%`);
  }
  if (tasks.AREA_VALUES.has(filters.area)) {
    where.push('t.area = ?');
    params.push(filters.area);
  }
  if (tasks.PRIORITY_VALUES.has(filters.priority)) {
    where.push('t.priority = ?');
    params.push(filters.priority);
  }
  if (filters.assignee === 'me') {
    where.push('o.assigned_to = ?');
    params.push(userId);
  } else if (filters.assignee === 'unassigned') {
    where.push('o.assigned_to IS NULL AND o.assigned_employee_id IS NULL');
  } else if (/^\d+$/.test(filters.assignee)) {
    where.push('o.assigned_to = ?');
    params.push(Number(filters.assignee));
  }
  return { where, params };
}

async function occurrenceStats() {
  const row = await one(
    `SELECT
        COALESCE(SUM(status = 'pending' AND due_date < CURDATE()), 0) AS overdue,
        COALESCE(SUM(status = 'pending' AND due_date = CURDATE()), 0) AS due_today,
        COALESCE(SUM(status = 'pending' AND due_date > CURDATE()
                       AND due_date <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)), 0) AS next_week,
        COALESCE(SUM(status = 'pending'), 0) AS pending,
        COALESCE(SUM(status = 'completed'
                       AND completed_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')), 0) AS completed_month
       FROM task_occurrences`,
  );
  return {
    overdue: Number(row.overdue || 0),
    dueToday: Number(row.due_today || 0),
    nextWeek: Number(row.next_week || 0),
    pending: Number(row.pending || 0),
    completedMonth: Number(row.completed_month || 0),
  };
}

async function renderForm(req, res, { status = 200, mode = 'create', row = null, errors = {} } = {}) {
  const options = await loadFormOptions();
  const values = row || emptyTask();
  res.status(status).render('tasks/form', {
    title: mode === 'edit' ? req.t('Edit task') : req.t('New task'),
    active: 'tasks',
    breadcrumbs: [
      { label: req.t('Operations') },
      { label: req.t('Tasks'), href: '/tasks' },
      { label: mode === 'edit' ? req.t('Edit task') : req.t('New task') },
    ],
    mode,
    action: mode === 'edit' ? `/tasks/${values.id}` : '/tasks',
    row: values,
    errors,
    options,
    meta: metaFor(req),
  });
}

// ---------------------------------------------------------------- agenda
router.get('/', async (req, res, next) => {
  try {
    await tasks.ensureAllTaskOccurrences();
    const filters = occurrenceFilters(req.query);
    const { where, params } = occurrenceWhere(filters, req.session.user.id);
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const perPage = 50;

    const countRow = await one(
      `SELECT COUNT(*) AS total
         FROM task_occurrences o
         JOIN tasks t ON t.id = o.task_id
         ${whereSql}`,
      params,
    );
    const total = Number(countRow.total || 0);
    const pag = pagination(total, page, perPage);

    const order = filters.view === 'completed'
      ? 'o.completed_at DESC, o.due_date DESC'
      : "FIELD(t.priority, 'high', 'medium', 'low'), o.due_date ASC, t.title";
    const rows = await query(
      `SELECT o.*, t.title, t.description, t.area, t.priority, t.recurrence_unit,
              t.recurrence_interval, t.weekday, t.start_date,
              u.name AS assigned_name,
              e.first_name AS assigned_employee_first, e.last_name AS assigned_employee_last,
              e.employee_no AS assigned_employee_no,
              cu.name AS completed_by_name
         FROM task_occurrences o
         JOIN tasks t ON t.id = o.task_id
         LEFT JOIN users u ON u.id = o.assigned_to
         LEFT JOIN employees e ON e.id = o.assigned_employee_id
         LEFT JOIN users cu ON cu.id = o.completed_by
         ${whereSql}
        ORDER BY ${order}
        LIMIT ? OFFSET ?`,
      [...params, pag.perPage, (pag.page - 1) * pag.perPage],
    );

    const stats = await occurrenceStats();
    const translate = (key, params) => req.t(key, params);
    rows.forEach((row) => {
      row.recurrence_label = tasks.recurrenceLabel(row, translate);
    });
    res.render('tasks/index', {
      title: req.t('Tasks'),
      active: 'tasks',
      breadcrumbs: [{ label: req.t('Operations') }, { label: req.t('Tasks') }],
      rows,
      stats,
      meta: metaFor(req),
      filters,
      pagination: pag,
      basePath: '/tasks',
      today: new Date().toISOString().slice(0, 10),
    });
  } catch (error) {
    next(error);
  }
});

// ------------------------------------------------------------ definitions
router.get('/definitions', async (req, res, next) => {
  try {
    await tasks.ensureAllTaskOccurrences();
    const search = String(req.query.q || '').trim();
    const status = String(req.query.status || '');
    const area = String(req.query.area || '');
    const where = [];
    const params = [];
    if (search) {
      where.push('(t.title LIKE ? OR t.description LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }
    if (tasks.TASK_STATUS_VALUES.has(status)) {
      where.push('t.status = ?');
      params.push(status);
    }
    if (tasks.AREA_VALUES.has(area)) {
      where.push('t.area = ?');
      params.push(area);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const perPage = 30;
    const countRow = await one(`SELECT COUNT(*) AS total FROM tasks t ${whereSql}`, params);
    const total = Number(countRow.total || 0);
    const pag = pagination(total, page, perPage);
    const rows = await query(
      `SELECT t.*, u.name AS assigned_name,
              e.first_name AS assigned_employee_first, e.last_name AS assigned_employee_last,
              e.employee_no AS assigned_employee_no,
              (SELECT MIN(due_date) FROM task_occurrences WHERE task_id = t.id AND status = 'pending') AS next_due,
              (SELECT MAX(completed_at) FROM task_occurrences WHERE task_id = t.id AND status = 'completed') AS last_completed,
              (SELECT COUNT(*) FROM task_occurrences WHERE task_id = t.id AND status = 'pending') AS pending_count,
              (SELECT COUNT(*) FROM task_occurrences WHERE task_id = t.id AND status = 'completed') AS completed_count
         FROM tasks t
         LEFT JOIN users u ON u.id = t.assigned_to
         LEFT JOIN employees e ON e.id = t.assigned_employee_id
         ${whereSql}
        ORDER BY t.status = 'inactive' ASC,
                 (SELECT MIN(due_date) FROM task_occurrences WHERE task_id = t.id AND status = 'pending') IS NULL ASC,
                 (SELECT MIN(due_date) FROM task_occurrences WHERE task_id = t.id AND status = 'pending') ASC,
                 t.title`,
      [...params, pag.perPage, (pag.page - 1) * pag.perPage],
    );
    const translate = (key, params) => req.t(key, params);
    rows.forEach((row) => {
      row.recurrence_label = tasks.recurrenceLabel(row, translate);
    });
    res.render('tasks/definitions', {
      title: req.t('Task definitions'),
      active: 'tasks',
      breadcrumbs: [
        { label: req.t('Operations') },
        { label: req.t('Tasks'), href: '/tasks' },
        { label: req.t('Task definitions') },
      ],
      rows,
      meta: metaFor(req),
      filters: { search, status, area },
      pagination: pag,
      basePath: '/tasks/definitions',
      today: new Date().toISOString().slice(0, 10),
    });
  } catch (error) {
    next(error);
  }
});

// ------------------------------------------------------------------ forms
router.get('/new', manageTasks, async (req, res, next) => {
  try {
    await renderForm(req, res);
  } catch (error) {
    next(error);
  }
});

router.post('/', manageTasks, async (req, res, next) => {
  try {
    const values = tasks.normalizeTaskInput(req.body);
    const errors = tasks.validateTaskInput(values, (key) => req.t(key));
    if (Object.keys(errors).length) {
      return renderForm(req, res, { status: 422, mode: 'create', row: { ...req.body, ...values }, errors });
    }
    const created = await tasks.createTask({ values, userId: req.session.user.id });
    if (values.status === 'active' && values.assigned_to) {
      void telegramNotifications.notifyTaskAssigned({
        taskId: created.id,
        actorName: req.session.user.name,
      }).catch((error) => {
        console.error('[telegram] task assignment hook failed:', error.message);
      });
    }
    req.flash('success', 'Task created.');
    res.redirect(`/tasks/${created.id}`);
  } catch (error) {
    next(error);
  }
});

router.get('/occurrences/:id', async (req, res, next) => {
  try {
    const occurrence = await tasks.loadOccurrence(req.params.id);
    if (!occurrence) return next(Object.assign(new Error(req.t('Task occurrence not found.')), { status: 404 }));
    occurrence.recurrence_label = tasks.recurrenceLabel(occurrence, (key, params) => req.t(key, params));
    res.render('tasks/occurrence', {
      title: occurrence.title,
      active: 'tasks',
      breadcrumbs: [
        { label: req.t('Operations') },
        { label: req.t('Tasks'), href: '/tasks' },
        { label: occurrence.title, href: `/tasks/${occurrence.task_id}` },
        { label: req.t('Occurrence') },
      ],
      occurrence,
      meta: metaFor(req),
      today: new Date().toISOString().slice(0, 10),
    });
  } catch (error) {
    next(error);
  }
});

router.post('/occurrences/:id/complete', async (req, res, next) => {
  try {
    await tasks.completeOccurrence({
      id: req.params.id,
      userId: req.session.user.id,
      notes: req.body.completion_notes,
    });
    req.flash('success', 'Task completed.');
    res.redirect(safeReturnTo(req.body.return_to));
  } catch (error) {
    next(error);
  }
});

router.post('/occurrences/:id/reopen', manageTasks, async (req, res, next) => {
  try {
    await tasks.reopenOccurrence(req.params.id);
    req.flash('success', 'Task reopened.');
    res.redirect(safeReturnTo(req.body.return_to));
  } catch (error) {
    next(error);
  }
});

// ------------------------------------------------------------------ tasks
router.get('/:id', async (req, res, next) => {
  try {
    const task = await tasks.loadTask(req.params.id);
    if (!task) return next(Object.assign(new Error(req.t('Task not found.')), { status: 404 }));
    task.recurrence_label = tasks.recurrenceLabel(task, (key, params) => req.t(key, params));
    const occurrences = await query(
      `SELECT o.*, u.name AS assigned_name,
              e.first_name AS assigned_employee_first, e.last_name AS assigned_employee_last,
              cu.name AS completed_by_name
         FROM task_occurrences o
         LEFT JOIN users u ON u.id = o.assigned_to
         LEFT JOIN employees e ON e.id = o.assigned_employee_id
         LEFT JOIN users cu ON cu.id = o.completed_by
        WHERE o.task_id = ?
        ORDER BY o.due_date DESC, o.id DESC
        LIMIT 220`,
      [task.id],
    );
    res.render('tasks/show', {
      title: task.title,
      active: 'tasks',
      breadcrumbs: [
        { label: req.t('Operations') },
        { label: req.t('Tasks'), href: '/tasks' },
        { label: task.title },
      ],
      task,
      occurrences,
      meta: metaFor(req),
      today: new Date().toISOString().slice(0, 10),
    });
  } catch (error) {
    next(error);
  }
});

router.get('/:id/edit', manageTasks, async (req, res, next) => {
  try {
    const task = await tasks.loadTask(req.params.id);
    if (!task) return next(Object.assign(new Error(req.t('Task not found.')), { status: 404 }));
    await renderForm(req, res, { mode: 'edit', row: task });
  } catch (error) {
    next(error);
  }
});

router.post('/:id', manageTasks, async (req, res, next) => {
  try {
    const current = await tasks.loadTask(req.params.id);
    if (!current) return next(Object.assign(new Error(req.t('Task not found.')), { status: 404 }));
    const values = tasks.normalizeTaskInput(req.body);
    const errors = tasks.validateTaskInput(values, (key) => req.t(key));
    if (Object.keys(errors).length) {
      return renderForm(req, res, {
        status: 422,
        mode: 'edit',
        row: { ...current, ...req.body, ...values },
        errors,
      });
    }
    await tasks.updateTask({ id: current.id, values });
    if (
      values.status === 'active'
      && values.assigned_to
      && Number(values.assigned_to) !== Number(current.assigned_to || 0)
    ) {
      void telegramNotifications.notifyTaskAssigned({
        taskId: current.id,
        actorName: req.session.user.name,
      }).catch((error) => {
        console.error('[telegram] task assignment hook failed:', error.message);
      });
    }
    req.flash('success', 'Task updated.');
    res.redirect(`/tasks/${current.id}`);
  } catch (error) {
    next(error);
  }
});

router.post('/:id/status', manageTasks, async (req, res, next) => {
  try {
    const status = String(req.body.status || '');
    await tasks.setTaskStatus(req.params.id, status);
    req.flash('success', 'Task status updated.');
    res.redirect(safeReturnTo(req.body.return_to, `/tasks/${req.params.id}`));
  } catch (error) {
    next(error);
  }
});

router.post('/:id/delete', manageTasks, async (req, res, next) => {
  try {
    await tasks.deleteTask(req.params.id);
    req.flash('success', 'Task deleted.');
    res.redirect('/tasks/definitions');
  } catch (error) {
    next(error);
  }
});

module.exports = router;
