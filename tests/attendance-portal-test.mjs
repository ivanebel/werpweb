/**
 * Database checks for QR attendance punches and clock-import merging.
 *
 * Run against a development database:
 *   npm run test:attendance-portal
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const portal = require('../src/lib/attendancePortal.js');

const suffix = `${Date.now()}`.slice(-8);
let employeeId = null;
let siteId = null;
let shiftId = null;

const cleanup = async () => {
  if (employeeId) await db.query('DELETE FROM employees WHERE id = ?', [employeeId]);
  if (siteId) await db.query('DELETE FROM attendance_sites WHERE id = ?', [siteId]);
  if (shiftId) await db.query('DELETE FROM shifts WHERE id = ?', [shiftId]);
};

(async () => {
  await db.initDb();
  const today = portal.nowInArgentina();

  const shift = await db.query(
    `INSERT INTO shifts (name, start_time, end_time, work_days, grace_minutes, early_leave_grace_minutes, status)
     VALUES (?, '08:00:00', '17:00:00', 'mon,tue,wed,thu,fri,sat,sun', 10, 10, 'active')`,
    [`Portal test shift ${suffix}`],
  );
  shiftId = shift.insertId;

  const employee = await db.query(
    `INSERT INTO employees (employee_no, first_name, last_name, status)
     VALUES (?, 'Portal', 'Tester', 'active')`,
    [`PT-${suffix}`],
  );
  employeeId = employee.insertId;
  await db.query(
    `INSERT INTO employee_shift_assignments
       (employee_id, shift_id, effective_from, effective_to)
     VALUES (?, ?, '2026-01-01', NULL)`,
    [employeeId, shiftId],
  );

  const site = await db.query(
    `INSERT INTO attendance_sites
       (code, name, kind, token, geofence_lat, geofence_lng, radius_m, status)
     VALUES (?, 'Portal test site', 'factory', ?, -33.123456, -58.123456, 150, 'active')`,
    [`PTS-${suffix}`, `token-${suffix}-${'a'.repeat(48)}`.slice(0, 64)],
  );
  siteId = site.insertId;
  const siteRow = await db.one('SELECT * FROM attendance_sites WHERE id = ?', [siteId]);

  const first = await portal.recordWebPunch({
    site: siteRow,
    employeeId,
    geo: { status: 'ok', latitude: -33.1235, longitude: -58.1235, accuracy: 12 },
    ipAddress: '127.0.0.1',
    userAgent: 'attendance-portal-test',
  });
  assert.equal(first.duplicate, false);
  assert.equal(first.action, 'in');
  assert.equal(first.location.location_status, 'ok');
  assert.ok(first.location.distance_m < 150);

  // Move the first punch earlier so the next call is a clock-out rather than
  // a duplicate. The test does not depend on the wall-clock hour.
  await db.query(
    'UPDATE attendance_punches SET punch_at = ? WHERE attendance_record_id = ?',
    [`${today.date} 00:01:00`, first.recordId],
  );

  const second = await portal.recordWebPunch({
    site: siteRow,
    employeeId,
    geo: { status: 'ok', latitude: -33.2, longitude: -58.2, accuracy: 20 },
  });
  assert.equal(second.duplicate, false);
  assert.equal(second.action, 'out');
  assert.equal(second.location.location_status, 'outside');

  let state = await portal.getDayState(employeeId, today.date);
  assert.equal(state.punches.length, 2);
  assert.equal(state.record.source, 'web');
  assert.ok(state.record.clock_in);
  assert.ok(state.record.clock_out);
  assert.equal(state.nextAction, 'in');

  const duplicate = await portal.recordWebPunch({
    site: siteRow,
    employeeId,
    geo: { status: 'denied' },
  });
  assert.equal(duplicate.duplicate, true);
  state = await portal.getDayState(employeeId, today.date);
  assert.equal(state.punches.length, 2);

  // Import merge: an imported punch within two minutes of a web punch is
  // discarded, while a distinct import punch is kept and the record is mixed.
  const mergeDate = '2099-01-02';
  const record = await db.query(
    `INSERT INTO attendance_records
       (employee_id, work_date, source, punch_count, punctuality)
     VALUES (?, ?, 'web', 0, 'incomplete')`,
    [employeeId, mergeDate],
  );
  const recordId = record.insertId;
  await db.query(
    `INSERT INTO attendance_punches (attendance_record_id, punch_at, source)
     VALUES (?, ?, 'web'), (?, ?, 'web')`,
    [recordId, `${mergeDate} 08:00:30`, recordId, `${mergeDate} 17:00:00`],
  );
  const filtered = await portal.filterImportedPunches(
    db.getPool(),
    recordId,
    [`${mergeDate} 08:00:00`, `${mergeDate} 12:00:00`],
  );
  assert.deepEqual(filtered, [`${mergeDate} 12:00:00`]);

  await db.query(
    `INSERT INTO attendance_punches (attendance_record_id, punch_at, source)
     VALUES (?, ?, 'import')`,
    [recordId, filtered[0]],
  );
  const conn = await db.getPool().getConnection();
  try {
    await conn.beginTransaction();
    await portal.refreshAttendanceRecord(conn, { employeeId, workDate: mergeDate });
    await conn.commit();
  } catch (error) {
    await conn.rollback().catch(() => {});
    throw error;
  } finally {
    conn.release();
  }
  const merged = await db.one('SELECT * FROM attendance_records WHERE id = ?', [recordId]);
  assert.equal(merged.source, 'mixed');
  assert.equal(Number(merged.punch_count), 3);

  console.log('Attendance portal database checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup().catch((error) => console.error('cleanup failed:', error.message));
    await db.closeDb().catch(() => {});
  });
