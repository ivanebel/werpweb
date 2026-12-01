'use strict';

const express = require('express');
const { query, one } = require('../db');
const { requireRole } = require('../middleware/web');
const { pagination, monthBounds } = require('../lib/helpers');
const incidents = require('../lib/incidents');

const router = express.Router();
const manageIncidents = requireRole('admin', 'manager');
const adminOnly = requireRole('admin');

async function loadFormOptions() {
  const [machines, lines, locations, users] = await Promise.all([
    query('SELECT id, name, full_name, status FROM machines ORDER BY name'),
    query('SELECT id, code, name, status FROM production_lines ORDER BY sort_order, name'),
    query('SELECT id, code, name, status FROM pos_locations ORDER BY name'),
    query('SELECT id, name, role FROM users WHERE is_active = 1 ORDER BY name'),
  ]);
  return { machines, lines, locations, users };
}

function metaFor(req) {
  return incidents.localizedMeta((key) => req.t(key), req.locale);
}

function emptyIncident() {
  return {
    title: '',
    description: '',
    area: 'other',
    severity: 'medium',
    occurred_at: '',
    due_at: '',
    machine_id: '',
    production_line_id: '',
    pos_location_id: '',
    assigned_to: '',
  };
}

async function renderForm(req, res, {
  status = 200,
  mode = 'create',
  row = null,
  errors = {},
} = {}) {
  const canManage = ['admin', 'manager'].includes(req.session.user.role);
  const options = await loadFormOptions();
  const values = row || emptyIncident();
  res.status(status).render('incidents/form', {
    title: mode === 'edit' ? req.t('Edit incident') : req.t('New incident'),
    active: 'incidents',
    breadcrumbs: [
      { label: req.t('Operations') },
      { label: req.t('Incidents'), href: '/incidents' },
      { label: mode === 'edit' ? req.t('Edit incident') : req.t('New incident') },
    ],
    mode,
    action: mode === 'edit' ? `/incidents/${values.id}` : '/incidents',
    row: values,
    errors,
    options,
    canManage,
    meta: metaFor(req),
  });
}

// ---------------------------------------------------------------- list
router.get('/', async (req, res, next) => {
  try {
    const search = String(req.query.q || '').trim();
    const status = String(req.query.status || '');
    const severity = String(req.query.severity || '');
    const area = String(req.query.area || '');
    const assignee = String(req.query.assignee || '');
    let from = incidents.parseDateInput(req.query.from);
    let to = incidents.parseDateInput(req.query.to);
    if (from && to && from > to) [from, to] = [to, from];

    const where = [];
    const params = [];
    if (search) {
      where.push('(i.incident_no LIKE ? OR i.title LIKE ? OR i.description LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (status === 'active') {
      where.push(`i.status IN (${incidents.OPEN_STATUSES.map(() => '?').join(',')})`);
      params.push(...incidents.OPEN_STATUSES);
    } else if (incidents.STATUS_VALUES.has(status)) {
      where.push('i.status = ?');
      params.push(status);
    }
    if (severity === 'urgent') {
      where.push("i.severity IN ('high', 'critical')");
    } else if (incidents.SEVERITY_VALUES.has(severity)) {
      where.push('i.severity = ?');
      params.push(severity);
    }
    if (incidents.AREA_VALUES.has(area)) {
      where.push('i.area = ?');
      params.push(area);
    }
    if (assignee === 'me') {
      where.push('i.assigned_to = ?');
      params.push(req.session.user.id);
    } else if (assignee === 'unassigned') {
      where.push('i.assigned_to IS NULL');
    } else if (/^\d+$/.test(assignee)) {
      where.push('i.assigned_to = ?');
      params.push(Number(assignee));
    }
    if (from) {
      where.push('i.reported_at >= ?');
      params.push(from);
    }
    if (to) {
      where.push('i.reported_at < DATE_ADD(?, INTERVAL 1 DAY)');
      params.push(to);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const perPage = 20;
    const totalRow = await one(`SELECT COUNT(*) AS total FROM incidents i ${whereSql}`, params);
    const total = Number(totalRow.total || 0);
    const pag = pagination(total, page, perPage);
    const [rows, stats, users] = await Promise.all([
      query(
        `SELECT i.*, rb.name AS reported_by_name, ab.name AS assigned_to_name,
                m.name AS machine_name, pl.name AS production_line_name,
                pos.name AS pos_location_name
           FROM incidents i
           LEFT JOIN users rb ON rb.id = i.reported_by
           LEFT JOIN users ab ON ab.id = i.assigned_to
           LEFT JOIN machines m ON m.id = i.machine_id
           LEFT JOIN production_lines pl ON pl.id = i.production_line_id
           LEFT JOIN pos_locations pos ON pos.id = i.pos_location_id
           ${whereSql}
          ORDER BY (i.status IN ('closed', 'cancelled')) ASC,
                   FIELD(i.severity, 'critical', 'high', 'medium', 'low'),
                   i.last_activity_at DESC, i.id DESC
          LIMIT ? OFFSET ?`,
        [...params, perPage, (pag.page - 1) * perPage],
      ),
      one(
        `SELECT
           COALESCE(SUM(status IN ('open', 'in_progress', 'waiting')), 0) AS open_count,
           COALESCE(SUM(status = 'in_progress'), 0) AS in_progress_count,
           COALESCE(SUM(status IN ('open', 'in_progress', 'waiting') AND severity IN ('high', 'critical')), 0) AS urgent_count,
           COALESCE(SUM(status IN ('open', 'in_progress', 'waiting') AND assigned_to IS NULL), 0) AS unassigned_count,
           COALESCE(SUM(status IN ('resolved', 'closed') AND resolved_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')), 0) AS resolved_month
         FROM incidents`,
      ),
      query('SELECT id, name, role FROM users WHERE is_active = 1 ORDER BY name'),
    ]);

    res.render('incidents/index', {
      title: req.t('Incidents'),
      active: 'incidents',
      breadcrumbs: [{ label: req.t('Operations') }, { label: req.t('Incidents') }],
      rows,
      pagination: pag,
      stats: {
        open: Number(stats.open_count || 0),
        inProgress: Number(stats.in_progress_count || 0),
        urgent: Number(stats.urgent_count || 0),
        unassigned: Number(stats.unassigned_count || 0),
        resolvedMonth: Number(stats.resolved_month || 0),
      },
      users,
      meta: metaFor(req),
      search,
      activeStatus: status,
      activeSeverity: severity,
      activeArea: area,
      activeAssignee: assignee,
      dateFrom: from,
      dateTo: to,
      thisMonth: monthBounds(0),
      previousMonth: monthBounds(-1),
      hasFilters: Boolean(search || status || severity || area || assignee || from || to),
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- new
router.get('/new', async (req, res, next) => {
  try {
    return await renderForm(req, res);
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const values = incidents.normalizeIncidentInput(req.body);
    const errors = incidents.validateIncidentInput(values, (key) => req.t(key));
    if (Object.keys(errors).length) {
      return renderForm(req, res, {
        status: 422,
        mode: 'create',
        row: values,
        errors,
      });
    }
    const canManage = ['admin', 'manager'].includes(req.session.user.role);
    const result = await incidents.createIncident({
      values,
      userId: req.session.user.id,
      assignedTo: canManage ? values.assigned_to : null,
    });
    req.flash('success', req.t('Incident {number} created.', { number: result.incident_no }));
    return res.redirect(`/incidents/${result.id}`);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- detail
router.get('/:id(\\d+)', async (req, res, next) => {
  try {
    const row = await incidents.loadIncident(req.params.id);
    if (!row) {
      return next(Object.assign(new Error(req.t('Incident not found.')), { status: 404 }));
    }
    const [updates, users] = await Promise.all([
      query(
        `SELECT iu.*, u.name AS user_name, fu.name AS from_user_name, tu.name AS to_user_name
           FROM incident_updates iu
           LEFT JOIN users u ON u.id = iu.user_id
           LEFT JOIN users fu ON fu.id = iu.from_user_id
           LEFT JOIN users tu ON tu.id = iu.to_user_id
          WHERE iu.incident_id = ?
          ORDER BY iu.created_at ASC, iu.id ASC`,
        [row.id],
      ),
      query('SELECT id, name, role FROM users WHERE is_active = 1 ORDER BY name'),
    ]);
    const canManage = ['admin', 'manager'].includes(req.session.user.role);
    res.render('incidents/show', {
      title: req.t('Incident {number}', { number: row.incident_no }),
      active: 'incidents',
      breadcrumbs: [
        { label: req.t('Operations') },
        { label: req.t('Incidents'), href: '/incidents' },
        { label: row.incident_no },
      ],
      row,
      updates,
      users,
      meta: metaFor(req),
      canManage,
      canDelete: req.session.user.role === 'admin',
      allowedStatuses: incidents.nextStatuses(row.status),
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- edit
router.get('/:id(\\d+)/edit', manageIncidents, async (req, res, next) => {
  try {
    const row = await incidents.loadIncident(req.params.id);
    if (!row) {
      return next(Object.assign(new Error(req.t('Incident not found.')), { status: 404 }));
    }
    return renderForm(req, res, { mode: 'edit', row });
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)', manageIncidents, async (req, res, next) => {
  try {
    const existing = await incidents.loadIncident(req.params.id);
    if (!existing) {
      return next(Object.assign(new Error(req.t('Incident not found.')), { status: 404 }));
    }
    const values = incidents.normalizeIncidentInput(req.body);
    const errors = incidents.validateIncidentInput(values, (key) => req.t(key));
    if (Object.keys(errors).length) {
      return renderForm(req, res, {
        status: 422,
        mode: 'edit',
        row: { ...existing, ...values, id: existing.id },
        errors,
      });
    }
    await incidents.updateIncident({ id: existing.id, values, userId: req.session.user.id });
    req.flash('success', req.t('Incident updated.'));
    return res.redirect(`/incidents/${existing.id}`);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- updates
router.post('/:id(\\d+)/updates', async (req, res, next) => {
  try {
    await incidents.addIncidentUpdate({
      id: req.params.id,
      type: req.body.update_type,
      body: req.body.body,
      minutes: req.body.minutes_spent,
      userId: req.session.user.id,
    });
    req.flash('success', req.t('Incident update added.'));
    return res.redirect(`/incidents/${req.params.id}#timeline`);
  } catch (err) {
    if (err.status === 422) {
      req.flash('error', req.t(err.message));
      return res.redirect(`/incidents/${req.params.id}#timeline`);
    }
    return next(err);
  }
});

// ---------------------------------------------------------------- status
router.post('/:id(\\d+)/status', manageIncidents, async (req, res, next) => {
  try {
    const note = String(req.body.note || '').trim();
    await incidents.changeIncidentStatus({
      id: req.params.id,
      status: String(req.body.status || ''),
      userId: req.session.user.id,
      note,
      resolution: req.body.resolution || note,
      reason: req.body.reason || note,
    });
    req.flash('success', req.t('Incident status updated.'));
    return res.redirect(`/incidents/${req.params.id}`);
  } catch (err) {
    if (err.status === 422) {
      req.flash('error', req.t(err.message));
      return res.redirect(`/incidents/${req.params.id}`);
    }
    return next(err);
  }
});

// ---------------------------------------------------------------- assign
router.post('/:id(\\d+)/assign', manageIncidents, async (req, res, next) => {
  try {
    await incidents.assignIncident({
      id: req.params.id,
      assignedTo: req.body.assigned_to,
      userId: req.session.user.id,
      note: req.body.note,
    });
    req.flash('success', req.t('Incident assignment updated.'));
    return res.redirect(`/incidents/${req.params.id}`);
  } catch (err) {
    if (err.status === 422) {
      req.flash('error', req.t(err.message));
      return res.redirect(`/incidents/${req.params.id}`);
    }
    return next(err);
  }
});

// ---------------------------------------------------------------- delete
router.post('/:id(\\d+)/delete', adminOnly, async (req, res, next) => {
  try {
    const row = await incidents.loadIncident(req.params.id);
    if (!row) {
      return next(Object.assign(new Error(req.t('Incident not found.')), { status: 404 }));
    }
    await incidents.deleteIncident(row.id);
    req.flash('success', req.t('Incident deleted.'));
    return res.redirect('/incidents');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
