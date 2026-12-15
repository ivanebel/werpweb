/**
 * Telegram instant task event checks (new assignment and due soon).
 *
 * Run after applying the schema:
 *   npm run test:telegram-task-events
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const config = require('../src/config.js');
const client = require('../src/lib/telegram/client.js');
const notifications = require('../src/lib/telegram/notifications.js');
const tasks = require('../src/lib/tasks.js');
const settings = require('../src/lib/settings.js');

const suffix = `${Date.now()}`.slice(-8);
const prefix = `TG-EVENT-${suffix}`;
const createdTasks = [];
const createdUsers = [];
const createdStateKeys = [];
let telegramUserId = null;
let originalSettings = null;
let originalConfig = null;
let originalSendMessage = null;

function localDateISO(offsetDays = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// ------------------------------------------------------------- formatting
const assignedText = notifications.renderTaskAssigned({
  task: {
    title: 'Revisar <tanque>',
    description: 'Línea 1 & 2',
    priority: 'high',
    area: 'maintenance',
    start_date: '2026-12-20',
  },
  dueDate: '2026-12-20',
  actorName: 'Ana <Admin>',
});
assert.match(assignedText, /Nueva tarea asignada/);
assert.ok(assignedText.includes('Revisar &lt;tanque&gt;'));
assert.ok(!assignedText.includes('<tanque>'));
assert.ok(assignedText.includes('Línea 1 &amp; 2'));
assert.ok(assignedText.includes('Asignada por Ana &lt;Admin&gt;'));
assert.ok(assignedText.includes('Vence: 20/12/2026'));

const dueSoonText = notifications.renderTaskDueSoon({
  task: {
    title: 'Revisar <tanque>',
    description: 'Control de aceite',
    priority: 'medium',
    area: 'production',
    due_date: '2026-12-15',
  },
});
assert.match(dueSoonText, /Tarea por vencer/);
assert.ok(dueSoonText.includes('Vence: 15/12/2026 (mañana)'));
assert.ok(dueSoonText.includes('Prioridad: Media'));
assert.ok(dueSoonText.includes('Revisar &lt;tanque&gt;'));

// --------------------------------------------------------------- database
async function cleanup() {
  if (createdStateKeys.length) {
    await db.query(
      `DELETE FROM telegram_notification_state WHERE notification_key IN (${createdStateKeys.map(() => '?').join(',')})`,
      createdStateKeys,
    ).catch(() => {});
  }
  if (createdTasks.length) {
    await db.query(
      `DELETE FROM tasks WHERE id IN (${createdTasks.map(() => '?').join(',')})`,
      createdTasks,
    ).catch(() => {});
  }
  if (createdUsers.length) {
    await db.query(
      `DELETE FROM telegram_links WHERE user_id IN (${createdUsers.map(() => '?').join(',')})`,
      createdUsers,
    ).catch(() => {});
    await db.query(
      `DELETE FROM telegram_notification_preferences WHERE user_id IN (${createdUsers.map(() => '?').join(',')})`,
      createdUsers,
    ).catch(() => {});
  }
  if (telegramUserId) {
    await db.query('DELETE FROM telegram_audit_log WHERE telegram_user_id = ?', [telegramUserId]).catch(() => {});
  }
  if (createdUsers.length) {
    await db.query(
      `DELETE FROM users WHERE id IN (${createdUsers.map(() => '?').join(',')})`,
      createdUsers,
    ).catch(() => {});
  }
}

(async () => {
  await db.initDb();

  const userId = Number((await db.query(
    'INSERT INTO users (name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)',
    ['TG Event Staff', `${prefix}@test.local`, 'not-used', 'staff'],
  )).insertId);
  createdUsers.push(userId);

  telegramUserId = 820000000000 + Number(suffix.slice(-6));
  const chatId = telegramUserId + 1000;
  await db.query(
    `INSERT INTO telegram_links
       (user_id, telegram_user_id, chat_id, username, first_name, linked_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, NOW(), NOW())`,
    [userId, telegramUserId, chatId, 'tg_event_test', 'TG'],
  );
  await notifications.savePreferences(userId, {
    task_reminders: '1',
    daily_summary: '0',
    weekly_summary: '0',
  });

  originalSendMessage = client.sendMessage;
  originalConfig = {
    enabled: config.telegram.enabled,
    token: config.telegram.token,
    appPublicUrl: config.telegram.appPublicUrl,
  };
  originalSettings = await settings.getSettings(true);

  config.telegram.enabled = true;
  config.telegram.token = 'test-token';
  config.telegram.appPublicUrl = 'https://erp.example.com';
  await settings.updateSettings({
    telegram_notifications_enabled: '1',
    telegram_task_reminders: '1',
  });

  const sent = [];
  client.sendMessage = async (targetChatId, text, options = {}) => {
    sent.push({ chatId: targetChatId, text, options });
    return { message_id: sent.length };
  };

  const taskValues = tasks.normalizeTaskInput({
    title: `${prefix} assigned task`,
    description: 'Assigned task for instant notification tests',
    area: 'maintenance',
    priority: 'high',
    start_date: localDateISO(1),
    assigned_to: String(userId),
    status: 'active',
  });
  const created = await tasks.createTask({ values: taskValues, userId: null });
  createdTasks.push(created.id);

  const assignedResult = await notifications.notifyTaskAssigned({
    taskId: created.id,
    actorName: 'Manager Test',
  });
  assert.deepEqual(assignedResult.sent, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, chatId);
  assert.match(sent[0].text, /Nueva tarea asignada/);
  assert.ok(sent[0].text.includes(`${prefix} assigned task`));
  assert.ok(sent[0].text.includes('Asignada por Manager Test'));
  assert.equal(
    sent[0].options.reply_markup.inline_keyboard[0][0].url,
    `https://erp.example.com/tasks/${created.id}`,
  );

  const occurrence = await db.one(
    `SELECT id FROM task_occurrences
      WHERE task_id = ? AND status = 'pending'
      ORDER BY due_date ASC, id ASC LIMIT 1`,
    [created.id],
  );
  assert.ok(occurrence);
  const occurrenceId = Number(occurrence.id);
  createdStateKeys.push(`task_due_soon:${occurrenceId}`);

  const dueSoonSent = await notifications.runTaskDueSoon({ taskId: created.id });
  assert.equal(dueSoonSent, 1);
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /Tarea por vencer/);
  assert.ok(sent[1].text.includes(`${prefix} assigned task`));
  const dueSoonButtons = sent[1].options.reply_markup.inline_keyboard[0];
  assert.equal(dueSoonButtons[0].callback_data, `task:complete:${occurrenceId}`);
  assert.equal(
    dueSoonButtons[1].url,
    `https://erp.example.com/tasks/occurrences/${occurrenceId}`,
  );

  const secondDueSoon = await notifications.runTaskDueSoon({ taskId: created.id });
  assert.equal(secondDueSoon, 0, 'due-soon alert must only be sent once per occurrence');
  assert.equal(sent.length, 2);
  const stateRow = await db.one(
    'SELECT last_sent_on FROM telegram_notification_state WHERE notification_key = ?',
    [`task_due_soon:${occurrenceId}`],
  );
  assert.ok(stateRow && stateRow.last_sent_on);

  // Per-user task preference disables both instant notifications.
  await notifications.savePreferences(userId, {
    task_reminders: '0',
    daily_summary: '0',
    weekly_summary: '0',
  });
  const disabledUserResult = await notifications.notifyTaskAssigned({
    taskId: created.id,
    actorName: 'Manager Test',
  });
  assert.equal(disabledUserResult.sent, false);
  assert.equal(disabledUserResult.reason, 'no-recipient');
  assert.equal(sent.length, 2);

  await notifications.savePreferences(userId, {
    task_reminders: '1',
    daily_summary: '0',
    weekly_summary: '0',
  });

  // Company task reminder switch disables instant notifications too.
  await settings.updateSettings({ telegram_task_reminders: '0' });
  const disabledCompanyResult = await notifications.notifyTaskAssigned({
    taskId: created.id,
    actorName: 'Manager Test',
  });
  assert.equal(disabledCompanyResult.sent, false);
  assert.equal(disabledCompanyResult.reason, 'task-reminders-disabled');
  assert.equal(sent.length, 2);

  console.log('Telegram task event checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (originalSendMessage) client.sendMessage = originalSendMessage;
    if (originalConfig) {
      config.telegram.enabled = originalConfig.enabled;
      config.telegram.token = originalConfig.token;
      config.telegram.appPublicUrl = originalConfig.appPublicUrl;
    }
    if (originalSettings) {
      await settings.updateSettings({
        telegram_notifications_enabled: originalSettings.telegram_notifications_enabled,
        telegram_task_reminders: originalSettings.telegram_task_reminders,
      }).catch(() => {});
    }
    await cleanup();
    await db.closeDb().catch(() => {});
  });
