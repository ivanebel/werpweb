'use strict';

const { query, one, withTransaction } = require('../db');
const { nextNumber } = require('./sequences');

const STATUSES = [
  { value: 'open', label: 'Open', labelKey: 'Incident status open', tone: 'warning' },
  { value: 'in_progress', label: 'In progress', labelKey: 'Incident status in progress', tone: 'info' },
  { value: 'waiting', label: 'Waiting', labelKey: 'Incident status waiting', tone: 'warning' },
  { value: 'resolved', label: 'Resolved', labelKey: 'Incident status resolved', tone: 'success' },
  { value: 'closed', label: 'Closed', labelKey: 'Incident status closed', tone: 'gray' },
  { value: 'cancelled', label: 'Cancelled', labelKey: 'Incident status cancelled', tone: 'error' },
];

const SEVERITIES = [
  { value: 'low', label: 'Low', labelKey: 'Incident severity low', tone: 'gray' },
  { value: 'medium', label: 'Medium', labelKey: 'Incident severity medium', tone: 'info' },
  { value: 'high', label: 'High', labelKey: 'Incident severity high', tone: 'warning' },
  { value: 'critical', label: 'Critical', labelKey: 'Incident severity critical', tone: 'error' },
];

const AREAS = [
  { value: 'production', label: 'Production', labelKey: 'Incident area production' },
  { value: 'pos', label: 'POS', labelKey: 'Incident area pos' },
  { value: 'warehouse', label: 'Warehouse', labelKey: 'Incident area warehouse' },
  { value: 'quality', label: 'Quality', labelKey: 'Incident area quality' },
  { value: 'maintenance', label: 'Maintenance', labelKey: 'Incident area maintenance' },
  { value: 'systems', label: 'Systems', labelKey: 'Incident area systems' },
  { value: 'safety', label: 'Safety', labelKey: 'Incident area safety' },
  { value: 'other', label: 'Other', labelKey: 'Incident area other' },
];

const UPDATE_TYPES = [
  { value: 'created', label: 'Created', labelKey: 'Incident update created', tone: 'success' },
  { value: 'note', label: 'Note', labelKey: 'Incident update note', tone: 'gray' },
  { value: 'work', label: 'Work performed', labelKey: 'Incident update work', tone: 'info' },
  { value: 'status_change', label: 'Status change', labelKey: 'Incident update status change', tone: 'warning' },
  { value: 'assignment', label: 'Assignment', labelKey: 'Incident update assignment', tone: 'purple' },
  { value: 'severity_change', label: 'Severity change', labelKey: 'Incident update severity change', tone: 'error' },
  { value: 'updated', label: 'Details updated', labelKey: 'Incident update updated', tone: 'gray' },
];

const STATUS_VALUES = new Set(STATUSES.map((item) => item.value));
const SEVERITY_VALUES = new Set(SEVERITIES.map((item) => item.value));
const AREA_VALUES = new Set(AREAS.map((item) => item.value));
const UPDATE_TYPE_VALUES = new Set(UPDATE_TYPES.map((item) => item.value));
const OPEN_STATUSES = ['open', 'in_progress', 'waiting'];

const TRANSITIONS = {
  open: ['in_progress', 'waiting', 'cancelled'],
  in_progress: ['waiting', 'resolved', 'cancelled'],
  waiting: ['in_progress', 'resolved', 'cancelled'],
  resolved: ['closed', 'in_progress'],
  closed: ['in_progress'],
  cancelled: [],
};

function canTransition(fromStatus, toStatus) {
  return Boolean(TRANSITIONS[fromStatus] && TRANSITIONS[fromStatus].includes(toStatus));
}

function nextStatuses(fromStatus) {
  return (TRANSITIONS[fromStatus] || []).filter((status) => STATUS_VALUES.has(status));
}

function localizedMeta(t, locale = 'en-US') {
  const translate = typeof t === 'function' ? t : (value) => value;
  const spanish = String(locale || '').toLowerCase().startsWith('es');
  const map = (items) => Object.fromEntries(items.map((item) => [
    item.value,
    { ...item, label: spanish ? translate(item.labelKey) : item.label },
  ]));
  return {
    status: map(STATUSES),
    severity: map(SEVERITIES),
    area: map(AREAS),
    update: map(UPDATE_TYPES),
  };
}

function validDateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseDateInput(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const date = `${iso[1]}-${iso[2]}-${iso[3]}`;
    return validDateOnly(date) ? date : null;
  }
  const dayFirst = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dayFirst) {
    const date = `${dayFirst[3]}-${dayFirst[2].padStart(2, '0')}-${dayFirst[1].padStart(2, '0')}`;
    return validDateOnly(date) ? date : null;
  }
  return null;
}

function parseDateTimeInput(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  let year;
  let month;
  let day;
  let hour = '00';
  let minute = '00';
  let second = '00';
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (iso) {
    [, year, month, day] = iso;
    if (iso[4] !== undefined) hour = iso[4].padStart(2, '0');
    if (iso[5] !== undefined) minute = iso[5].padStart(2, '0');
    if (iso[6] !== undefined) second = iso[6].padStart(2, '0');
  } else {
    const dayFirst = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (!dayFirst) return null;
    day = dayFirst[1].padStart(2, '0');
    month = dayFirst[2].padStart(2, '0');
    year = dayFirst[3];
    if (dayFirst[4] !== undefined) hour = dayFirst[4].padStart(2, '0');
    if (dayFirst[5] !== undefined) minute = dayFirst[5].padStart(2, '0');
    if (dayFirst[6] !== undefined) second = dayFirst[6].padStart(2, '0');
  }
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  const date = `${year}-${month}-${day}`;
  if (!validDateOnly(date)) return null;
  return `${date} ${hour}:${minute}:${second}`;
}

function positiveIntOrNull(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function normalizeIncidentInput(body = {}) {
  return {
    title: String(body.title || '').trim().slice(0, 180),
    description: String(body.description || '').trim(),
    area: AREA_VALUES.has(body.area) ? body.area : 'other',
    severity: SEVERITY_VALUES.has(body.severity) ? body.severity : 'medium',
    occurred_at: String(body.occurred_at || '').trim(),
    due_at: String(body.due_at || '').trim(),
    machine_id: positiveIntOrNull(body.machine_id),
    production_line_id: positiveIntOrNull(body.production_line_id),
    pos_location_id: positiveIntOrNull(body.pos_location_id),
    assigned_to: positiveIntOrNull(body.assigned_to),
  };
}

function validateIncidentInput(values, t = (value) => value) {
  const errors = {};
  if (!values.title) errors.title = t('Title is required.');
  if (!values.description) errors.description = t('Description is required.');
  if (values.occurred_at && !parseDateTimeInput(values.occurred_at)) {
    errors.occurred_at = t('Enter a valid date and time.');
  }
  if (values.due_at && !parseDateInput(values.due_at)) {
    errors.due_at = t('Enter a valid date.');
  }
  return errors;
}

async function createIncident({ values, userId, assignedTo = null }) {
  const assigned = positiveIntOrNull(assignedTo);
  const occurredAt = parseDateTimeInput(values.occurred_at);
  const dueAt = parseDateInput(values.due_at);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await withTransaction(async (conn) => {
        if (assigned) {
          const [users] = await conn.query('SELECT id FROM users WHERE id = ? AND is_active = 1 LIMIT 1', [assigned]);
          if (!users.length) throw Object.assign(new Error('Select an active user.'), { status: 422 });
        }
        const incidentNo = await nextNumber({
          prefix: 'INC',
          table: 'incidents',
          column: 'incident_no',
          year: true,
          pad: 4,
          conn,
        });
        const [result] = await conn.query(
          `INSERT INTO incidents
             (incident_no, title, description, area, severity, status, reported_by, assigned_to,
              machine_id, production_line_id, pos_location_id, occurred_at, reported_at, last_activity_at)
           VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, COALESCE(?, NOW()), NOW(), NOW())`,
          [
            incidentNo,
            values.title,
            values.description,
            values.area,
            values.severity,
            userId || null,
            assigned,
            values.machine_id,
            values.production_line_id,
            values.pos_location_id,
            occurredAt,
          ],
        );
        await conn.query(
          `INSERT INTO incident_updates (incident_id, update_type, body, user_id)
           VALUES (?, 'created', NULL, ?)`,
          [result.insertId, userId || null],
        );
        return { id: Number(result.insertId), incident_no: incidentNo };
      });
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY' && attempt < 2) continue;
      throw error;
    }
  }
  throw new Error('Could not allocate an incident number.');
}

async function updateIncident({ id, values, userId = null }) {
  const occurredAt = parseDateTimeInput(values.occurred_at);
  const dueAt = parseDateInput(values.due_at);
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM incidents WHERE id = ? FOR UPDATE', [id]);
    const current = rows[0];
    if (!current) throw Object.assign(new Error('Incident not found.'), { status: 404 });

    const changes = [];
    if (current.title !== values.title) changes.push('title');
    if (current.description !== values.description) changes.push('description');
    if (current.area !== values.area) changes.push('area');
    if (String(current.occurred_at || '') !== String(occurredAt || '')) changes.push('occurred_at');
    if (String(current.due_at || '') !== String(dueAt || '')) changes.push('due_at');
    if (Number(current.machine_id || 0) !== Number(values.machine_id || 0)) changes.push('machine_id');
    if (Number(current.production_line_id || 0) !== Number(values.production_line_id || 0)) changes.push('production_line_id');
    if (Number(current.pos_location_id || 0) !== Number(values.pos_location_id || 0)) changes.push('pos_location_id');
    const severityChanged = current.severity !== values.severity;

    await conn.query(
      `UPDATE incidents
          SET title = ?, description = ?, area = ?, severity = ?, machine_id = ?,
              production_line_id = ?, pos_location_id = ?, occurred_at = ?, due_at = ?,
              last_activity_at = NOW()
        WHERE id = ?`,
      [
        values.title,
        values.description,
        values.area,
        values.severity,
        values.machine_id,
        values.production_line_id,
        values.pos_location_id,
        occurredAt,
        dueAt,
        id,
      ],
    );

    if (changes.length) {
      await conn.query(
        `INSERT INTO incident_updates (incident_id, update_type, body, user_id)
         VALUES (?, 'updated', NULL, ?)`,
        [id, userId || null],
      );
    }
    if (severityChanged) {
      await conn.query(
        `INSERT INTO incident_updates
           (incident_id, update_type, body, from_severity, to_severity, user_id)
         VALUES (?, 'severity_change', NULL, ?, ?, ?)`,
        [id, current.severity, values.severity, userId || null],
      );
    }
    return current;
  });
}

async function addIncidentUpdate({ id, type = 'note', body, minutes = null, userId = null }) {
  const text = String(body || '').trim();
  if (!text) throw Object.assign(new Error('Write a note or work detail.'), { status: 422 });
  const updateType = type === 'work' ? 'work' : 'note';
  const minutesValue = updateType === 'work' && Number.isFinite(Number(minutes))
    ? Math.max(0, Math.trunc(Number(minutes)))
    : null;

  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT id FROM incidents WHERE id = ? FOR UPDATE', [id]);
    if (!rows.length) throw Object.assign(new Error('Incident not found.'), { status: 404 });
    const [result] = await conn.query(
      `INSERT INTO incident_updates
         (incident_id, update_type, body, minutes_spent, user_id)
       VALUES (?, ?, ?, ?, ?)`,
      [id, updateType, text, minutesValue, userId || null],
    );
    await conn.query('UPDATE incidents SET last_activity_at = NOW() WHERE id = ?', [id]);
    return { id: Number(result.insertId) };
  });
}

async function changeIncidentStatus({
  id,
  status,
  userId = null,
  note = null,
  resolution = null,
  reason = null,
}) {
  if (!STATUS_VALUES.has(status)) {
    throw Object.assign(new Error('Invalid incident status.'), { status: 422 });
  }
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM incidents WHERE id = ? FOR UPDATE', [id]);
    const current = rows[0];
    if (!current) throw Object.assign(new Error('Incident not found.'), { status: 404 });
    if (!canTransition(current.status, status)) {
      throw Object.assign(new Error('Invalid status transition.'), { status: 422 });
    }

    const updates = { status, last_activity_at: new Date() };
    let body = String(note || '').trim() || null;

    if (status === 'resolved') {
      const text = String(resolution || note || '').trim();
      if (!text) {
        throw Object.assign(new Error('A resolution is required to resolve an incident.'), { status: 422 });
      }
      body = text;
      updates.resolution = text;
      updates.resolved_at = new Date();
      updates.closed_at = null;
      updates.cancelled_at = null;
    } else if (status === 'closed') {
      updates.closed_at = new Date();
      updates.cancelled_at = null;
    } else if (status === 'cancelled') {
      const text = String(reason || note || '').trim();
      if (!text) {
        throw Object.assign(new Error('A reason is required to cancel an incident.'), { status: 422 });
      }
      body = text;
      updates.cancelled_at = new Date();
    } else if (status === 'in_progress') {
      if (!current.started_at) updates.started_at = new Date();
      if (['resolved', 'closed', 'cancelled'].includes(current.status)) {
        updates.resolved_at = null;
        updates.closed_at = null;
        updates.cancelled_at = null;
        updates.resolution = null;
      }
    }

    const fields = Object.keys(updates);
    await conn.query(
      `UPDATE incidents SET ${fields.map((field) => `\`${field}\` = ?`).join(', ')} WHERE id = ?`,
      [...fields.map((field) => updates[field]), id],
    );
    await conn.query(
      `INSERT INTO incident_updates
         (incident_id, update_type, body, from_status, to_status, user_id)
       VALUES (?, 'status_change', ?, ?, ?, ?)`,
      [id, body, current.status, status, userId || null],
    );
    return { from: current.status, to: status };
  });
}

async function assignIncident({ id, assignedTo = null, userId = null, note = null }) {
  const target = positiveIntOrNull(assignedTo);
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM incidents WHERE id = ? FOR UPDATE', [id]);
    const current = rows[0];
    if (!current) throw Object.assign(new Error('Incident not found.'), { status: 404 });
    if (target) {
      const [users] = await conn.query('SELECT id FROM users WHERE id = ? AND is_active = 1 LIMIT 1', [target]);
      if (!users.length) throw Object.assign(new Error('Select an active user.'), { status: 422 });
    }
    if (Number(current.assigned_to || 0) === Number(target || 0) && !String(note || '').trim()) {
      return current;
    }
    await conn.query(
      'UPDATE incidents SET assigned_to = ?, last_activity_at = NOW() WHERE id = ?',
      [target, id],
    );
    await conn.query(
      `INSERT INTO incident_updates
         (incident_id, update_type, body, from_user_id, to_user_id, user_id)
       VALUES (?, 'assignment', ?, ?, ?, ?)`,
      [id, String(note || '').trim() || null, current.assigned_to || null, target, userId || null],
    );
    return { assigned_to: target };
  });
}

async function deleteIncident(id) {
  await query('DELETE FROM incidents WHERE id = ?', [id]);
}

async function loadIncident(id) {
  return one(
    `SELECT i.*,
            rb.name AS reported_by_name,
            ab.name AS assigned_to_name,
            m.name AS machine_name,
            pl.code AS production_line_code, pl.name AS production_line_name,
            pos.code AS pos_location_code, pos.name AS pos_location_name
       FROM incidents i
       LEFT JOIN users rb ON rb.id = i.reported_by
       LEFT JOIN users ab ON ab.id = i.assigned_to
       LEFT JOIN machines m ON m.id = i.machine_id
       LEFT JOIN production_lines pl ON pl.id = i.production_line_id
       LEFT JOIN pos_locations pos ON pos.id = i.pos_location_id
      WHERE i.id = ? LIMIT 1`,
    [id],
  );
}

module.exports = {
  STATUSES,
  SEVERITIES,
  AREAS,
  UPDATE_TYPES,
  STATUS_VALUES,
  SEVERITY_VALUES,
  AREA_VALUES,
  UPDATE_TYPE_VALUES,
  OPEN_STATUSES,
  TRANSITIONS,
  canTransition,
  nextStatuses,
  localizedMeta,
  parseDateInput,
  parseDateTimeInput,
  normalizeIncidentInput,
  validateIncidentInput,
  createIncident,
  updateIncident,
  addIncidentUpdate,
  changeIncidentStatus,
  assignIncident,
  deleteIncident,
  loadIncident,
};
