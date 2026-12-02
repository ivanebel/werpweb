'use strict';

const { query, one, withTransaction } = require('../db');
const { computeAttendanceFromPunches } = require('./attendance');

const ATTENDANCE_TIMEZONE = 'America/Argentina/Buenos_Aires';
const DUPLICATE_WINDOW_SECONDS = 60;
const IMPORT_DUPLICATE_WINDOW_SECONDS = 120;

function nowInArgentina() {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: ATTENDANCE_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const date = `${values.year}-${values.month}-${values.day}`;
  return {
    date,
    datetime: `${date} ${values.hour}:${values.minute}:${values.second}`,
    time: `${values.hour}:${values.minute}`,
  };
}

function roundDistance(value) {
  return Math.max(0, Math.round(Number(value) || 0));
}

function distanceMeters(lat1, lng1, lat2, lng2) {
  const raw = [lat1, lng1, lat2, lng2];
  if (raw.some((value) => value === null || value === undefined || value === '')) return null;
  const values = raw.map((value) => Number(value));
  if (values.some((value) => !Number.isFinite(value))) return null;
  const [aLat, aLng, bLat, bLng] = values;
  const toRad = (degrees) => degrees * Math.PI / 180;
  const earth = 6371000;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return roundDistance(2 * earth * Math.asin(Math.min(1, Math.sqrt(h))));
}

function nextActionFromPunches(punches) {
  return (Array.isArray(punches) ? punches.length : 0) % 2 === 0 ? 'in' : 'out';
}

function parseDbDateTime(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  return new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] || '00'}Z`);
}

function toDbDateTime(value) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().replace('T', ' ').slice(0, 19);
}

function punchSourceSummary(sources) {
  const unique = new Set(sources.filter(Boolean));
  if (!unique.size) return null;
  if (unique.size > 1) return 'mixed';
  if (unique.has('web')) return 'web';
  if (unique.has('import')) return 'import';
  return 'manual';
}

async function loadPunches(conn, recordId) {
  const [rows] = await conn.query(
    `SELECT id, punch_at, source, site_id, latitude, longitude, accuracy_m, distance_m,
            location_status, ip_address, user_agent
       FROM attendance_punches
      WHERE attendance_record_id = ?
      ORDER BY punch_at ASC, id ASC`,
    [recordId],
  );
  return rows;
}

async function loadAssignment(conn, employeeId, workDate) {
  const [rows] = await conn.query(
    `SELECT a.*, s.name AS shift_name, s.start_time, s.end_time, s.work_days,
            s.grace_minutes, s.early_leave_grace_minutes
       FROM employee_shift_assignments a
       JOIN shifts s ON s.id = a.shift_id
      WHERE a.employee_id = ?
        AND a.effective_from <= ?
        AND (a.effective_to IS NULL OR a.effective_to >= ?)
      ORDER BY a.effective_from DESC
      LIMIT 1`,
    [employeeId, workDate, workDate],
  );
  return rows[0] || null;
}

async function refreshAttendanceRecord(conn, { employeeId, workDate }) {
  const [recordRows] = await conn.query(
    'SELECT * FROM attendance_records WHERE employee_id = ? AND work_date = ? FOR UPDATE',
    [employeeId, workDate],
  );
  const record = recordRows[0];
  if (!record) return null;

  const punches = await loadPunches(conn, record.id);
  let punchValues = punches.map((punch) => punch.punch_at);
  if (!punchValues.length) {
    punchValues = [record.clock_in, record.clock_out].filter(Boolean);
  }
  const assignment = await loadAssignment(conn, employeeId, workDate);
  const metrics = computeAttendanceFromPunches({
    workDate,
    punches: punchValues,
    assignment,
  });
  if (!metrics) return null;

  const source = punchSourceSummary(punches.map((punch) => punch.source))
    || record.source
    || 'manual';

  await conn.query(
    `UPDATE attendance_records
        SET clock_in = ?, clock_out = ?, shift_id = ?, shift_name = ?,
            scheduled_start = ?, scheduled_end = ?, expected_minutes = ?,
            worked_minutes = ?, late_minutes = ?, early_leave_minutes = ?,
            overtime_minutes = ?, grace_minutes = ?, early_leave_grace_minutes = ?,
            punctuality = ?, source = ?, punch_count = ?
      WHERE id = ?`,
    [
      toDbDateTime(metrics.clock_in),
      toDbDateTime(metrics.clock_out),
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
      source,
      punchValues.length,
      record.id,
    ],
  );

  return {
    recordId: record.id,
    punchCount: punchValues.length,
    source,
    metrics,
  };
}

async function filterImportedPunches(conn, recordId, punches) {
  if (!punches.length) return [];
  const [existing] = await conn.query(
    `SELECT punch_at
       FROM attendance_punches
      WHERE attendance_record_id = ? AND source <> 'import'`,
    [recordId],
  );
  if (!existing.length) return punches;
  const anchors = existing
    .map((row) => parseDbDateTime(row.punch_at))
    .filter(Boolean)
    .map((date) => date.getTime());
  return punches.filter((value) => {
    const date = parseDbDateTime(value);
    if (!date) return true;
    return !anchors.some((anchor) => Math.abs(anchor - date.getTime()) <= IMPORT_DUPLICATE_WINDOW_SECONDS * 1000);
  });
}

async function getOrCreateDayRecord(conn, { employeeId, workDate }) {
  const [rows] = await conn.query(
    'SELECT * FROM attendance_records WHERE employee_id = ? AND work_date = ? FOR UPDATE',
    [employeeId, workDate],
  );
  if (rows.length) return rows[0];
  const [result] = await conn.query(
    `INSERT INTO attendance_records
       (employee_id, work_date, source, punch_count, punctuality)
     VALUES (?, ?, 'web', 0, 'incomplete')`,
    [employeeId, workDate],
  );
  const [created] = await conn.query('SELECT * FROM attendance_records WHERE id = ?', [result.insertId]);
  return created[0];
}

function locationFor(site, geo) {
  const status = String(geo && geo.status || 'unavailable');
  const latitude = Number(geo && geo.latitude);
  const longitude = Number(geo && geo.longitude);
  const accuracy = Number(geo && geo.accuracy);
  const hasPoint = geo
    && geo.latitude !== null && geo.latitude !== undefined && geo.latitude !== ''
    && geo.longitude !== null && geo.longitude !== undefined && geo.longitude !== ''
    && Number.isFinite(latitude) && Number.isFinite(longitude);
  const siteHasPoint = site
    && site.geofence_lat !== null && site.geofence_lat !== undefined && site.geofence_lat !== ''
    && site.geofence_lng !== null && site.geofence_lng !== undefined && site.geofence_lng !== ''
    && Number.isFinite(Number(site.geofence_lat)) && Number.isFinite(Number(site.geofence_lng));
  if (!siteHasPoint) {
    return {
      latitude: hasPoint ? latitude : null,
      longitude: hasPoint ? longitude : null,
      accuracy_m: Number.isFinite(accuracy) ? Math.round(accuracy) : null,
      distance_m: null,
      location_status: 'no_geofence',
    };
  }
  if (!hasPoint) {
    return {
      latitude: null,
      longitude: null,
      accuracy_m: null,
      distance_m: null,
      location_status: status === 'denied' ? 'denied' : 'unavailable',
    };
  }
  const distance = distanceMeters(latitude, longitude, site.geofence_lat, site.geofence_lng);
  const radius = Math.max(0, Number(site.radius_m) || 0);
  return {
    latitude,
    longitude,
    accuracy_m: Number.isFinite(accuracy) ? Math.round(accuracy) : null,
    distance_m: distance,
    location_status: distance !== null && distance <= radius ? 'ok' : 'outside',
  };
}

async function getDayState(employeeId, workDate) {
  const record = await one(
    'SELECT * FROM attendance_records WHERE employee_id = ? AND work_date = ? LIMIT 1',
    [employeeId, workDate],
  );
  if (!record) return { record: null, punches: [], nextAction: 'in', lastPunch: null };
  const punches = await query(
    `SELECT id, punch_at, source, site_id, latitude, longitude, accuracy_m, distance_m,
            location_status
       FROM attendance_punches
      WHERE attendance_record_id = ?
      ORDER BY punch_at ASC, id ASC`,
    [record.id],
  );
  return {
    record,
    punches,
    nextAction: nextActionFromPunches(punches),
    lastPunch: punches.length ? punches[punches.length - 1] : null,
  };
}

async function recordWebPunch({ site, employeeId, geo = {}, ipAddress = null, userAgent = null }) {
  const now = nowInArgentina();
  return withTransaction(async (conn) => {
    const record = await getOrCreateDayRecord(conn, { employeeId, workDate: now.date });
    const punches = await loadPunches(conn, record.id);
    const last = punches[punches.length - 1] || null;
    if (last) {
      const lastDate = parseDbDateTime(last.punch_at);
      const nowDate = parseDbDateTime(now.datetime);
      if (lastDate && nowDate && Math.abs(nowDate.getTime() - lastDate.getTime()) <= DUPLICATE_WINDOW_SECONDS * 1000) {
        return {
          duplicate: true,
          lastPunch: last,
          nextAction: nextActionFromPunches(punches),
          punchAt: now.datetime,
          recordId: record.id,
        };
      }
    }

    const action = nextActionFromPunches(punches);
    const location = locationFor(site, geo);
    await conn.query(
      `INSERT INTO attendance_punches
         (attendance_record_id, punch_at, source, site_id, latitude, longitude, accuracy_m,
          distance_m, location_status, ip_address, user_agent)
       VALUES (?, ?, 'web', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        now.datetime,
        site.id,
        location.latitude,
        location.longitude,
        location.accuracy_m,
        location.distance_m,
        location.location_status,
        ipAddress ? String(ipAddress).slice(0, 45) : null,
        userAgent ? String(userAgent).slice(0, 255) : null,
      ],
    );
    const refreshed = await refreshAttendanceRecord(conn, {
      employeeId,
      workDate: now.date,
    });
    return {
      duplicate: false,
      action,
      punchAt: now.datetime,
      recordId: record.id,
      record: refreshed,
      location,
    };
  });
}

module.exports = {
  ATTENDANCE_TIMEZONE,
  DUPLICATE_WINDOW_SECONDS,
  IMPORT_DUPLICATE_WINDOW_SECONDS,
  nowInArgentina,
  distanceMeters,
  nextActionFromPunches,
  parseDbDateTime,
  toDbDateTime,
  punchSourceSummary,
  locationFor,
  refreshAttendanceRecord,
  filterImportedPunches,
  getDayState,
  recordWebPunch,
};
