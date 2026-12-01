/**
 * Database checks for incident lifecycle and timeline.
 *
 * Run against a development database:
 *   npm run test:incidents
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const incidents = require('../src/lib/incidents.js');

const suffix = `${Date.now()}`.slice(-8);
const emails = [`incident-reporter-${suffix}@test.local`, `incident-assignee-${suffix}@test.local`];
let reporterId = null;
let assigneeId = null;
let incidentId = null;

const cleanup = async () => {
  if (incidentId) await db.query('DELETE FROM incidents WHERE id = ?', [incidentId]);
  await db.query('DELETE FROM users WHERE email IN (?, ?)', emails);
};

(async () => {
  await db.initDb();

  const reporter = await db.query(
    `INSERT INTO users (name, email, password_hash, role, is_active)
     VALUES ('Incident Reporter', ?, 'x', 'manager', 1)`,
    [emails[0]],
  );
  reporterId = reporter.insertId;
  const assignee = await db.query(
    `INSERT INTO users (name, email, password_hash, role, is_active)
     VALUES ('Incident Assignee', ?, 'x', 'staff', 1)`,
    [emails[1]],
  );
  assigneeId = assignee.insertId;

  const created = await incidents.createIncident({
    userId: reporterId,
    assignedTo: assigneeId,
    values: incidents.normalizeIncidentInput({
      title: 'Cheese line stopped',
      description: 'The thermoformer stopped after a film break.',
      area: 'production',
      severity: 'high',
      occurred_at: '01/12/2026 10:30',
      due_at: '05/12/2026',
    }),
  });
  incidentId = created.id;
  assert.match(created.incident_no, /^INC-\d{4}-\d{4}$/);

  let row = await incidents.loadIncident(incidentId);
  assert.equal(row.title, 'Cheese line stopped');
  assert.equal(row.status, 'open');
  assert.equal(row.severity, 'high');
  assert.equal(Number(row.assigned_to), assigneeId);
  assert.equal(String(row.occurred_at).slice(0, 16), '2026-12-01 10:30');
  assert.equal(row.started_at, null);

  let updates = await db.query(
    'SELECT update_type FROM incident_updates WHERE incident_id = ? ORDER BY id',
    [incidentId],
  );
  assert.deepEqual(updates.map((item) => item.update_type), ['created']);

  await incidents.addIncidentUpdate({
    id: incidentId,
    type: 'note',
    body: 'Checked the film sensor.',
    userId: reporterId,
  });
  await incidents.addIncidentUpdate({
    id: incidentId,
    type: 'work',
    body: 'Replaced the damaged film and restarted the line.',
    minutes: 25,
    userId: assigneeId,
  });
  updates = await db.query(
    'SELECT update_type, minutes_spent, body FROM incident_updates WHERE incident_id = ? ORDER BY id',
    [incidentId],
  );
  assert.equal(updates.length, 3);
  assert.equal(updates[2].update_type, 'work');
  assert.equal(Number(updates[2].minutes_spent), 25);

  await incidents.assignIncident({
    id: incidentId,
    assignedTo: reporterId,
    userId: reporterId,
    note: 'Taking over the follow-up.',
  });
  row = await incidents.loadIncident(incidentId);
  assert.equal(Number(row.assigned_to), reporterId);

  await incidents.changeIncidentStatus({
    id: incidentId,
    status: 'in_progress',
    userId: reporterId,
    note: 'Started working on it.',
  });
  row = await incidents.loadIncident(incidentId);
  assert.equal(row.status, 'in_progress');
  assert.ok(row.started_at);

  await assert.rejects(
    incidents.changeIncidentStatus({ id: incidentId, status: 'resolved', userId: reporterId }),
    /resolution is required/i,
  );

  await incidents.changeIncidentStatus({
    id: incidentId,
    status: 'resolved',
    userId: reporterId,
    resolution: 'Replaced the film and verified ten packages.',
  });
  row = await incidents.loadIncident(incidentId);
  assert.equal(row.status, 'resolved');
  assert.ok(row.resolved_at);
  assert.match(row.resolution, /Replaced the film/);

  await incidents.changeIncidentStatus({ id: incidentId, status: 'closed', userId: reporterId });
  row = await incidents.loadIncident(incidentId);
  assert.equal(row.status, 'closed');
  assert.ok(row.closed_at);

  await incidents.changeIncidentStatus({
    id: incidentId,
    status: 'in_progress',
    userId: reporterId,
    note: 'Reopened to check recurrence.',
  });
  row = await incidents.loadIncident(incidentId);
  assert.equal(row.status, 'in_progress');
  assert.equal(row.resolved_at, null);
  assert.equal(row.closed_at, null);
  assert.equal(row.resolution, null);

  await incidents.updateIncident({
    id: incidentId,
    userId: reporterId,
    values: incidents.normalizeIncidentInput({
      title: 'Cheese line stopped and restarted',
      description: 'The thermoformer stopped after a film break. The line was restarted.',
      area: 'maintenance',
      severity: 'critical',
    }),
  });
  row = await incidents.loadIncident(incidentId);
  assert.equal(row.severity, 'critical');
  assert.equal(row.area, 'maintenance');
  updates = await db.query(
    'SELECT update_type FROM incident_updates WHERE incident_id = ? ORDER BY id',
    [incidentId],
  );
  assert.ok(updates.some((item) => item.update_type === 'updated'));
  assert.ok(updates.some((item) => item.update_type === 'severity_change'));

  await incidents.changeIncidentStatus({
    id: incidentId,
    status: 'cancelled',
    userId: reporterId,
    reason: 'Duplicate of another incident.',
  });
  row = await incidents.loadIncident(incidentId);
  assert.equal(row.status, 'cancelled');
  assert.ok(row.cancelled_at);
  await assert.rejects(
    incidents.changeIncidentStatus({ id: incidentId, status: 'in_progress', userId: reporterId }),
    /invalid status transition/i,
  );

  await incidents.deleteIncident(incidentId);
  const remaining = await db.query(
    'SELECT COUNT(*) AS total FROM incident_updates WHERE incident_id = ?',
    [incidentId],
  );
  assert.equal(Number(remaining[0].total), 0);
  incidentId = null;

  console.log('Incident database checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup().catch((error) => console.error('cleanup failed:', error.message));
    await db.closeDb().catch(() => {});
  });
