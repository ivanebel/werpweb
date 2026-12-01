/**
 * Unit checks for incident status rules and input parsing.
 *
 * These do not touch the database. Run with:
 *   npm run test:incidents-unit
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const incidents = require('../src/lib/incidents.js');

assert.equal(incidents.canTransition('open', 'in_progress'), true);
assert.equal(incidents.canTransition('open', 'waiting'), true);
assert.equal(incidents.canTransition('open', 'resolved'), false);
assert.equal(incidents.canTransition('in_progress', 'resolved'), true);
assert.equal(incidents.canTransition('resolved', 'closed'), true);
assert.equal(incidents.canTransition('resolved', 'in_progress'), true);
assert.equal(incidents.canTransition('closed', 'in_progress'), true);
assert.equal(incidents.canTransition('cancelled', 'in_progress'), false);
assert.equal(incidents.canTransition('resolved', 'cancelled'), false);

assert.deepEqual(incidents.nextStatuses('open'), ['in_progress', 'waiting', 'cancelled']);
assert.deepEqual(incidents.nextStatuses('resolved'), ['closed', 'in_progress']);
assert.deepEqual(incidents.nextStatuses('cancelled'), []);

assert.equal(incidents.parseDateInput('01/12/2026'), '2026-12-01');
assert.equal(incidents.parseDateInput('2026-12-01'), '2026-12-01');
assert.equal(incidents.parseDateInput('31/02/2026'), null);
assert.equal(incidents.parseDateInput(''), null);

assert.equal(incidents.parseDateTimeInput('01/12/2026 14:30'), '2026-12-01 14:30:00');
assert.equal(incidents.parseDateTimeInput('2026-12-01T14:30'), '2026-12-01 14:30:00');
assert.equal(incidents.parseDateTimeInput('01/12/2026'), '2026-12-01 00:00:00');
assert.equal(incidents.parseDateTimeInput('01/12/2026 25:00'), null);
assert.equal(incidents.parseDateTimeInput('not a date'), null);

const values = incidents.normalizeIncidentInput({
  title: '  Line stopped  ',
  description: '  Packaging film broke  ',
  area: 'production',
  severity: 'critical',
  occurred_at: '01/12/2026 08:15',
  due_at: '02/12/2026',
});
assert.equal(values.title, 'Line stopped');
assert.equal(values.description, 'Packaging film broke');
assert.equal(values.area, 'production');
assert.equal(values.severity, 'critical');
assert.equal(values.occurred_at, '01/12/2026 08:15');
assert.equal(values.due_at, '02/12/2026');

assert.deepEqual(incidents.validateIncidentInput(values), {});
const missing = incidents.validateIncidentInput(incidents.normalizeIncidentInput({}));
assert.ok(missing.title);
assert.ok(missing.description);
const invalidDate = incidents.validateIncidentInput(incidents.normalizeIncidentInput({
  title: 'Title',
  description: 'Description',
  occurred_at: 'not a date',
  due_at: '31/02/2026',
}));
assert.ok(invalidDate.occurred_at);
assert.ok(invalidDate.due_at);

const meta = incidents.localizedMeta((key) => key);
assert.equal(meta.status.open.label, 'Open');
assert.equal(meta.severity.critical.tone, 'error');
assert.equal(meta.area.pos.label, 'POS');
assert.equal(meta.update.work.label, 'Work performed');
const metaEs = incidents.localizedMeta((key) => key, 'es-AR');
assert.equal(metaEs.status.open.label, 'Incident status open');

console.log('Incident unit checks passed');
