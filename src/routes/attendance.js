'use strict';

const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const { query, one, withTransaction } = require('../db');
const { todayISO, weekStartISO, addDaysISO } = require('../lib/helpers');
const { requireRole } = require('../middleware/web');
const config = require('../config');
const { renderQrSvg } = require('../lib/barcodes');
const {
  assignmentForDate,
  computeAttendance,
  computeAttendanceFromPunches,
  scheduledWindow,
  shiftWorksOn,
} = require('../lib/attendance');
const {
  dateRange,
  normalizeTime,
  parseAttendanceFile,
  planAttendanceImport,
} = require('../lib/attendanceImport');
const {
  filterImportedPunches,
  refreshAttendanceRecord,
} = require('../lib/attendancePortal');

const router = express.Router();
const basePath = '/attendance';
const manageAttendance = requireRole('admin', 'manager');
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const IMPORT_SESSION_MAX_AGE = 60 * 60 * 1000;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMPORT_BYTES, files: 1 },
});

/**
 * Parses multipart bodies before the global CSRF middleware so the _csrf field
 * is available for the upload POST. Mounted by app.js on the preview path.
 */
function importUpload(req, res, next) {
  if (!req.session || !req.session.user) return res.redirect('/login');
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'The file is too large. Maximum size is 5 MB.'
      : 'Could not read the uploaded file.';
    req.flash('error', message);
    return res.redirect(`${basePath}/import`);
  });
}

function validDate(value) {
  const raw = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(new Date(`${raw}T00:00:00Z`).getTime());
}

function normalizeDateTime(value) {
  const raw = String(value || '').trim();
  let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  let year;
  let month;
  let day;
  if (match) {
    [, year, month, day] = match;
  } else {
    match = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!match) return null;
    [, day, month, year] = match;
  }
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const hours = Number(match[4]);
  const minutes = Number(match[5]);
  const seconds = Number(match[6] || 0);
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  const parsed = new Date(`${date}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
  return {
    date,
    db: `${date} ${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`,
    iso: `${date}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}Z`,
    dateObj: parsed,
  };
}

function datetimeLocalValue(value) {
  const match = String(value || '')
    .replace('T', ' ')
    .match(/^(\d{4})-(\d{2})-(\d{2})[ ](\d{2}):(\d{2})/);
  return match ? `${match[3]}/${match[2]}/${match[1]} ${match[4]}:${match[5]}` : '';
}

function toDbDateTime(value) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().replace('T', ' ').slice(0, 19);
}

async function savePunches(conn, recordId, punches, source, { replaceAll = true } = {}) {
  if (replaceAll) {
    await conn.query('DELETE FROM attendance_punches WHERE attendance_record_id = ?', [recordId]);
  } else {
    await conn.query('DELETE FROM attendance_punches WHERE attendance_record_id = ? AND source = ?', [recordId, source]);
  }
  if (!punches.length) return;
  await conn.query(
    'INSERT INTO attendance_punches (attendance_record_id, punch_at, source) VALUES ?',
    [punches.map((punch) => [recordId, punch, source])],
  );
}

async function writeImportedRecord(conn, { employeeId, date, metrics, punches, existingId, userId }) {
  const clockIn = toDbDateTime(metrics.clock_in);
  const clockOut = toDbDateTime(metrics.clock_out);
  const punchCount = punches.length;
  let recordId = existingId;
  let inserted = false;

  if (recordId) {
    await conn.query(
      `UPDATE attendance_records
          SET clock_in = ?, clock_out = ?, shift_id = ?, shift_name = ?,
              scheduled_start = ?, scheduled_end = ?, expected_minutes = ?,
              worked_minutes = ?, late_minutes = ?, early_leave_minutes = ?,
              overtime_minutes = ?, grace_minutes = ?, early_leave_grace_minutes = ?,
              punctuality = ?, source = 'import', punch_count = ?
        WHERE id = ?`,
      [
        clockIn,
        clockOut,
        metrics.shift_id,
        metrics.shift_name,
        metrics.scheduled_start,
        metrics.scheduled_end,
        metrics.expected_minutes,
        metrics.worked_minutes,
        metrics.late_minutes,
        metrics.early_leave_minutes,
        metrics.overtime_minutes,
        metrics.grace_minutes,
        metrics.early_leave_grace_minutes,
        metrics.punctuality,
        punchCount,
        recordId,
      ],
    );
  } else {
    const [result] = await conn.query(
      `INSERT INTO attendance_records
         (employee_id, work_date, clock_in, clock_out, shift_id, shift_name,
          scheduled_start, scheduled_end, expected_minutes, worked_minutes,
          late_minutes, early_leave_minutes, overtime_minutes,
          grace_minutes, early_leave_grace_minutes, punctuality,
          source, punch_count, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import', ?, ?)`,
      [
        employeeId,
        date,
        clockIn,
        clockOut,
        metrics.shift_id,
        metrics.shift_name,
        metrics.scheduled_start,
        metrics.scheduled_end,
        metrics.expected_minutes,
        metrics.worked_minutes,
        metrics.late_minutes,
        metrics.early_leave_minutes,
        metrics.overtime_minutes,
        metrics.grace_minutes,
        metrics.early_leave_grace_minutes,
        metrics.punctuality,
        punchCount,
        userId,
      ],
    );
    recordId = result.insertId;
    inserted = true;
  }

  const filteredPunches = await filterImportedPunches(conn, recordId, punches);
  await savePunches(conn, recordId, filteredPunches, 'import', { replaceAll: false });
  await refreshAttendanceRecord(conn, { employeeId, workDate: date });
  return { recordId, inserted };
}

async function assignmentsForEmployees(ids, dateFrom, dateTo, conn = null) {
  const map = new Map();
  if (!ids.length) return map;
  const placeholders = ids.map(() => '?').join(',');
  const sql = `SELECT a.*, s.name AS shift_name, s.start_time, s.end_time, s.work_days,
                      s.grace_minutes, s.early_leave_grace_minutes
                 FROM employee_shift_assignments a
                 JOIN shifts s ON s.id = a.shift_id
                WHERE a.employee_id IN (${placeholders})
                  AND a.effective_from <= ?
                  AND (a.effective_to IS NULL OR a.effective_to >= ?)
                ORDER BY a.effective_from`;
  const params = [...ids, dateTo, dateFrom];
  const rows = conn ? (await conn.query(sql, params))[0] : await query(sql, params);
  for (const assignment of rows) {
    const key = String(assignment.employee_id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(assignment);
  }
  return map;
}

async function employeeOptions(includeId = null) {
  return query(
    `SELECT id, employee_no, first_name, last_name, department, status
       FROM employees
      WHERE status <> 'inactive' ${includeId ? 'OR id = ?' : ''}
      ORDER BY last_name, first_name`,
    includeId ? [includeId] : [],
  );
}

async function assignmentFor(employeeId, date) {
  return one(
    `SELECT a.*, s.name AS shift_name, s.start_time, s.end_time, s.work_days,
            s.grace_minutes, s.early_leave_grace_minutes
       FROM employee_shift_assignments a
       JOIN shifts s ON s.id = a.shift_id
      WHERE a.employee_id = ?
        AND a.effective_from <= ?
        AND (a.effective_to IS NULL OR a.effective_to >= ?)
      ORDER BY a.effective_from DESC
      LIMIT 1`,
    [employeeId, date, date],
  );
}

async function renderForm(req, res, status, options) {
  const employees = await employeeOptions(options.record ? options.record.employee_id : options.row.employee_id || null);
  return res.status(status).render('attendance/form', {
    title: options.title,
    active: 'attendance',
    breadcrumbs: [
      { label: req.t('Attendance'), href: basePath },
      { label: options.title },
    ],
    mode: options.mode,
    action: options.action,
    row: options.row,
    record: options.record || null,
    errors: options.errors || {},
    employees,
  });
}

function renderImportPage(req, res, status, options = {}) {
  return res.status(status).render('attendance/import', {
    title: req.t('Import attendance'),
    active: 'attendance',
    breadcrumbs: [
      { label: req.t('Attendance'), href: basePath },
      { label: req.t('Import attendance') },
    ],
    errors: options.errors || [],
    warnings: options.warnings || [],
    maxFileSizeMb: Math.round(MAX_IMPORT_BYTES / (1024 * 1024)),
  });
}

async function validateAttendance(body, existingId = 0) {
  const errors = {};
  const employeeId = Number.parseInt(body.employee_id, 10);
  const employee = employeeId ? await one('SELECT id FROM employees WHERE id = ? LIMIT 1', [employeeId]) : null;
  const clockIn = normalizeDateTime(body.clock_in);
  const clockOut = normalizeDateTime(body.clock_out);

  if (!employee) errors.employee_id = 'Select an employee.';
  if (!clockIn) errors.clock_in = 'Valid clock-in date and time required.';
  if (body.clock_out && !clockOut) errors.clock_out = 'Valid clock-out date and time required.';
  if (clockIn && clockOut && clockOut.dateObj.getTime() <= clockIn.dateObj.getTime()) {
    errors.clock_out = 'Clock-out must be after clock-in.';
  }
  if (clockIn && employeeId) {
    const duplicate = await one(
      `SELECT id FROM attendance_records
        WHERE employee_id = ? AND work_date = ? ${existingId ? 'AND id <> ?' : ''} LIMIT 1`,
      existingId ? [employeeId, clockIn.date, existingId] : [employeeId, clockIn.date],
    );
    if (duplicate) {
      errors._form = ['This employee already has an attendance record for that date. Edit the existing record instead.'];
    }
  }

  return {
    errors,
    data: {
      employee_id: employeeId,
      work_date: clockIn ? clockIn.date : null,
      clock_in: clockIn ? clockIn.db : null,
      clock_out: clockOut ? clockOut.db : null,
      clock_in_iso: clockIn ? clockIn.iso : null,
      clock_out_iso: clockOut ? clockOut.iso : null,
      notes: String(body.notes || '').trim().slice(0, 500) || null,
    },
  };
}

function publicBase(req) {
  const configured = String(config.telegram.appPublicUrl || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  return `${req.protocol}://${req.get('host')}`;
}

function randomSiteToken() {
  return crypto.randomBytes(32).toString('hex');
}

function siteDefaults() {
  return {
    code: '',
    name: '',
    kind: 'factory',
    pos_location_id: '',
    geofence_lat: '',
    geofence_lng: '',
    radius_m: '150',
    status: 'active',
    notes: '',
  };
}

function normalizeSiteInput(body = {}) {
  const latitude = String(body.geofence_lat || '').trim();
  const longitude = String(body.geofence_lng || '').trim();
  const posId = Number.parseInt(body.pos_location_id, 10);
  const radius = Number.parseInt(body.radius_m, 10);
  return {
    code: String(body.code || '').trim().toUpperCase().slice(0, 30),
    name: String(body.name || '').trim().slice(0, 120),
    kind: ['factory', 'pos', 'other'].includes(body.kind) ? body.kind : 'other',
    pos_location_id: Number.isInteger(posId) && posId > 0 ? posId : null,
    geofence_lat: latitude,
    geofence_lng: longitude,
    radius_m: Number.isInteger(radius) && radius >= 0 ? radius : 0,
    status: body.status === 'inactive' ? 'inactive' : 'active',
    notes: String(body.notes || '').trim().slice(0, 500) || null,
  };
}

async function validateSite(values, req, existingId = null) {
  const errors = {};
  if (!/^[A-Z0-9_-]{2,30}$/.test(values.code)) {
    errors.code = req.t('Use 2-30 letters, numbers, hyphens or underscores.');
  }
  if (!values.name) errors.name = req.t('Name is required.');
  if (values.pos_location_id) {
    const location = await one('SELECT id FROM pos_locations WHERE id = ? LIMIT 1', [values.pos_location_id]);
    if (!location) errors.pos_location_id = req.t('Select a valid point of sale.');
  }
  if (values.geofence_lat || values.geofence_lng) {
    const latitude = Number(values.geofence_lat);
    const longitude = Number(values.geofence_lng);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
      errors.geofence_lat = req.t('Enter a latitude between -90 and 90.');
    }
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      errors.geofence_lng = req.t('Enter a longitude between -180 and 180.');
    }
    if (!values.geofence_lat || !values.geofence_lng) {
      errors.geofence_lng = req.t('Enter both latitude and longitude, or leave both blank.');
    }
  }
  if (values.radius_m > 100000) errors.radius_m = req.t('Enter a radius up to 100,000 meters.');
  if (values.code) {
    const duplicate = existingId
      ? await one('SELECT id FROM attendance_sites WHERE code = ? AND id <> ? LIMIT 1', [values.code, existingId])
      : await one('SELECT id FROM attendance_sites WHERE code = ? LIMIT 1', [values.code]);
    if (duplicate) errors.code = req.t('This code is already in use.');
  }
  return errors;
}

async function renderSiteForm(req, res, { status = 200, mode = 'create', row = null, errors = {} } = {}) {
  const locations = await query('SELECT id, code, name, status FROM pos_locations ORDER BY name');
  return res.status(status).render('attendance/sites/form', {
    title: mode === 'edit' ? req.t('Edit attendance site') : req.t('New attendance site'),
    active: 'attendance',
    breadcrumbs: [
      { label: req.t('Attendance'), href: basePath },
      { label: req.t('Attendance sites'), href: `${basePath}/sites` },
      { label: mode === 'edit' ? req.t('Edit attendance site') : req.t('New attendance site') },
    ],
    mode,
    action: mode === 'edit' ? `${basePath}/sites/${row.id}` : `${basePath}/sites`,
    row: row || siteDefaults(),
    locations,
    errors,
  });
}

function asList(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

async function loadSiteWithPos(siteId) {
  return one(
    `SELECT s.*, p.code AS pos_code, p.name AS pos_name
       FROM attendance_sites s
       LEFT JOIN pos_locations p ON p.id = s.pos_location_id
      WHERE s.id = ? LIMIT 1`,
    [siteId],
  );
}

async function renderSiteEmployees(req, res, { status = 200, site, values = null, errors = {} } = {}) {
  const [employees, posLocations] = await Promise.all([
    query(
      `SELECT e.id, e.employee_no, e.first_name, e.last_name, e.department, e.status,
              eas.id AS assignment_id, eas.pos_location_id AS assigned_pos_location_id
         FROM employees e
         LEFT JOIN employee_attendance_sites eas
           ON eas.employee_id = e.id AND eas.attendance_site_id = ?
        ORDER BY e.status = 'inactive', e.last_name, e.first_name`,
      [site.id],
    ),
    query(
      `SELECT id, code, name, status
         FROM pos_locations
        ORDER BY name`,
    ),
  ]);
  const selectedIds = values
    ? new Set(values.employee_ids.map((id) => String(id)))
    : new Set(employees.filter((employee) => employee.assignment_id).map((employee) => String(employee.id)));
  const posSelections = values
    ? values.pos
    : Object.fromEntries(
      employees
        .filter((employee) => employee.assignment_id)
        .map((employee) => [
          String(employee.id),
          employee.assigned_pos_location_id ? String(employee.assigned_pos_location_id) : '',
        ]),
    );
  return res.status(status).render('attendance/sites/employees', {
    title: req.t('Employees at {site}', { site: site.name }),
    active: 'attendance',
    breadcrumbs: [
      { label: req.t('Attendance'), href: basePath },
      { label: req.t('Attendance sites'), href: `${basePath}/sites` },
      { label: site.name, href: `${basePath}/sites/${site.id}/edit` },
      { label: req.t('Employees') },
    ],
    site,
    employees,
    posLocations,
    selectedIds,
    posSelections,
    errors,
  });
}

async function validateSiteEmployeeAssignments(site, body, req) {
  const rawIds = asList(body.employee_id)
    .map((id) => Number.parseInt(id, 10))
    .filter((id) => Number.isInteger(id) && id > 0);
  const employeeIds = [...new Set(rawIds)];
  const errors = {};

  let employees = [];
  if (employeeIds.length) {
    const placeholders = employeeIds.map(() => '?').join(',');
    employees = await query(
      `SELECT id FROM employees WHERE id IN (${placeholders})`,
      employeeIds,
    );
  }
  const validIds = new Set(employees.map((employee) => Number(employee.id)));
  const invalidIds = employeeIds.filter((id) => !validIds.has(id));
  if (invalidIds.length) errors.employee_id = req.t('Select valid employees.');

  const posLocations = await query('SELECT id FROM pos_locations');
  const validPosIds = new Set(posLocations.map((row) => Number(row.id)));
  const posSelections = {};
  const posRaw = {};
  for (const [key, value] of Object.entries(body)) {
    const match = key.match(/^pos_location_id_(\d+)$/);
    if (match) posRaw[match[1]] = value;
  }
  for (const employeeId of employeeIds) {
    if (!validIds.has(employeeId)) continue;
    if (site.kind !== 'pos') {
      posSelections[String(employeeId)] = '';
      continue;
    }
    const posId = Number.parseInt(posRaw[String(employeeId)], 10) || 0;
    if (posId && !validPosIds.has(posId)) {
      errors.pos_location_id = req.t('Select a valid point of sale.');
      continue;
    }
    posSelections[String(employeeId)] = posId ? String(posId) : '';
  }

  return {
    values: { employee_ids: employeeIds, pos: posSelections },
    errors,
  };
}

async function renderPortalAccounts(req, res, { status = 200 } = {}) {
  const employees = await query(
    `SELECT e.id, e.employee_no, e.first_name, e.last_name, e.department, e.status,
            c.status AS credential_status, c.last_login_at, c.failed_attempts, c.locked_until,
            (c.locked_until IS NOT NULL AND c.locked_until > NOW()) AS is_locked,
            (c.employee_id IS NOT NULL) AS has_portal
       FROM employees e
       LEFT JOIN employee_portal_credentials c ON c.employee_id = e.id
      ORDER BY e.last_name, e.first_name`,
  );
  return res.status(status).render('attendance/portal-accounts', {
    title: req.t('Attendance portal PINs'),
    active: 'attendance',
    breadcrumbs: [
      { label: req.t('Attendance'), href: basePath },
      { label: req.t('Attendance portal PINs') },
    ],
    employees,
  });
}

// ---------------------------------------------------------------- sites
router.get('/sites', manageAttendance, async (req, res, next) => {
  try {
    const sites = await query(
      `SELECT s.*, p.code AS pos_code, p.name AS pos_name,
              (SELECT COUNT(*) FROM attendance_punches ap WHERE ap.site_id = s.id) AS punch_count,
              (SELECT COUNT(*) FROM employee_attendance_sites eas WHERE eas.attendance_site_id = s.id) AS employee_count
         FROM attendance_sites s
         LEFT JOIN pos_locations p ON p.id = s.pos_location_id
        ORDER BY s.status, s.name`,
    );
    res.render('attendance/sites/index', {
      title: req.t('Attendance sites'),
      active: 'attendance',
      breadcrumbs: [
        { label: req.t('Attendance'), href: basePath },
        { label: req.t('Attendance sites') },
      ],
      sites,
      publicBase: publicBase(req),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/sites/new', manageAttendance, async (req, res, next) => {
  try {
    return await renderSiteForm(req, res);
  } catch (err) {
    next(err);
  }
});

router.post('/sites', manageAttendance, async (req, res, next) => {
  try {
    const values = normalizeSiteInput(req.body);
    const errors = await validateSite(values, req);
    if (Object.keys(errors).length) {
      return renderSiteForm(req, res, { status: 422, row: values, errors });
    }
    await query(
      `INSERT INTO attendance_sites
         (code, name, kind, pos_location_id, token, geofence_lat, geofence_lng, radius_m, status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        values.code,
        values.name,
        values.kind,
        values.pos_location_id,
        randomSiteToken(),
        values.geofence_lat || null,
        values.geofence_lng || null,
        values.radius_m,
        values.status,
        values.notes,
      ],
    );
    req.flash('success', req.t('Attendance site created.'));
    return res.redirect(`${basePath}/sites`);
  } catch (err) {
    next(err);
  }
});

router.get('/sites/:id(\\d+)/employees', manageAttendance, async (req, res, next) => {
  try {
    const site = await loadSiteWithPos(req.params.id);
    if (!site) {
      return next(Object.assign(new Error(req.t('Attendance site not found.')), { status: 404 }));
    }
    return renderSiteEmployees(req, res, { site });
  } catch (err) {
    next(err);
  }
});

router.post('/sites/:id(\\d+)/employees', manageAttendance, async (req, res, next) => {
  try {
    const site = await loadSiteWithPos(req.params.id);
    if (!site) {
      return next(Object.assign(new Error(req.t('Attendance site not found.')), { status: 404 }));
    }
    const { values, errors } = await validateSiteEmployeeAssignments(site, req.body, req);
    if (Object.keys(errors).length) {
      return renderSiteEmployees(req, res, { status: 422, site, values, errors });
    }
    await withTransaction(async (conn) => {
      await conn.query(
        'DELETE FROM employee_attendance_sites WHERE attendance_site_id = ?',
        [site.id],
      );
      if (values.employee_ids.length) {
        await conn.query(
          `INSERT INTO employee_attendance_sites
             (employee_id, attendance_site_id, pos_location_id)
           VALUES ?`,
          [
            values.employee_ids.map((employeeId) => [
              employeeId,
              site.id,
              values.pos[String(employeeId)] ? Number(values.pos[String(employeeId)]) : null,
            ]),
          ],
        );
      }
    });
    req.flash('success', req.t('Attendance location assignments saved.'));
    return res.redirect(`${basePath}/sites/${site.id}/employees`);
  } catch (err) {
    next(err);
  }
});

router.get('/sites/:id(\\d+)/edit', manageAttendance, async (req, res, next) => {
  try {
    const site = await one('SELECT * FROM attendance_sites WHERE id = ? LIMIT 1', [req.params.id]);
    if (!site) {
      return next(Object.assign(new Error(req.t('Attendance site not found.')), { status: 404 }));
    }
    return renderSiteForm(req, res, { mode: 'edit', row: site });
  } catch (err) {
    next(err);
  }
});

router.post('/sites/:id(\\d+)', manageAttendance, async (req, res, next) => {
  try {
    const site = await one('SELECT * FROM attendance_sites WHERE id = ? LIMIT 1', [req.params.id]);
    if (!site) {
      return next(Object.assign(new Error(req.t('Attendance site not found.')), { status: 404 }));
    }
    const values = normalizeSiteInput(req.body);
    const errors = await validateSite(values, req, site.id);
    if (Object.keys(errors).length) {
      return renderSiteForm(req, res, {
        status: 422,
        mode: 'edit',
        row: { ...site, ...values },
        errors,
      });
    }
    await query(
      `UPDATE attendance_sites
          SET code = ?, name = ?, kind = ?, pos_location_id = ?, geofence_lat = ?,
              geofence_lng = ?, radius_m = ?, status = ?, notes = ?
        WHERE id = ?`,
      [
        values.code,
        values.name,
        values.kind,
        values.pos_location_id,
        values.geofence_lat || null,
        values.geofence_lng || null,
        values.radius_m,
        values.status,
        values.notes,
        site.id,
      ],
    );
    if (values.kind !== 'pos') {
      await query(
        'UPDATE employee_attendance_sites SET pos_location_id = NULL WHERE attendance_site_id = ?',
        [site.id],
      );
    }
    req.flash('success', req.t('Attendance site updated.'));
    return res.redirect(`${basePath}/sites`);
  } catch (err) {
    next(err);
  }
});

router.post('/sites/:id(\\d+)/token', manageAttendance, async (req, res, next) => {
  try {
    const site = await one('SELECT id, name FROM attendance_sites WHERE id = ? LIMIT 1', [req.params.id]);
    if (!site) {
      return next(Object.assign(new Error(req.t('Attendance site not found.')), { status: 404 }));
    }
    await query('UPDATE attendance_sites SET token = ? WHERE id = ?', [randomSiteToken(), site.id]);
    req.flash('success', req.t('QR token rotated. Print the new QR code.'));
    return res.redirect(`${basePath}/sites/${site.id}/qr`);
  } catch (err) {
    next(err);
  }
});

router.post('/sites/:id(\\d+)/delete', manageAttendance, async (req, res, next) => {
  try {
    const site = await one('SELECT id FROM attendance_sites WHERE id = ? LIMIT 1', [req.params.id]);
    if (!site) {
      return next(Object.assign(new Error(req.t('Attendance site not found.')), { status: 404 }));
    }
    const used = await one('SELECT COUNT(*) AS total FROM attendance_punches WHERE site_id = ?', [site.id]);
    if (Number(used.total) > 0) {
      req.flash('error', req.t('This site already has punches. Mark it inactive instead of deleting it.'));
      return res.redirect(`${basePath}/sites`);
    }
    await query('DELETE FROM attendance_sites WHERE id = ?', [site.id]);
    req.flash('success', req.t('Attendance site deleted.'));
    return res.redirect(`${basePath}/sites`);
  } catch (err) {
    next(err);
  }
});

router.get('/sites/:id(\\d+)/qr', manageAttendance, async (req, res, next) => {
  try {
    const site = await one(
      `SELECT s.*, p.code AS pos_code, p.name AS pos_name
         FROM attendance_sites s
         LEFT JOIN pos_locations p ON p.id = s.pos_location_id
        WHERE s.id = ? LIMIT 1`,
      [req.params.id],
    );
    if (!site) {
      return next(Object.assign(new Error(req.t('Attendance site not found.')), { status: 404 }));
    }
    const base = publicBase(req);
    const qrUrl = `${base}/a/${site.token}`;
    const qrSvg = renderQrSvg(qrUrl);
    res.render('attendance/sites/qr', {
      title: req.t('QR code for {site}', { site: site.name }),
      active: 'attendance',
      breadcrumbs: [
        { label: req.t('Attendance'), href: basePath },
        { label: req.t('Attendance sites'), href: `${basePath}/sites` },
        { label: site.name },
      ],
      site,
      qrUrl,
      qrSvg,
      localWarning: !/^https:\/\//i.test(base) || /localhost|127\.0\.0\.1|\[::1\]/i.test(base),
    });
  } catch (err) {
    next(err);
  }
});

// ------------------------------------------------------- portal credentials
router.get('/portal-accounts', manageAttendance, async (req, res, next) => {
  try {
    return await renderPortalAccounts(req, res);
  } catch (err) {
    next(err);
  }
});

router.post('/portal-accounts/:id(\\d+)/pin', manageAttendance, async (req, res, next) => {
  try {
    const employee = await one('SELECT id, employee_no FROM employees WHERE id = ? LIMIT 1', [req.params.id]);
    if (!employee) {
      return next(Object.assign(new Error(req.t('Employee not found.')), { status: 404 }));
    }
    const pin = String(req.body.pin || '').trim();
    const confirm = String(req.body.pin_confirm || '').trim();
    if (!/^\d{6,10}$/.test(pin)) {
      req.flash('error', req.t('The PIN must contain 6 to 10 digits.'));
      return res.redirect(`${basePath}/portal-accounts`);
    }
    if (pin !== confirm) {
      req.flash('error', req.t('The PIN confirmation does not match.'));
      return res.redirect(`${basePath}/portal-accounts`);
    }
    const pinHash = await bcrypt.hash(pin, 10);
    await query(
      `INSERT INTO employee_portal_credentials (employee_id, pin_hash, status)
       VALUES (?, ?, 'active')
       ON DUPLICATE KEY UPDATE
         pin_hash = VALUES(pin_hash),
         status = 'active',
         failed_attempts = 0,
         locked_until = NULL`,
      [employee.id, pinHash],
    );
    req.flash('success', req.t('PIN updated for employee {number}.', { number: employee.employee_no }));
    return res.redirect(`${basePath}/portal-accounts`);
  } catch (err) {
    next(err);
  }
});

router.post('/portal-accounts/:id(\\d+)/status', manageAttendance, async (req, res, next) => {
  try {
    const credential = await one('SELECT * FROM employee_portal_credentials WHERE employee_id = ? LIMIT 1', [req.params.id]);
    if (!credential) {
      req.flash('error', req.t('Set a PIN before enabling the portal.'));
      return res.redirect(`${basePath}/portal-accounts`);
    }
    const status = req.body.status === 'inactive' ? 'inactive' : 'active';
    await query('UPDATE employee_portal_credentials SET status = ? WHERE employee_id = ?', [status, req.params.id]);
    req.flash('success', req.t(status === 'active' ? 'Portal access enabled.' : 'Portal access disabled.'));
    return res.redirect(`${basePath}/portal-accounts`);
  } catch (err) {
    next(err);
  }
});

router.post('/portal-accounts/:id(\\d+)/unlock', manageAttendance, async (req, res, next) => {
  try {
    await query(
      'UPDATE employee_portal_credentials SET failed_attempts = 0, locked_until = NULL WHERE employee_id = ?',
      [req.params.id],
    );
    req.flash('success', req.t('Portal access unlocked.'));
    return res.redirect(`${basePath}/portal-accounts`);
  } catch (err) {
    next(err);
  }
});

router.get('/', async (req, res, next) => {
  try {
    const weekStart = weekStartISO(req.query.week || todayISO());
    const weekEnd = addDaysISO(weekStart, 6);
    const weekDays = Array.from({ length: 7 }, (_, index) => addDaysISO(weekStart, index));
    const today = todayISO();
    const selectedEmployeeId = Number.parseInt(req.query.employee_id, 10) || null;
    const employeeChoices = await employeeOptions();
    const employees = selectedEmployeeId
      ? employeeChoices.filter((employee) => employee.id === selectedEmployeeId)
      : employeeChoices;
    const employeeIds = employees.map((employee) => employee.id);
    const placeholders = employeeIds.map(() => '?').join(',');
    const assignments = employeeIds.length
      ? await query(
        `SELECT a.*, s.name AS shift_name, s.start_time, s.end_time, s.work_days,
                s.grace_minutes, s.early_leave_grace_minutes
           FROM employee_shift_assignments a
           JOIN shifts s ON s.id = a.shift_id
          WHERE a.employee_id IN (${placeholders})
            AND a.effective_from <= ?
            AND (a.effective_to IS NULL OR a.effective_to >= ?)
          ORDER BY a.effective_from`,
        [...employeeIds, weekEnd, weekStart],
      )
      : [];
    const attendance = employeeIds.length
      ? await query(
        `SELECT * FROM attendance_records
          WHERE employee_id IN (${placeholders})
            AND work_date BETWEEN ? AND ?
          ORDER BY work_date, id`,
        [...employeeIds, weekStart, weekEnd],
      )
      : [];
    const punchRows = employeeIds.length
      ? await query(
        `SELECT p.attendance_record_id, p.punch_at, p.source
           FROM attendance_punches p
           JOIN attendance_records r ON r.id = p.attendance_record_id
          WHERE r.employee_id IN (${placeholders})
            AND r.work_date BETWEEN ? AND ?
          ORDER BY p.punch_at, p.id`,
        [...employeeIds, weekStart, weekEnd],
      )
      : [];
    const punchesByRecord = new Map();
    const webPunchRecords = new Set();
    for (const punch of punchRows) {
      const key = String(punch.attendance_record_id);
      if (!punchesByRecord.has(key)) punchesByRecord.set(key, []);
      punchesByRecord.get(key).push(punch.punch_at);
      if (punch.source === 'web') webPunchRecords.add(key);
    }
    for (const record of attendance) {
      record.punches = punchesByRecord.get(String(record.id)) || [];
      record.has_web_punch = webPunchRecords.has(String(record.id));
    }

    const assignmentsByEmployee = new Map();
    for (const assignment of assignments) {
      const key = String(assignment.employee_id);
      if (!assignmentsByEmployee.has(key)) assignmentsByEmployee.set(key, []);
      assignmentsByEmployee.get(key).push(assignment);
    }
    const attendanceByEmployeeDate = new Map(
      attendance.map((record) => [`${record.employee_id}:${String(record.work_date).slice(0, 10)}`, record]),
    );

    const grid = employees.map((employee) => ({
      ...employee,
      days: weekDays.map((date) => {
        const assignment = assignmentForDate(assignmentsByEmployee.get(String(employee.id)) || [], date);
        const record = attendanceByEmployeeDate.get(`${employee.id}:${date}`) || null;
        const scheduled = assignment ? shiftWorksOn(assignment, date) : false;
        return {
          date,
          assignment,
          record,
          scheduled,
          off: Boolean(assignment && !scheduled),
          absent: employee.status === 'active' && !record && scheduled && date < today,
          onLeave: employee.status === 'on_leave' && !record && scheduled,
          isToday: date === today,
        };
      }),
    }));

    const workedMinutes = attendance.reduce((sum, record) => sum + Number(record.worked_minutes || 0), 0);
    const lateCount = attendance.filter((record) => Number(record.late_minutes) > Number(record.grace_minutes)).length;
    const lateMinutes = attendance.reduce(
      (sum, record) => sum + (Number(record.late_minutes) > Number(record.grace_minutes) ? Number(record.late_minutes) : 0),
      0,
    );
    const earlyLeaveCount = attendance.filter((record) => Number(record.early_leave_minutes) > Number(record.early_leave_grace_minutes)).length;
    const earlyLeaveMinutes = attendance.reduce(
      (sum, record) => sum + (Number(record.early_leave_minutes) > Number(record.early_leave_grace_minutes) ? Number(record.early_leave_minutes) : 0),
      0,
    );
    const overtimeMinutes = attendance.reduce((sum, record) => sum + Number(record.overtime_minutes || 0), 0);
    const absentCount = grid.reduce((sum, employee) => sum + employee.days.filter((day) => day.absent).length, 0);
    const completeScheduledAttendance = attendance.filter((record) => ['on_time', 'late', 'early_leave', 'late_early'].includes(record.punctuality)).length;
    const onTimeCount = attendance.filter((record) => record.punctuality === 'on_time').length;
    const incompleteCount = attendance.filter((record) => record.punctuality === 'incomplete').length;
    const selectedEmployee = selectedEmployeeId
      ? employees.find((employee) => employee.id === selectedEmployeeId) || null
      : null;

    res.render('attendance/index', {
      title: req.t('Attendance'),
      active: 'attendance',
      breadcrumbs: [{ label: req.t('Attendance') }],
      canManageAttendance: ['admin', 'manager'].includes(req.session.user.role),
      weekStart,
      weekEnd,
      weekDays,
      today,
      employees: grid,
      employeeChoices,
      employeeFilterId: selectedEmployeeId,
      employeeFilterName: selectedEmployee ? `${selectedEmployee.first_name} ${selectedEmployee.last_name}` : null,
      prevWeek: addDaysISO(weekStart, -7),
      nextWeek: addDaysISO(weekStart, 7),
      thisWeek: weekStartISO(today),
      metrics: {
        headcount: employees.length,
        workedMinutes,
        lateCount,
        lateMinutes,
        earlyLeaveCount,
        earlyLeaveMinutes,
        overtimeMinutes,
        absentCount,
        onTimeCount,
        incompleteCount,
        scheduledCount: completeScheduledAttendance,
        onTimeRate: completeScheduledAttendance ? (onTimeCount / completeScheduledAttendance) * 100 : 0,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/new', async (req, res, next) => {
  try {
    const employeeId = Number.parseInt(req.query.employee_id, 10) || null;
    const date = validDate(req.query.date) ? String(req.query.date).slice(0, 10) : todayISO();
    const assignment = employeeId ? await assignmentFor(employeeId, date) : null;
    let clockIn = `${date}T09:00`;
    let clockOut = `${date}T17:00`;
    if (assignment && shiftWorksOn(assignment, date)) {
      const window = scheduledWindow(date, assignment.start_time, assignment.end_time);
      clockIn = window.start.toISOString().slice(0, 16);
      clockOut = window.end.toISOString().slice(0, 16);
    }
    await renderForm(req, res, 200, {
      title: req.t('Record time'),
      mode: 'create',
      action: basePath,
      row: {
        employee_id: employeeId || '',
        clock_in: datetimeLocalValue(clockIn),
        clock_out: datetimeLocalValue(clockOut),
        notes: '',
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const { errors, data } = await validateAttendance(req.body);
    if (Object.keys(errors).length) {
      return renderForm(req, res, 422, {
        title: req.t('Record time'),
        mode: 'create',
        action: basePath,
        row: req.body,
        errors,
      });
    }
    const assignment = await assignmentFor(data.employee_id, data.work_date);
    const metrics = computeAttendance({
      workDate: data.work_date,
      clockIn: data.clock_in_iso,
      clockOut: data.clock_out_iso,
      assignment,
    });
    const punches = [data.clock_in, data.clock_out].filter(Boolean);
    await withTransaction(async (conn) => {
      const [result] = await conn.query(
        `INSERT INTO attendance_records
           (employee_id, work_date, clock_in, clock_out, shift_id, shift_name,
            scheduled_start, scheduled_end, expected_minutes, worked_minutes,
            late_minutes, early_leave_minutes, overtime_minutes,
            grace_minutes, early_leave_grace_minutes, punctuality,
            source, punch_count, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)`,
        [
          data.employee_id,
          data.work_date,
          data.clock_in,
          data.clock_out,
          metrics.shift_id,
          metrics.shift_name,
          metrics.scheduled_start,
          metrics.scheduled_end,
          metrics.expected_minutes,
          metrics.worked_minutes,
          metrics.late_minutes,
          metrics.early_leave_minutes,
          metrics.overtime_minutes,
          metrics.grace_minutes,
          metrics.early_leave_grace_minutes,
          metrics.punctuality,
          punches.length,
          data.notes,
          req.session.user.id,
        ],
      );
      await savePunches(conn, result.insertId, punches, 'manual');
    });
    req.flash('success', 'Attendance recorded.');
    res.redirect(`${basePath}?week=${weekStartISO(data.work_date)}&employee_id=${data.employee_id}`);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'This employee already has an attendance record for that date.');
      return res.redirect(`${basePath}/new?employee_id=${req.body.employee_id || ''}`);
    }
    next(err);
  }
});

router.get('/import', (req, res) => {
  renderImportPage(req, res, 200);
});

router.post('/import/preview', async (req, res, next) => {
  try {
    const file = req.file;
    if (!file || !file.buffer) {
      req.flash('error', 'Choose a JSON file to import.');
      return res.redirect(`${basePath}/import`);
    }

    let payload;
    try {
      payload = JSON.parse(file.buffer.toString('utf8').replace(/^\uFEFF/, ''));
    } catch {
      return renderImportPage(req, res, 422, {
        errors: ['The uploaded file is not valid JSON.'],
      });
    }

    const parsed = parseAttendanceFile(payload);
    if (parsed.errors.length) {
      return renderImportPage(req, res, 422, {
        errors: parsed.errors,
        warnings: parsed.warnings,
      });
    }

    const clockEmployees = await query(
      `SELECT id, employee_no, first_name, last_name, status, clock_id
         FROM employees
        WHERE clock_id IS NOT NULL AND clock_id <> ''
        ORDER BY last_name, first_name`,
    );
    const employeeIds = clockEmployees.map((employee) => employee.id);
    const assignmentsByEmployee = await assignmentsForEmployees(employeeIds, parsed.dateFrom, parsed.dateTo);
    let existingKeys = new Set();
    if (employeeIds.length) {
      const placeholders = employeeIds.map(() => '?').join(',');
      const existing = await query(
        `SELECT employee_id, work_date FROM attendance_records
          WHERE employee_id IN (${placeholders})
            AND work_date BETWEEN ? AND ?`,
        [...employeeIds, parsed.dateFrom, parsed.dateTo],
      );
      existingKeys = new Set(existing.map((record) => `${record.employee_id}:${String(record.work_date).slice(0, 10)}`));
    }

    const plan = planAttendanceImport({
      parsed,
      employees: clockEmployees,
      assignmentsByEmployee,
      existingKeys,
    });

    req.session.attendanceImport = {
      dateFrom: parsed.dateFrom,
      dateTo: parsed.dateTo,
      fileName: file.originalname || 'attendance.json',
      uploadedAt: Date.now(),
      matched: plan.matched.map((entry) => ({
        employeeId: entry.employee.id,
        records: entry.records,
      })),
      missingEmployeeIds: plan.missing.map((entry) => entry.employee.id),
      unmatchedCount: plan.stats.unmatchedCount,
    };

    res.render('attendance/import-preview', {
      title: req.t('Import preview'),
      active: 'attendance',
      breadcrumbs: [
        { label: req.t('Attendance'), href: basePath },
        { label: req.t('Import attendance'), href: `${basePath}/import` },
        { label: req.t('Preview') },
      ],
      fileName: file.originalname || 'attendance.json',
      plan,
      warnings: parsed.warnings,
      canImport: plan.stats.matchedCount > 0 && plan.stats.recordsToWrite > 0,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/import/confirm', async (req, res) => {
  const payload = req.session.attendanceImport;
  if (!payload || !Array.isArray(payload.matched) || !payload.dateFrom || !payload.dateTo) {
    req.flash('error', 'This import preview expired. Upload the file again.');
    return res.redirect(`${basePath}/import`);
  }
  if (!payload.uploadedAt || Date.now() - payload.uploadedAt > IMPORT_SESSION_MAX_AGE) {
    delete req.session.attendanceImport;
    req.flash('error', 'This import preview expired. Upload the file again.');
    return res.redirect(`${basePath}/import`);
  }

  try {
    const employeeIds = [...new Set([
      ...payload.matched.map((entry) => entry.employeeId),
      ...(payload.missingEmployeeIds || []),
    ])];
    const employees = employeeIds.length
      ? await query(
        `SELECT id, status FROM employees WHERE id IN (${employeeIds.map(() => '?').join(',')})`,
        employeeIds,
      )
      : [];
    const activeIds = new Set(employees.filter((employee) => employee.status !== 'inactive').map((employee) => employee.id));
    const assignmentsByEmployee = await assignmentsForEmployees(employeeIds, payload.dateFrom, payload.dateTo);
    const dates = dateRange(payload.dateFrom, payload.dateTo);
    const userId = req.session.user.id;

    const result = await withTransaction(async (conn) => {
      let existingRows = [];
      if (employeeIds.length) {
        const [rows] = await conn.query(
          `SELECT id, employee_id, work_date FROM attendance_records
            WHERE employee_id IN (${employeeIds.map(() => '?').join(',')})
              AND work_date BETWEEN ? AND ?`,
          [...employeeIds, payload.dateFrom, payload.dateTo],
        );
        existingRows = rows;
      }
      const existingByKey = new Map(
        existingRows.map((record) => [`${record.employee_id}:${String(record.work_date).slice(0, 10)}`, record.id]),
      );
      const touchedEmployees = new Set();
      const touchedDays = new Set();
      let recordsWritten = 0;
      let inserted = 0;
      let updated = 0;
      let incomplete = 0;

      const write = async (employeeId, date, times, assignment) => {
        if (times.length) {
          const metrics = computeAttendanceFromPunches({
            workDate: date,
            punches: times.map((time) => `${date}T${time}Z`),
            assignment,
          });
          if (!metrics) return;
          const key = `${employeeId}:${date}`;
          const written = await writeImportedRecord(conn, {
            employeeId,
            date,
            metrics,
            punches: times.map((time) => `${date} ${time}`),
            existingId: existingByKey.get(key),
            userId,
          });
          if (written.inserted) {
            inserted += 1;
            existingByKey.set(key, written.recordId);
          } else {
            updated += 1;
          }
          recordsWritten += 1;
          if (metrics.punctuality === 'incomplete') incomplete += 1;
          touchedEmployees.add(employeeId);
          touchedDays.add(date);
          return;
        }

        const metrics = computeAttendanceFromPunches({ workDate: date, punches: [], assignment });
        if (!metrics) return;
        const key = `${employeeId}:${date}`;
        const written = await writeImportedRecord(conn, {
          employeeId,
          date,
          metrics,
          punches: [],
          existingId: existingByKey.get(key),
          userId,
        });
        if (written.inserted) {
          inserted += 1;
          existingByKey.set(key, written.recordId);
        } else {
          updated += 1;
        }
        recordsWritten += 1;
        incomplete += 1;
        touchedEmployees.add(employeeId);
        touchedDays.add(date);
      };

      for (const entry of payload.matched) {
        if (!activeIds.has(entry.employeeId)) continue;
        const assignments = assignmentsByEmployee.get(String(entry.employeeId)) || [];
        for (const date of dates) {
          const assignment = assignmentForDate(assignments, date);
          const scheduled = assignment ? shiftWorksOn(assignment, date) : false;
          const times = ((entry.records && entry.records[date]) || [])
            .map((time) => normalizeTime(time))
            .filter(Boolean)
            .sort();
          if (!times.length && !scheduled) continue;
          await write(entry.employeeId, date, times, assignment);
        }
      }

      for (const employeeId of payload.missingEmployeeIds || []) {
        if (!activeIds.has(employeeId)) continue;
        const assignments = assignmentsByEmployee.get(String(employeeId)) || [];
        for (const date of dates) {
          const assignment = assignmentForDate(assignments, date);
          if (!assignment || !shiftWorksOn(assignment, date)) continue;
          await write(employeeId, date, [], assignment);
        }
      }

      return {
        recordsWritten,
        inserted,
        updated,
        incomplete,
        employees: touchedEmployees.size,
        days: touchedDays.size,
      };
    });

    delete req.session.attendanceImport;

    if (!result.recordsWritten) {
      req.flash('warning', 'Nothing to import. The file did not contain clock records or scheduled days.');
      return res.redirect(`${basePath}/import`);
    }

    const unmatched = Number(payload.unmatchedCount || 0);
    let message = 'Imported {records} records for {employees} employees ({inserted} new, {updated} updated).';
    if (result.incomplete && unmatched) {
      message = 'Imported {records} records for {employees} employees ({inserted} new, {updated} updated). {incomplete} days were marked incomplete and {unmatched} clock IDs were not matched.';
    } else if (result.incomplete) {
      message = 'Imported {records} records for {employees} employees ({inserted} new, {updated} updated). {incomplete} days were marked incomplete.';
    } else if (unmatched) {
      message = 'Imported {records} records for {employees} employees ({inserted} new, {updated} updated). {unmatched} clock IDs were not matched.';
    }
    req.flash('success', message, {
      records: result.recordsWritten,
      employees: result.employees,
      inserted: result.inserted,
      updated: result.updated,
      incomplete: result.incomplete,
      unmatched,
    });
    return res.redirect(`${basePath}?week=${weekStartISO(payload.dateFrom)}`);
  } catch (err) {
    console.error('[attendance import]', err);
    req.flash('error', 'The import could not be completed. No records were changed.');
    return res.redirect(`${basePath}/import`);
  }
});

router.post('/import/cancel', (req, res) => {
  delete req.session.attendanceImport;
  req.flash('info', 'Import cancelled.');
  res.redirect(`${basePath}/import`);
});

router.get('/:id(\\d+)/edit', async (req, res, next) => {
  try {
    const record = await one('SELECT * FROM attendance_records WHERE id = ? LIMIT 1', [req.params.id]);
    if (!record) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Attendance record') })), { status: 404 }));
    }
    const punches = await query(
      'SELECT punch_at FROM attendance_punches WHERE attendance_record_id = ? ORDER BY punch_at, id',
      [record.id],
    );
    record.punches = punches.map((punch) => punch.punch_at);
    await renderForm(req, res, 200, {
      title: req.t('Edit attendance'),
      mode: 'edit',
      action: `${basePath}/${record.id}`,
      record,
      row: {
        employee_id: record.employee_id,
        clock_in: datetimeLocalValue(record.clock_in),
        clock_out: datetimeLocalValue(record.clock_out),
        notes: record.notes || '',
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)', async (req, res, next) => {
  try {
    const record = await one('SELECT * FROM attendance_records WHERE id = ? LIMIT 1', [req.params.id]);
    if (!record) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Attendance record') })), { status: 404 }));
    }
    const { errors, data } = await validateAttendance(req.body, record.id);
    if (Object.keys(errors).length) {
      return renderForm(req, res, 422, {
        title: req.t('Edit attendance'),
        mode: 'edit',
        action: `${basePath}/${record.id}`,
        record,
        row: req.body,
        errors,
      });
    }
    const assignment = await assignmentFor(data.employee_id, data.work_date);
    const metrics = computeAttendance({
      workDate: data.work_date,
      clockIn: data.clock_in_iso,
      clockOut: data.clock_out_iso,
      assignment,
    });
    const punches = [data.clock_in, data.clock_out].filter(Boolean);
    await withTransaction(async (conn) => {
      await conn.query(
        `UPDATE attendance_records
            SET employee_id = ?, work_date = ?, clock_in = ?, clock_out = ?,
                shift_id = ?, shift_name = ?, scheduled_start = ?, scheduled_end = ?,
                expected_minutes = ?, worked_minutes = ?, late_minutes = ?,
                early_leave_minutes = ?, overtime_minutes = ?, grace_minutes = ?,
                early_leave_grace_minutes = ?, punctuality = ?,
                source = 'manual', punch_count = ?, notes = ?
          WHERE id = ?`,
        [
          data.employee_id,
          data.work_date,
          data.clock_in,
          data.clock_out,
          metrics.shift_id,
          metrics.shift_name,
          metrics.scheduled_start,
          metrics.scheduled_end,
          metrics.expected_minutes,
          metrics.worked_minutes,
          metrics.late_minutes,
          metrics.early_leave_minutes,
          metrics.overtime_minutes,
          metrics.grace_minutes,
          metrics.early_leave_grace_minutes,
          metrics.punctuality,
          punches.length,
          data.notes,
          record.id,
        ],
      );
      await savePunches(conn, record.id, punches, 'manual');
    });
    req.flash('success', 'Attendance updated.');
    res.redirect(`${basePath}?week=${weekStartISO(data.work_date)}&employee_id=${data.employee_id}`);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'This employee already has an attendance record for that date.');
      return res.redirect(`${basePath}/${req.params.id}/edit`);
    }
    next(err);
  }
});

router.post('/:id(\\d+)/delete', async (req, res, next) => {
  try {
    const record = await one('SELECT id, work_date FROM attendance_records WHERE id = ? LIMIT 1', [req.params.id]);
    if (!record) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Attendance record') })), { status: 404 }));
    }
    await query('DELETE FROM attendance_records WHERE id = ?', [record.id]);
    req.flash('success', 'Attendance deleted.');
    res.redirect(`${basePath}?week=${weekStartISO(record.work_date)}`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.importUpload = importUpload;
