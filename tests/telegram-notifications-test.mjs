/**
 * Telegram notification checks.
 *
 * Run after applying the schema:
 *   npm run test:telegram-notifications
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const notifications = require('../src/lib/telegram/notifications.js');

const suffix = `${Date.now()}`.slice(-8);
const prefix = `TG-NOTIFY-${suffix}`;
const createdUsers = [];
const createdTasks = [];

// ------------------------------------------------------------------- helpers
assert.deepEqual(notifications.parseNotifyTime('08:30'), { hour: 8, minute: 30 });
assert.deepEqual(notifications.parseNotifyTime('not-a-time'), { hour: 8, minute: 0 });
assert.deepEqual(notifications.parseNotifyTime('25:99'), { hour: 8, minute: 0 });
assert.equal(notifications.localDateISO(new Date(2026, 11, 4, 23, 30)), '2026-12-04');
assert.equal(notifications.weekdayNumber(new Date(2026, 11, 4)), 5); // Friday
assert.equal(notifications.weekdayNumber(new Date(2026, 11, 6)), 7); // Sunday
assert.equal(notifications.weekdayNumber(new Date(2026, 11, 7)), 1); // Monday
assert.equal(notifications.isAfterNotifyTime(new Date(2026, 11, 4, 8, 0), '08:00'), true);
assert.equal(notifications.isAfterNotifyTime(new Date(2026, 11, 4, 7, 59), '08:00'), false);

const reminder = notifications.renderTaskReminder({
  name: 'Ana <Admin>',
  today: '2026-12-04',
  own: [
    { title: 'Cambiar <filtro>', dueDate: '2026-12-03' },
    { title: 'Control de aceite', dueDate: '2026-12-04' },
  ],
  unassigned: [{ title: 'Limpiar tanque', dueDate: '2026-12-02', owner: 'Pedro' }],
  appUrl: 'https://erp.example.com',
});
assert.match(reminder, /Recordatorio de tareas/);
assert.match(reminder, /Vencidas/);
assert.match(reminder, /Para hoy/);
assert.match(reminder, /Sin responsable/);
assert.ok(reminder.includes('&lt;filtro&gt;'), 'title should be HTML escaped');
assert.ok(!reminder.includes('<filtro>'), 'raw HTML must not leak');
assert.ok(reminder.includes('Pedro'));
assert.ok(reminder.includes('https://erp.example.com/tasks'));

const daily = notifications.renderDailySummary({
  date: '2026-12-04',
  currency: 'USD',
  tasks: { overdue: 2, dueToday: 1, nextWeek: 5, completedToday: 3 },
  lowStock: 4,
  openIncidents: 2,
  activeProduction: 3,
  overdueInvoices: { count: 1, total: 1234.5 },
  appUrl: 'https://erp.example.com',
});
assert.match(daily, /Resumen diario/);
assert.match(daily, /2 vencidas · 1 para hoy · 5 próximas/);
assert.match(daily, /Completadas hoy: 3/);
assert.match(daily, /Stock bajo: 4/);
assert.match(daily, /Facturas vencidas: 1/);
assert.ok(daily.includes('https://erp.example.com/dashboard'));

const weekly = notifications.renderWeeklySummary({
  date: '2026-12-04',
  currency: 'USD',
  tasks: { completedWeek: 12, pending: 8, overdue: 2 },
  sales: { count: 5, total: 5000 },
  pos: { count: 23, total: 800 },
  lowStock: 4,
  openIncidents: 2,
  newIncidents: 1,
  production: { active: 3, completedWeek: 2 },
  appUrl: 'https://erp.example.com',
});
assert.match(weekly, /Resumen semanal/);
assert.match(weekly, /Tareas completadas: 12/);
assert.match(weekly, /Ventas POS: 23/);
assert.match(weekly, /Producción: 3 activas · 2 completadas/);

// -------------------------------------------------------------------- database
async function createUser(name, role) {
  const email = `${prefix}-${createdUsers.length + 1}@test.local`;
  const result = await db.query(
    'INSERT INTO users (name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)',
    [name, email, 'not-used', role],
  );
  createdUsers.push({ id: Number(result.insertId), email, role });
  return Number(result.insertId);
}

async function createTask({ title, assignedTo = null, dueDate }) {
  const result = await db.query(
    `INSERT INTO tasks
       (title, description, area, priority, recurrence_unit, recurrence_interval,
        start_date, status, assigned_to)
     VALUES (?, 'Temporary notification test', 'maintenance', 'high', 'none', 1, ?, 'active', ?)`,
    [title, dueDate, assignedTo],
  );
  const taskId = Number(result.insertId);
  createdTasks.push(taskId);
  await db.query(
    'INSERT INTO task_occurrences (task_id, due_date, assigned_to) VALUES (?, ?, ?)',
    [taskId, dueDate, assignedTo],
  );
  return taskId;
}

(async () => {
  await db.initDb();

  const assignee = await createUser('Notify Assignee', 'staff');
  const manager = await createUser('Notify Manager', 'manager');
  const optedOut = await createUser('Notify Opted Out', 'staff');
  const unlinked = await createUser('Notify Unlinked', 'staff');

  const telegramBase = 800000000000 + Number(suffix.slice(-6));
  const linkUser = async (userId, index) => {
    await db.query(
      `INSERT INTO telegram_links
         (user_id, telegram_user_id, chat_id, username, first_name, linked_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, NOW(), NOW())`,
      [userId, telegramBase + index, telegramBase + 100 + index, `notify_${index}`, 'Notify'],
    );
  };
  await linkUser(assignee, 1);
  await linkUser(manager, 2);
  await linkUser(optedOut, 3);

  await notifications.savePreferences(assignee, { task_reminders: '1', daily_summary: '0', weekly_summary: '0' });
  await notifications.savePreferences(manager, { task_reminders: '1', daily_summary: '1', weekly_summary: '1' });
  await notifications.savePreferences(optedOut, { task_reminders: '0', daily_summary: '0', weekly_summary: '0' });

  const assigneePrefs = await notifications.loadPreferences(assignee);
  assert.equal(assigneePrefs.task_reminders, 1);
  assert.equal(assigneePrefs.daily_summary, 0);
  const managerPrefs = await notifications.loadPreferences(manager);
  assert.equal(managerPrefs.weekly_summary, 1);

  await createTask({ title: `${prefix} assigned today`, assignedTo: assignee, dueDate: '2026-12-04' });
  await createTask({ title: `${prefix} unassigned overdue`, dueDate: '2026-12-02' });
  await createTask({ title: `${prefix} unlinked assignee`, assignedTo: unlinked, dueDate: '2026-12-04' });
  await createTask({ title: `${prefix} opted out`, assignedTo: optedOut, dueDate: '2026-12-04' });

  const allRecipients = await notifications.loadRecipients();
  const tempIds = new Set(createdUsers.map((user) => user.id));
  const recipients = allRecipients.filter((row) => tempIds.has(row.user_id));
  assert.equal(recipients.length, 3);

  const messages = await notifications.collectTaskReminders({ recipients });
  const assigneeMessage = messages.find((row) => row.user_id === assignee);
  const managerMessage = messages.find((row) => row.user_id === manager);
  const optedOutMessage = messages.find((row) => row.user_id === optedOut);

  assert.ok(assigneeMessage, 'assignee should receive a reminder');
  assert.match(assigneeMessage.text, new RegExp(`${prefix} assigned today`));
  assert.ok(!assigneeMessage.text.includes(`${prefix} unassigned overdue`), 'assignee must not get unassigned tasks');

  assert.ok(managerMessage, 'manager should receive unassigned tasks');
  assert.match(managerMessage.text, new RegExp(`${prefix} unassigned overdue`));
  assert.match(managerMessage.text, new RegExp(`${prefix} unlinked assignee`));
  assert.ok(!managerMessage.text.includes(`${prefix} assigned today`), 'manager must not duplicate assigned tasks');

  assert.equal(optedOutMessage, undefined, 'opted-out user should not receive messages');
  assert.ok(!managerMessage.text.includes(`${prefix} opted out`), 'opted-out tasks must not be escalated');

  const dailyMessages = await notifications.collectDailySummary({ recipients });
  assert.equal(dailyMessages.length, 1);
  assert.equal(dailyMessages[0].user_id, manager);
  assert.match(dailyMessages[0].text, /Resumen diario/);

  const weeklyMessages = await notifications.collectWeeklySummary({ recipients });
  assert.equal(weeklyMessages.length, 1);
  assert.equal(weeklyMessages[0].user_id, manager);
  assert.match(weeklyMessages[0].text, /Resumen semanal/);

  // No linked users means no work for the collectors.
  const noRecipientMessages = await notifications.collectTaskReminders({ recipients: [] });
  assert.equal(noRecipientMessages.length, 0);

  console.log('Telegram notification checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (createdTasks.length) {
      await db.query(
        `DELETE FROM tasks WHERE id IN (${createdTasks.map(() => '?').join(',')})`,
        createdTasks,
      ).catch(() => {});
    }
    if (createdUsers.length) {
      const ids = createdUsers.map((user) => user.id);
      await db.query(
        `DELETE FROM telegram_links WHERE user_id IN (${ids.map(() => '?').join(',')})`,
        ids,
      ).catch(() => {});
      await db.query(
        `DELETE FROM telegram_notification_preferences WHERE user_id IN (${ids.map(() => '?').join(',')})`,
        ids,
      ).catch(() => {});
      await db.query(
        `DELETE FROM users WHERE id IN (${ids.map(() => '?').join(',')})`,
        ids,
      ).catch(() => {});
    }
    await db.closeDb().catch(() => {});
  });
