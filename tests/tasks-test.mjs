/**
 * Task schedule and database checks.
 *
 * Run after applying the schema:
 *   npm run test:tasks
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const tasks = require('../src/lib/tasks.js');
const { todayISO, addDaysISO } = require('../src/lib/helpers.js');

const created = [];

// ------------------------------------------------------------ pure schedule
assert.deepEqual(
  tasks.occurrenceDates(
    { recurrence_unit: 'week', recurrence_interval: 1, weekday: 1, start_date: '2026-12-07' },
    '2026-12-31',
  ),
  ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'],
);

assert.deepEqual(
  tasks.occurrenceDates(
    { recurrence_unit: 'month', recurrence_interval: 6, start_date: '2026-01-15' },
    '2027-12-31',
  ),
  ['2026-01-15', '2026-07-15', '2027-01-15', '2027-07-15'],
);

// January 31 clamps to the last day of shorter months.
assert.deepEqual(
  tasks.occurrenceDates(
    { recurrence_unit: 'month', recurrence_interval: 1, start_date: '2026-01-31' },
    '2026-04-30',
  ),
  ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'],
);

assert.deepEqual(
  tasks.occurrenceDates(
    { recurrence_unit: 'day', recurrence_interval: 3, start_date: '2026-12-01' },
    '2026-12-10',
  ),
  ['2026-12-01', '2026-12-04', '2026-12-07', '2026-12-10'],
);

assert.deepEqual(
  tasks.occurrenceDates(
    { recurrence_unit: 'day', recurrence_interval: 1, start_date: '2026-12-01', end_date: '2026-12-03' },
    '2026-12-31',
  ),
  ['2026-12-01', '2026-12-02', '2026-12-03'],
);

// One-time tasks materialize their single date even when it is in the future.
assert.deepEqual(
  tasks.occurrenceDates({ recurrence_unit: 'none', start_date: '2027-06-01' }, '2026-12-03'),
  ['2027-06-01'],
);

// A future recurring task has no materialized dates yet.
assert.deepEqual(
  tasks.occurrenceDates(
    { recurrence_unit: 'month', recurrence_interval: 1, start_date: '2027-06-01' },
    '2026-12-03',
  ),
  [],
);

// Weekly start dates snap forward to the selected weekday.
const weekly = tasks.normalizeTaskInput({
  title: 'Supplier order',
  recurrence_unit: 'week',
  recurrence_interval: 1,
  weekday: '1',
  start_date: '03/12/2026', // Thursday
});
assert.equal(weekly.start_date, '2026-12-07'); // following Monday
assert.equal(weekly.weekday, 1);
assert.equal(tasks.recurrenceLabel(weekly, (key, params) => {
  if (key === 'Every week on {weekday}') return `Every week on ${params.weekday}`;
  return key;
}), 'Every week on Monday');

const monthly = tasks.normalizeTaskInput({
  title: 'Oil level',
  recurrence_unit: 'month',
  recurrence_interval: 1,
  start_date: '31/01/2026',
});
assert.equal(monthly.start_date, '2026-01-31');
assert.equal(monthly.end_date, null);

// --------------------------------------------------------------- database
(async () => {
  await db.initDb();

  const dailyValues = tasks.normalizeTaskInput({
    title: 'Tasks test daily',
    description: 'Temporary task',
    area: 'maintenance',
    priority: 'high',
    recurrence_unit: 'day',
    recurrence_interval: 1,
    start_date: addDaysISO(todayISO(), -7),
    status: 'active',
  });
  assert.deepEqual(tasks.validateTaskInput(dailyValues), {});

  const createdTask = await tasks.createTask({ values: dailyValues, userId: null });
  created.push(createdTask.id);

  const countFor = async (id) => {
    const rows = await db.query(
      'SELECT status, COUNT(*) AS total FROM task_occurrences WHERE task_id = ? GROUP BY status',
      [id],
    );
    return Object.fromEntries(rows.map((row) => [row.status, Number(row.total)]));
  };

  let counts = await countFor(createdTask.id);
  assert.equal(counts.pending, 38); // Seven days ago through the 30-day horizon, inclusive.

  // Running the materializer repeatedly must not duplicate dates.
  await tasks.ensureAllTaskOccurrences();
  await tasks.ensureAllTaskOccurrences();
  counts = await countFor(createdTask.id);
  assert.equal(counts.pending, 38);

  const [firstOccurrence] = await db.query(
    "SELECT * FROM task_occurrences WHERE task_id = ? AND status = 'pending' ORDER BY due_date LIMIT 1",
    [createdTask.id],
  );
  await tasks.completeOccurrence({
    id: firstOccurrence.id,
    userId: null,
    notes: 'Checked and topped up.',
  });
  counts = await countFor(createdTask.id);
  assert.equal(counts.pending, 37);
  assert.equal(counts.completed, 1);
  let completed = await db.one('SELECT * FROM task_occurrences WHERE id = ?', [firstOccurrence.id]);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.completion_notes, 'Checked and topped up.');
  assert.ok(completed.completed_at);

  // Completing twice is rejected instead of double-counting history.
  await assert.rejects(
    () => tasks.completeOccurrence({ id: firstOccurrence.id, userId: null }),
    /already completed/i,
  );

  await tasks.reopenOccurrence(firstOccurrence.id);
  completed = await db.one('SELECT * FROM task_occurrences WHERE id = ?', [firstOccurrence.id]);
  assert.equal(completed.status, 'pending');
  assert.equal(completed.completed_at, null);

  // Complete one occurrence again and verify a schedule change keeps history.
  await tasks.completeOccurrence({ id: firstOccurrence.id, userId: null, notes: 'Done.' });
  const weeklyValues = tasks.normalizeTaskInput({
    title: 'Tasks test daily',
    description: 'Temporary task',
    area: 'maintenance',
    priority: 'high',
    recurrence_unit: 'week',
    recurrence_interval: 1,
    weekday: String(tasks.weekdayOf(todayISO())),
    start_date: addDaysISO(todayISO(), -7),
    status: 'active',
  });
  await tasks.updateTask({ id: createdTask.id, values: weeklyValues });
  counts = await countFor(createdTask.id);
  assert.equal(counts.completed, 1);
  assert.ok(counts.pending >= 1);
  const pendingAfterUpdate = await db.query(
    "SELECT due_date FROM task_occurrences WHERE task_id = ? AND status = 'pending' ORDER BY due_date",
    [createdTask.id],
  );
  for (const row of pendingAfterUpdate) {
    assert.equal(tasks.weekdayOf(String(row.due_date).slice(0, 10)), weeklyValues.weekday);
  }

  await tasks.setTaskStatus(createdTask.id, 'inactive');
  counts = await countFor(createdTask.id);
  assert.equal(counts.pending, undefined);
  assert.equal(counts.completed, 1);

  await tasks.setTaskStatus(createdTask.id, 'active');
  counts = await countFor(createdTask.id);
  assert.ok(counts.pending >= 1);
  assert.equal(counts.completed, 1);

  const loaded = await tasks.loadTask(createdTask.id);
  assert.equal(loaded.title, 'Tasks test daily');
  assert.ok(loaded.next_due);

  // One-time task generates exactly one occurrence and survives re-runs.
  const oneTimeValues = tasks.normalizeTaskInput({
    title: 'Tasks test one-time',
    area: 'administration',
    recurrence_unit: 'none',
    start_date: addDaysISO(todayISO(), 10),
    status: 'active',
  });
  const oneTime = await tasks.createTask({ values: oneTimeValues, userId: null });
  created.push(oneTime.id);
  await tasks.ensureAllTaskOccurrences();
  const oneTimeRows = await db.query('SELECT * FROM task_occurrences WHERE task_id = ?', [oneTime.id]);
  assert.equal(oneTimeRows.length, 1);
  assert.equal(String(oneTimeRows[0].due_date).slice(0, 10), addDaysISO(todayISO(), 10));

  // Deleting the definition removes its history.
  await tasks.deleteTask(createdTask.id);
  const remaining = await db.query('SELECT COUNT(*) AS total FROM task_occurrences WHERE task_id = ?', [createdTask.id]);
  assert.equal(Number(remaining[0].total), 0);

  console.log('Task checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const id of created) {
      await db.query('DELETE FROM tasks WHERE id = ?', [id]).catch(() => {});
    }
    await db.closeDb().catch(() => {});
  });
