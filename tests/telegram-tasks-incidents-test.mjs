/**
 * Database checks for Telegram task and incident queries, inline buttons and
 * task completion callbacks.
 *
 * Run after applying the schema:
 *   npm run test:telegram-tasks-incidents
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../src/db');
const config = require('../src/config.js');
const queries = require('../src/lib/telegram/queries.js');
const commands = require('../src/lib/telegram/commands.js');
const incidents = require('../src/lib/incidents.js');
const previousPublicUrl = config.telegram.appPublicUrl;

const suffix = `${Date.now()}`.slice(-8);
const prefix = `TG-QUERY-${suffix}`;
const createdUsers = [];
const createdTasks = [];
const createdIncidents = [];
let telegramUserId = null;
let chatId = null;

function localDateISO(offsetDays = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

async function createUser(name, role) {
  const email = `${prefix}-${createdUsers.length + 1}@test.local`;
  const result = await db.query(
    'INSERT INTO users (name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)',
    [name, email, 'not-used', role],
  );
  const id = Number(result.insertId);
  createdUsers.push(id);
  return id;
}

async function createTaskWithOccurrence({
  title,
  assignedTo = null,
  dueDate,
  priority = 'medium',
  area = 'maintenance',
}) {
  const taskResult = await db.query(
    `INSERT INTO tasks
       (title, description, area, priority, recurrence_unit, recurrence_interval,
        start_date, status, assigned_to)
     VALUES (?, ?, ?, ?, 'none', 1, ?, 'active', ?)`,
    [title, `${prefix} description`, area, priority, dueDate, assignedTo],
  );
  const taskId = Number(taskResult.insertId);
  createdTasks.push(taskId);
  const occResult = await db.query(
    'INSERT INTO task_occurrences (task_id, due_date, assigned_to) VALUES (?, ?, ?)',
    [taskId, dueDate, assignedTo],
  );
  return { taskId, occurrenceId: Number(occResult.insertId) };
}

function callbackPayload(data, messageId = 9001) {
  return {
    id: `cb-${Date.now()}`,
    from: { id: telegramUserId, username: 'tg_query_test' },
    data,
    message: {
      message_id: messageId,
      chat: { id: chatId, type: 'private' },
      text: 'placeholder',
    },
  };
}

async function cleanup() {
  if (createdIncidents.length) {
    await db.query(
      `DELETE FROM incidents WHERE id IN (${createdIncidents.map(() => '?').join(',')})`,
      createdIncidents,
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

  const staff1 = await createUser('TG Query Staff One', 'staff');
  const staff2 = await createUser('TG Query Staff Two', 'staff');
  const manager = await createUser('TG Query Manager', 'manager');

  telegramUserId = 810000000000 + Number(suffix.slice(-6));
  chatId = telegramUserId + 1000;
  await db.query(
    `INSERT INTO telegram_links
       (user_id, telegram_user_id, chat_id, username, first_name, linked_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, NOW(), NOW())`,
    [staff1, telegramUserId, chatId, 'tg_query_test', 'TG'],
  );

  const overdue = await createTaskWithOccurrence({
    title: `${prefix} overdue`,
    assignedTo: staff1,
    dueDate: localDateISO(-1),
    priority: 'high',
  });
  const today = await createTaskWithOccurrence({
    title: `${prefix} today`,
    assignedTo: staff1,
    dueDate: localDateISO(0),
    priority: 'medium',
  });
  const thisWeek = await createTaskWithOccurrence({
    title: `${prefix} this week`,
    assignedTo: staff1,
    dueDate: localDateISO(5),
    priority: 'low',
  });
  const other = await createTaskWithOccurrence({
    title: `${prefix} other user`,
    assignedTo: staff2,
    dueDate: localDateISO(0),
  });

  const myTasks = await queries.listTaskOccurrences({ userId: staff1, filter: 'mias', limit: 20 });
  assert.equal(myTasks.filter, 'mias');
  assert.equal(myTasks.total, 3);
  assert.deepEqual(
    myTasks.tasks.map((task) => String(task.title)),
    [`${prefix} overdue`, `${prefix} today`, `${prefix} this week`],
  );

  const todayTasks = await queries.listTaskOccurrences({ userId: staff1, filter: 'hoy', limit: 20 });
  assert.equal(todayTasks.total, 1);
  assert.equal(todayTasks.tasks[0].title, `${prefix} today`);

  const overdueTasks = await queries.listTaskOccurrences({ userId: staff1, filter: 'vencidas', limit: 20 });
  assert.equal(overdueTasks.total, 1);
  assert.equal(overdueTasks.tasks[0].title, `${prefix} overdue`);

  const weekTasks = await queries.listTaskOccurrences({ userId: staff1, filter: 'semana', limit: 20 });
  assert.equal(weekTasks.total, 2);
  assert.ok(!weekTasks.tasks.some((task) => task.title === `${prefix} other user`));

  const loadedTask = await queries.findTaskOccurrence(overdue.occurrenceId);
  assert.equal(loadedTask.title, `${prefix} overdue`);
  assert.equal(Number(loadedTask.assigned_to), staff1);
  assert.equal(loadedTask.assigned_name, 'TG Query Staff One');

  const incidentOne = await incidents.createIncident({
    values: incidents.normalizeIncidentInput({
      title: `${prefix} assigned incident`,
      description: 'Assigned incident for Telegram tests',
      area: 'production',
      severity: 'high',
      assigned_to: staff1,
    }),
    userId: staff1,
    assignedTo: staff1,
  });
  createdIncidents.push(incidentOne.id);
  const incidentTwo = await incidents.createIncident({
    values: incidents.normalizeIncidentInput({
      title: `${prefix} critical incident`,
      description: 'Unassigned critical incident for Telegram tests',
      area: 'maintenance',
      severity: 'critical',
    }),
    userId: manager,
    assignedTo: null,
  });
  createdIncidents.push(incidentTwo.id);

  const myIncidents = await queries.listIncidents({ userId: staff1, filter: 'mios', limit: 20 });
  assert.equal(myIncidents.total, 1);
  assert.equal(myIncidents.incidents[0].incident_no, incidentOne.incident_no);

  const loadedIncident = await queries.findIncident(incidentOne.incident_no);
  assert.equal(loadedIncident.id, incidentOne.id);
  assert.equal(loadedIncident.title, `${prefix} assigned incident`);
  assert.equal(loadedIncident.assigned_to_name, 'TG Query Staff One');

  const loadedIncidentById = await queries.findIncident(String(incidentOne.id));
  assert.equal(loadedIncidentById.incident_no, incidentOne.incident_no);

  config.telegram.appPublicUrl = 'https://erp.example.com';
  const fakeMessage = (text) => ({
    text,
    from: { id: telegramUserId, username: 'tg_query_test', first_name: 'TG' },
    chat: { id: chatId, type: 'private' },
  });

  const tasksReply = await commands.handleMessage(fakeMessage('/tareas'), { id: chatId });
  assert.ok(tasksReply.text.includes(`${prefix} overdue`));
  assert.ok(tasksReply.text.includes(`${prefix} today`));
  assert.ok(
    tasksReply.replyMarkup.inline_keyboard.some(
      (row) => row[0] && row[0].callback_data === `task:complete:${overdue.occurrenceId}`,
    ),
  );

  const incidentsReply = await commands.handleMessage(fakeMessage('/incidentes mios'), { id: chatId });
  assert.ok(incidentsReply.text.includes(incidentOne.incident_no));
  assert.equal(
    incidentsReply.replyMarkup.inline_keyboard[0][0].callback_data,
    `incident:view:${incidentOne.id}`,
  );

  const incidentDetailReply = await commands.handleMessage(
    fakeMessage(`/incidente ${incidentOne.incident_no}`),
    { id: chatId },
  );
  assert.ok(incidentDetailReply.text.includes(`${prefix} assigned incident`));
  assert.ok(incidentDetailReply.replyMarkup.inline_keyboard[0][0].url.includes(`/incidents/${incidentOne.id}`));

  // Inline button: ask for confirmation, then complete the task.
  const completeClick = await commands.handleCallbackQuery(
    callbackPayload(`task:complete:${overdue.occurrenceId}`),
  );
  assert.ok(completeClick.sendMessage);
  assert.ok(completeClick.sendMessage.text.includes(`${prefix} overdue`));
  assert.equal(
    completeClick.sendMessage.replyMarkup.inline_keyboard[0][0].callback_data,
    `task:confirm:${overdue.occurrenceId}`,
  );
  assert.equal(
    completeClick.sendMessage.replyMarkup.inline_keyboard[0][1].callback_data,
    `task:cancel:${overdue.occurrenceId}`,
  );
  let occurrenceRow = await queries.findTaskOccurrence(overdue.occurrenceId);
  assert.equal(occurrenceRow.status, 'pending');

  const confirmClick = await commands.handleCallbackQuery(
    callbackPayload(`task:confirm:${overdue.occurrenceId}`, 9002),
  );
  assert.equal(confirmClick.answerText, '✅ Tarea completada');
  assert.ok(confirmClick.editMessage);
  assert.ok(confirmClick.editMessage.text.includes('Tarea completada'));
  occurrenceRow = await queries.findTaskOccurrence(overdue.occurrenceId);
  assert.equal(occurrenceRow.status, 'completed');
  assert.equal(Number(occurrenceRow.completed_by), staff1);

  const staleConfirm = await commands.handleCallbackQuery(
    callbackPayload(`task:confirm:${overdue.occurrenceId}`, 9002),
  );
  assert.equal(staleConfirm.answerAlert, true);

  // Staff cannot complete someone else's task.
  const forbiddenClick = await commands.handleCallbackQuery(
    callbackPayload(`task:complete:${other.occurrenceId}`, 9003),
  );
  assert.equal(forbiddenClick.answerAlert, true);
  assert.equal(forbiddenClick.sendMessage, undefined);
  const otherTaskRow = await queries.findTaskOccurrence(other.occurrenceId);
  assert.equal(otherTaskRow.status, 'pending');

  // Incident detail button.
  const incidentClick = await commands.handleCallbackQuery(
    callbackPayload(`incident:view:${incidentOne.id}`, 9004),
  );
  assert.ok(incidentClick.sendMessage);
  assert.ok(incidentClick.sendMessage.text.includes(incidentOne.incident_no));
  assert.ok(incidentClick.sendMessage.text.includes(`${prefix} assigned incident`));
  assert.equal(
    incidentClick.sendMessage.replyMarkup.inline_keyboard[0][0].url,
    `https://erp.example.com/incidents/${incidentOne.id}`,
  );

  console.log('Telegram task and incident checks passed');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    config.telegram.appPublicUrl = previousPublicUrl;
    await cleanup();
    await db.closeDb().catch(() => {});
  });
