/**
 * Unit checks for the attendance portal helpers.
 *
 * These do not touch the database. Run with:
 *   npm run test:attendance-portal-unit
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const portal = require('../src/lib/attendancePortal.js');

assert.match(portal.nowInArgentina().date, /^\d{4}-\d{2}-\d{2}$/);
assert.match(portal.nowInArgentina().datetime, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

assert.equal(portal.distanceMeters(0, 0, 0, 0), 0);
assert.ok(portal.distanceMeters(0, 0, 0, 0.001) > 100);
assert.ok(portal.distanceMeters(0, 0, 0, 0.001) < 120);
assert.equal(portal.distanceMeters(null, 0, 0, 0), null);

assert.equal(portal.nextActionFromPunches([]), 'in');
assert.equal(portal.nextActionFromPunches(['2026-12-01 08:00:00']), 'out');
assert.equal(portal.nextActionFromPunches(['2026-12-01 08:00:00', '2026-12-01 17:00:00']), 'in');

assert.equal(portal.punchSourceSummary([]), null);
assert.equal(portal.punchSourceSummary(['web']), 'web');
assert.equal(portal.punchSourceSummary(['import']), 'import');
assert.equal(portal.punchSourceSummary(['manual']), 'manual');
assert.equal(portal.punchSourceSummary(['web', 'import']), 'mixed');
assert.equal(portal.punchSourceSummary(['web', 'manual']), 'mixed');

assert.equal(portal.toDbDateTime(portal.parseDbDateTime('2026-12-01 08:15:00')), '2026-12-01 08:15:00');

const site = { geofence_lat: -33.123456, geofence_lng: -58.123456, radius_m: 150 };
const inside = portal.locationFor(site, {
  status: 'ok',
  latitude: -33.1235,
  longitude: -58.1235,
  accuracy: 12,
});
assert.equal(inside.location_status, 'ok');
assert.ok(inside.distance_m < 150);
assert.equal(inside.accuracy_m, 12);

const outside = portal.locationFor(site, {
  status: 'ok',
  latitude: -33.2,
  longitude: -58.2,
  accuracy: 20,
});
assert.equal(outside.location_status, 'outside');
assert.ok(outside.distance_m > 150);

const denied = portal.locationFor(site, { status: 'denied' });
assert.equal(denied.location_status, 'denied');
assert.equal(denied.latitude, null);
assert.equal(denied.distance_m, null);

const noGeofence = portal.locationFor(
  { geofence_lat: null, geofence_lng: null, radius_m: 0 },
  { status: 'ok', latitude: -33.1, longitude: -58.1, accuracy: 10 },
);
assert.equal(noGeofence.location_status, 'no_geofence');
assert.equal(noGeofence.latitude, -33.1);

console.log('Attendance portal unit checks passed');
