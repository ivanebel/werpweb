'use strict';

const config = require('../../config');
const { query, one } = require('../../db');
const { getSettings } = require('../settings');
const { addDaysISO } = require('../helpers');
const client = require('./client');
const links = require('./links');
const format = require('./formatters');

const TICK_MS = 5 * 60 * 1000;
const SUMMARY_ROLES = ['admin', 'manager'];
const NOTIFICATION_KEYS = {
  tasks: 'task_reminders',
  daily: 'daily_summary',
  weekly: 'weekly_summary',
};
const DUE_SOON_STATE_PREFIX = 'task_due_soon:';

let timer = null;
let ticking = false;

// ------------------------------------------------------------------ helpers

function pad2(value) {
  return String(value).padStart(2, '0');
}

function localDateISO(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

// ISO weekday: Monday = 1 ... Sunday = 7. JavaScript uses Sunday = 0.
function weekdayNumber(date = new Date()) {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}

function parseNotifyTime(value) {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  const hour = match ? Number(match[1]) : 8;
  const minute = match ? Number(match[2]) : 0;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    return { hour: 8, minute: 0 };
  }
  return { hour, minute };
}

function isAfterNotifyTime(now, value) {
  const target = parseNotifyTime(value);
  const current = now.getHours() * 60 + now.getMinutes();
  return current >= target.hour * 60 + target.minute;
}

function normalizePreferenceRow(row) {
  return {
    task_reminders: row && row.task_reminders !== undefined ? Number(row.task_reminders) : 1,
    daily_summary: row && row.daily_summary !== undefined ? Number(row.daily_summary) : 1,
    weekly_summary: row && row.weekly_summary !== undefined ? Number(row.weekly_summary) : 1,
  };
}

async function loadPreferences(userId) {
  const row = await one(
    'SELECT task_reminders, daily_summary, weekly_summary FROM telegram_notification_preferences WHERE user_id = ?',
    [userId],
  );
  return normalizePreferenceRow(row);
}

async function savePreferences(userId, values = {}) {
  const preferences = {
    task_reminders: String(values.task_reminders || '0') === '1' ? 1 : 0,
    daily_summary: String(values.daily_summary || '0') === '1' ? 1 : 0,
    weekly_summary: String(values.weekly_summary || '0') === '1' ? 1 : 0,
  };
  await query(
    `INSERT INTO telegram_notification_preferences
       (user_id, task_reminders, daily_summary, weekly_summary)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       task_reminders = VALUES(task_reminders),
       daily_summary = VALUES(daily_summary),
       weekly_summary = VALUES(weekly_summary)`,
    [userId, preferences.task_reminders, preferences.daily_summary, preferences.weekly_summary],
  );
  return preferences;
}

async function loadRecipients() {
  const rows = await query(
    `SELECT l.user_id, l.chat_id, l.telegram_user_id,
            u.name, u.role,
            COALESCE(p.task_reminders, 1) AS task_reminders,
            COALESCE(p.daily_summary, 1) AS daily_summary,
            COALESCE(p.weekly_summary, 1) AS weekly_summary
       FROM telegram_links l
       JOIN users u ON u.id = l.user_id
       LEFT JOIN telegram_notification_preferences p ON p.user_id = l.user_id
      WHERE l.revoked_at IS NULL
        AND u.is_active = 1
      ORDER BY u.name`,
  );
  return rows.map((row) => ({
    user_id: Number(row.user_id),
    chat_id: Number(row.chat_id),
    telegram_user_id: Number(row.telegram_user_id),
    name: row.name,
    role: row.role,
    task_reminders: Number(row.task_reminders),
    daily_summary: Number(row.daily_summary),
    weekly_summary: Number(row.weekly_summary),
  }));
}

function pickRecipients(recipients, preference, roles = null) {
  return recipients.filter((row) => row[preference] === 1 && (!roles || roles.includes(row.role)));
}

// -------------------------------------------------------------- task alerts

function taskOwnerLabel(row) {
  const employee = [row.employee_first, row.employee_last].filter(Boolean).join(' ').trim();
  return employee || null;
}

async function loadPendingTasksDue() {
  return query(
    `SELECT o.id, o.due_date, o.assigned_to, t.id AS task_id, t.title,
            e.first_name AS employee_first, e.last_name AS employee_last
       FROM task_occurrences o
       JOIN tasks t ON t.id = o.task_id
       LEFT JOIN employees e ON e.id = o.assigned_employee_id
      WHERE o.status = 'pending'
        AND o.due_date <= CURDATE()
      ORDER BY o.due_date ASC, FIELD(t.priority, 'high', 'medium', 'low'), t.title`,
  );
}

function renderTaskReminder({ name, today, own = [], unassigned = [], appUrl = config.telegram.appPublicUrl }) {
  const overdue = own.filter((task) => task.dueDate < today);
  const dueToday = own.filter((task) => task.dueDate === today);
  const parts = ['🔔 <b>Recordatorio de tareas</b>', ''];
  if (name) parts.push(`Hola ${format.escapeHtml(name)}, este es el estado de tus tareas.`, '');

  const pushSection = (title, items, showOwner = false) => {
    if (!items.length) return;
    parts.push(`<b>${title}</b>`);
    for (const task of items.slice(0, 15)) {
      const owner = showOwner && task.owner ? ` · ${format.escapeHtml(task.owner)}` : '';
      parts.push(`• ${format.formatDate(task.dueDate)} · ${format.escapeHtml(task.title)}${owner}`);
    }
    if (items.length > 15) parts.push(`… y ${items.length - 15} más.`);
    parts.push('');
  };

  pushSection('Vencidas', overdue);
  pushSection('Para hoy', dueToday);
  pushSection('Sin responsable o sin Telegram', unassigned, true);

  if (!overdue.length && !dueToday.length && !unassigned.length) {
    parts.push('No hay tareas vencidas ni para hoy.');
  }
  if (appUrl) parts.push(`<a href="${format.escapeHtml(appUrl)}/tasks">Abrir agenda</a>`);
  return format.trimMessage(parts.join('\n'));
}

async function collectTaskReminders({ recipients = null } = {}) {
  const all = recipients || await loadRecipients();
  const enabled = pickRecipients(all, 'task_reminders');
  if (!enabled.length) return [];
  const allById = new Map(all.map((row) => [row.user_id, row]));
  const enabledById = new Map(enabled.map((row) => [row.user_id, row]));
  const managerFallback = enabled.filter((row) => SUMMARY_ROLES.includes(row.role));
  const fallback = managerFallback.length ? managerFallback : enabled;

  const rows = await loadPendingTasksDue();
  const today = localDateISO();
  const buckets = new Map();
  const bucketFor = (recipient) => {
    if (!buckets.has(recipient.user_id)) {
      buckets.set(recipient.user_id, { recipient, own: [], unassigned: [] });
    }
    return buckets.get(recipient.user_id);
  };

  for (const row of rows) {
    const task = {
      taskId: Number(row.task_id),
      title: row.title,
      dueDate: String(row.due_date).slice(0, 10),
      owner: taskOwnerLabel(row),
    };
    const assigned = Number(row.assigned_to) || null;
    if (assigned && enabledById.has(assigned)) {
      bucketFor(enabledById.get(assigned)).own.push(task);
      continue;
    }
    // A user who explicitly disabled reminders should not have their tasks
    // escalated to managers. Only unlinked assignees fall through.
    if (assigned && allById.has(assigned)) continue;
    for (const recipient of fallback) {
      bucketFor(recipient).unassigned.push(task);
    }
  }

  const messages = [];
  for (const bucket of buckets.values()) {
    if (!bucket.own.length && !bucket.unassigned.length) continue;
    messages.push({
      ...bucket.recipient,
      text: renderTaskReminder({
        name: bucket.recipient.name,
        today,
        own: bucket.own,
        unassigned: bucket.unassigned,
      }),
      count: bucket.own.length + bucket.unassigned.length,
      kind: 'task_reminders',
    });
  }
  return messages;
}

// ------------------------------------------------------- instant task events

async function loadRecipientForUser(userId) {
  const row = await one(
    `SELECT l.user_id, l.chat_id, l.telegram_user_id,
            u.name, u.role,
            COALESCE(p.task_reminders, 1) AS task_reminders
       FROM telegram_links l
       JOIN users u ON u.id = l.user_id
       LEFT JOIN telegram_notification_preferences p ON p.user_id = l.user_id
      WHERE l.user_id = ?
        AND l.revoked_at IS NULL
        AND u.is_active = 1
      ORDER BY l.id DESC
      LIMIT 1`,
    [userId],
  );
  if (!row) return null;
  return {
    user_id: Number(row.user_id),
    chat_id: Number(row.chat_id),
    telegram_user_id: Number(row.telegram_user_id),
    name: row.name,
    role: row.role,
    task_reminders: Number(row.task_reminders),
  };
}

async function loadNextPendingOccurrence(taskId) {
  return one(
    `SELECT id, due_date
       FROM task_occurrences
      WHERE task_id = ?
        AND status = 'pending'
      ORDER BY due_date ASC, id ASC
      LIMIT 1`,
    [taskId],
  );
}

function taskNotificationMarkup({ path = null, occurrenceId = null } = {}) {
  const completeButton = occurrenceId
    ? {
        text: '✅ Completar',
        callback_data: `task:complete:${Number(occurrenceId)}`,
      }
    : null;
  const base = config.telegram.appPublicUrl;
  const openButton = base && path
    ? {
        text: '📋 Abrir tarea',
        url: `${base}${path}`,
      }
    : null;
  if (completeButton && openButton) {
    return { inline_keyboard: [[completeButton, openButton]] };
  }
  if (completeButton) return { inline_keyboard: [[completeButton]] };
  if (openButton) return { inline_keyboard: [[openButton]] };
  return null;
}

function renderTaskAssigned({ task, dueDate = null, actorName = null }) {
  const parts = [
    '📌 <b>Nueva tarea asignada</b>',
    '',
    `📋 <b>${format.escapeHtml(task.title)}</b>`,
  ];
  const due = dueDate || task.start_date;
  if (due) parts.push(`Vence: ${format.formatDate(due)}`);
  parts.push(`Prioridad: ${format.taskPriorityLabel(task.priority)} · Área: ${format.taskAreaLabel(task.area)}`);
  if (actorName) parts.push(`Asignada por ${format.escapeHtml(actorName)}.`);
  const description = String(task.description || '').trim();
  if (description) {
    const clipped = description.length > 500 ? `${description.slice(0, 500).trimEnd()}…` : description;
    parts.push('', format.escapeHtml(clipped));
  }
  return format.trimMessage(parts.join('\n'));
}

function renderTaskDueSoon({ task }) {
  const parts = [
    '⏰ <b>Tarea por vencer</b>',
    '',
    `📋 <b>${format.escapeHtml(task.title)}</b>`,
    `Vence: ${format.formatDate(task.due_date)} (mañana)`,
    `Prioridad: ${format.taskPriorityLabel(task.priority)} · Área: ${format.taskAreaLabel(task.area)}`,
  ];
  const description = String(task.description || '').trim();
  if (description) {
    const clipped = description.length > 500 ? `${description.slice(0, 500).trimEnd()}…` : description;
    parts.push('', format.escapeHtml(clipped));
  }
  return format.trimMessage(parts.join('\n'));
}

async function notifyTaskAssigned({ taskId, actorName = null } = {}) {
  try {
    if (!config.telegram.enabled || !config.telegram.token) {
      return { sent: false, reason: 'not-configured' };
    }
    const settings = await getSettings();
    if (String(settings.telegram_notifications_enabled) !== '1') {
      return { sent: false, reason: 'disabled' };
    }
    if (String(settings.telegram_task_reminders) !== '1') {
      return { sent: false, reason: 'task-reminders-disabled' };
    }
    const task = await one('SELECT * FROM tasks WHERE id = ? LIMIT 1', [Number(taskId)]);
    if (!task || task.status !== 'active' || !task.assigned_to) {
      return { sent: false, reason: 'not-assigned' };
    }
    const recipient = await loadRecipientForUser(task.assigned_to);
    if (!recipient || recipient.task_reminders !== 1) {
      return { sent: false, reason: 'no-recipient' };
    }
    const occurrence = await loadNextPendingOccurrence(task.id);
    const dueDate = occurrence ? occurrence.due_date : task.start_date;
    const text = renderTaskAssigned({ task, dueDate, actorName });
    const replyMarkup = taskNotificationMarkup({ path: `/tasks/${Number(task.id)}` });
    const sent = await sendNotification(recipient, text, 'notification:task_assigned', replyMarkup);
    return sent ? { sent: true, recipient } : { sent: false, reason: 'send-failed' };
  } catch (error) {
    console.error('[telegram] task assignment notification failed:', error.message);
    return { sent: false, reason: 'error' };
  }
}

async function runTaskDueSoon({ taskId = null } = {}) {
  if (!config.telegram.enabled || !config.telegram.token) return 0;
  const settings = await getSettings();
  if (String(settings.telegram_notifications_enabled) !== '1') return 0;
  if (String(settings.telegram_task_reminders) !== '1') return 0;

  const params = [];
  let taskFilter = '';
  if (taskId) {
    taskFilter = 'AND o.task_id = ?';
    params.push(Number(taskId));
  }
  const rows = await query(
    `SELECT o.id, o.task_id, o.due_date, o.assigned_to,
            t.title, t.description, t.area, t.priority,
            l.user_id, l.chat_id, l.telegram_user_id
       FROM task_occurrences o
       JOIN tasks t ON t.id = o.task_id
       JOIN users u ON u.id = o.assigned_to
       JOIN telegram_links l ON l.user_id = o.assigned_to AND l.revoked_at IS NULL
       LEFT JOIN telegram_notification_preferences p ON p.user_id = o.assigned_to
      WHERE o.status = 'pending'
        AND t.status = 'active'
        AND o.due_date = DATE_ADD(CURDATE(), INTERVAL 1 DAY)
        AND u.is_active = 1
        AND COALESCE(p.task_reminders, 1) = 1
        ${taskFilter}
      ORDER BY FIELD(t.priority, 'high', 'medium', 'low'), t.title, o.id`,
    params,
  );

  const today = localDateISO();
  let sent = 0;
  for (const row of rows) {
    const key = `${DUE_SOON_STATE_PREFIX}${Number(row.id)}`;
    if (await loadState(key)) continue;
    const recipient = {
      user_id: Number(row.user_id),
      chat_id: Number(row.chat_id),
      telegram_user_id: Number(row.telegram_user_id),
    };
    const text = renderTaskDueSoon({ task: row });
    const replyMarkup = taskNotificationMarkup({
      path: `/tasks/occurrences/${Number(row.id)}`,
      occurrenceId: Number(row.id),
    });
    const ok = await sendNotification(recipient, text, 'notification:task_due_soon', replyMarkup);
    if (ok) {
      await markState(key, today);
      sent += 1;
    }
  }
  return sent;
}

// ----------------------------------------------------------------- summaries

async function loadDailyStats() {
  const [tasks, stock, incidents, production, invoices] = await Promise.all([
    one(
      `SELECT
          COALESCE(SUM(status = 'pending' AND due_date < CURDATE()), 0) AS overdue,
          COALESCE(SUM(status = 'pending' AND due_date = CURDATE()), 0) AS due_today,
          COALESCE(SUM(status = 'pending' AND due_date > CURDATE()
                         AND due_date <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)), 0) AS next_week,
          COALESCE(SUM(status = 'completed' AND DATE(completed_at) = CURDATE()), 0) AS completed_today
         FROM task_occurrences`,
    ),
    one(
      `SELECT COUNT(*) AS total
         FROM products
        WHERE status = 'active'
          AND track_stock = 1
          AND reorder_level > 0
          AND stock_qty <= reorder_level`,
    ),
    one(
      `SELECT COUNT(*) AS total
         FROM incidents
        WHERE status IN ('open', 'in_progress', 'waiting')`,
    ),
    one(
      `SELECT COUNT(*) AS total
         FROM production_orders
        WHERE status IN ('planned', 'released', 'in_progress')`,
    ),
    one(
      `SELECT COUNT(*) AS total, COALESCE(SUM(total), 0) AS amount
         FROM sales_invoices
        WHERE status = 'overdue'`,
    ),
  ]);

  return {
    tasks: {
      overdue: Number(tasks.overdue || 0),
      dueToday: Number(tasks.due_today || 0),
      nextWeek: Number(tasks.next_week || 0),
      completedToday: Number(tasks.completed_today || 0),
    },
    lowStock: Number(stock.total || 0),
    openIncidents: Number(incidents.total || 0),
    activeProduction: Number(production.total || 0),
    overdueInvoices: {
      count: Number(invoices.total || 0),
      total: Number(invoices.amount || 0),
    },
  };
}

async function loadWeeklyStats() {
  const [tasks, sales, pos, stock, incidents, production] = await Promise.all([
    one(
      `SELECT
          COALESCE(SUM(status = 'completed' AND completed_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)), 0) AS completed_week,
          COALESCE(SUM(status = 'pending'), 0) AS pending,
          COALESCE(SUM(status = 'pending' AND due_date < CURDATE()), 0) AS overdue
         FROM task_occurrences`,
    ),
    one(
      `SELECT COUNT(*) AS total, COALESCE(SUM(total), 0) AS amount
         FROM sales_invoices
        WHERE invoice_date >= DATE_SUB(CURDATE(), INTERVAL 7 DAY)
          AND status IN ('sent', 'paid', 'overdue')`,
    ),
    one(
      `SELECT COUNT(*) AS total, COALESCE(SUM(total), 0) AS amount
         FROM pos_sales
        WHERE sale_date >= DATE_SUB(CURDATE(), INTERVAL 7 DAY)`,
    ),
    one(
      `SELECT COUNT(*) AS total
         FROM products
        WHERE status = 'active'
          AND track_stock = 1
          AND reorder_level > 0
          AND stock_qty <= reorder_level`,
    ),
    one(
      `SELECT COUNT(*) AS open_total,
              COALESCE(SUM(reported_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)), 0) AS new_week
         FROM incidents
        WHERE status IN ('open', 'in_progress', 'waiting')`,
    ),
    one(
      `SELECT COALESCE(SUM(status IN ('planned', 'released', 'in_progress')), 0) AS active,
              COALESCE(SUM(status = 'completed' AND completed_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)), 0) AS completed_week
         FROM production_orders`,
    ),
  ]);

  return {
    tasks: {
      completedWeek: Number(tasks.completed_week || 0),
      pending: Number(tasks.pending || 0),
      overdue: Number(tasks.overdue || 0),
    },
    sales: { count: Number(sales.total || 0), total: Number(sales.amount || 0) },
    pos: { count: Number(pos.total || 0), total: Number(pos.amount || 0) },
    lowStock: Number(stock.total || 0),
    openIncidents: Number(incidents.open_total || 0),
    newIncidents: Number(incidents.new_week || 0),
    production: {
      active: Number(production.active || 0),
      completedWeek: Number(production.completed_week || 0),
    },
  };
}

function renderDailySummary({
  date,
  currency = 'USD',
  tasks = {},
  lowStock = 0,
  openIncidents = 0,
  activeProduction = 0,
  overdueInvoices = {},
  appUrl = config.telegram.appPublicUrl,
}) {
  const parts = [
    `📊 <b>Resumen diario</b> · ${format.formatDate(date)}`,
    '',
    `Tareas: ${Number(tasks.overdue || 0)} vencidas · ${Number(tasks.dueToday || 0)} para hoy · ${Number(tasks.nextWeek || 0)} próximas`,
    `Completadas hoy: ${Number(tasks.completedToday || 0)}`,
    `Stock bajo: ${Number(lowStock || 0)} productos`,
    `Incidentes abiertos: ${Number(openIncidents || 0)}`,
    `Producción activa: ${Number(activeProduction || 0)} órdenes`,
    `Facturas vencidas: ${Number(overdueInvoices.count || 0)} · ${format.formatMoney(Number(overdueInvoices.total || 0), currency)}`,
  ];
  if (appUrl) parts.push('', `<a href="${format.escapeHtml(appUrl)}/dashboard">Abrir panel</a>`);
  return format.trimMessage(parts.join('\n'));
}

function renderWeeklySummary({
  date,
  currency = 'USD',
  tasks = {},
  sales = {},
  pos = {},
  lowStock = 0,
  openIncidents = 0,
  newIncidents = 0,
  production = {},
  appUrl = config.telegram.appPublicUrl,
}) {
  const from = addDaysISO(date, -6);
  const parts = [
    `📅 <b>Resumen semanal</b> · ${format.formatDate(from)} al ${format.formatDate(date)}`,
    '',
    `Tareas completadas: ${Number(tasks.completedWeek || 0)}`,
    `Tareas pendientes: ${Number(tasks.pending || 0)} · ${Number(tasks.overdue || 0)} vencidas`,
    `Ventas facturadas: ${Number(sales.count || 0)} · ${format.formatMoney(Number(sales.total || 0), currency)}`,
    `Ventas POS: ${Number(pos.count || 0)} · ${format.formatMoney(Number(pos.total || 0), currency)}`,
    `Stock bajo: ${Number(lowStock || 0)} productos`,
    `Incidentes abiertos: ${Number(openIncidents || 0)} · nuevos: ${Number(newIncidents || 0)}`,
    `Producción: ${Number(production.active || 0)} activas · ${Number(production.completedWeek || 0)} completadas`,
  ];
  if (appUrl) parts.push('', `<a href="${format.escapeHtml(appUrl)}/dashboard">Abrir panel</a>`);
  return format.trimMessage(parts.join('\n'));
}

async function collectDailySummary({ recipients = null } = {}) {
  const all = recipients || await loadRecipients();
  const selected = pickRecipients(all, 'daily_summary', SUMMARY_ROLES);
  if (!selected.length) return [];
  const settings = await getSettings();
  const stats = await loadDailyStats();
  const text = renderDailySummary({
    ...stats,
    date: localDateISO(),
    currency: settings.currency || 'USD',
  });
  return selected.map((recipient) => ({
    ...recipient,
    text,
    count: 1,
    kind: 'daily_summary',
  }));
}

async function collectWeeklySummary({ recipients = null } = {}) {
  const all = recipients || await loadRecipients();
  const selected = pickRecipients(all, 'weekly_summary', SUMMARY_ROLES);
  if (!selected.length) return [];
  const settings = await getSettings();
  const stats = await loadWeeklyStats();
  const text = renderWeeklySummary({
    ...stats,
    date: localDateISO(),
    currency: settings.currency || 'USD',
  });
  return selected.map((recipient) => ({
    ...recipient,
    text,
    count: 1,
    kind: 'weekly_summary',
  }));
}

// ------------------------------------------------------------------- sending

async function sendNotification(recipient, text, command = 'notification', replyMarkup = null) {
  try {
    const options = replyMarkup ? { reply_markup: replyMarkup } : {};
    await client.sendMessage(recipient.chat_id, text, options);
    await links.logAudit({
      direction: 'out',
      userId: recipient.user_id,
      telegramUserId: recipient.telegram_user_id,
      chatId: recipient.chat_id,
      command,
      success: true,
      response: text,
    });
    return true;
  } catch (error) {
    console.error(`[telegram] could not send ${command} to user ${recipient.user_id}:`, error.message);
    await links.logAudit({
      direction: 'out',
      userId: recipient.user_id,
      telegramUserId: recipient.telegram_user_id,
      chatId: recipient.chat_id,
      command,
      success: false,
      response: error.message,
    });
    return false;
  }
}

async function sendMessages(messages, command) {
  let sent = 0;
  for (const message of messages) {
    if (await sendNotification(message, message.text, command, message.replyMarkup || null)) sent += 1;
  }
  return sent;
}

async function runTaskReminders() {
  return sendMessages(await collectTaskReminders(), 'notification:task_reminders');
}

async function runDailySummary() {
  return sendMessages(await collectDailySummary(), 'notification:daily_summary');
}

async function runWeeklySummary() {
  return sendMessages(await collectWeeklySummary(), 'notification:weekly_summary');
}

async function notifyScaleEmptyLots(rows) {
  if (!config.telegram.enabled || !config.telegram.token) {
    return { sent: false, reason: 'not-configured' };
  }
  const settings = await getSettings();
  if (String(settings.telegram_notifications_enabled) !== '1') {
    return { sent: false, reason: 'disabled' };
  }
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return { sent: 0 };
  const recipients = await loadRecipients();
  if (!recipients.length) return { sent: 0, reason: 'no-recipients' };

  const preview = list.slice(0, 10).map((row) => {
    const label = row.label_numerator !== null && row.label_numerator !== undefined
      ? String(row.label_numerator)
      : '—';
    const plu = row.article_number !== null && row.article_number !== undefined ? String(row.article_number) : '—';
    const name = row.article_name || 'Sin nombre';
    const timestamp = row.source_timestamp || '';
    return `• Etiqueta ${format.escapeHtml(label)} · PLU ${format.escapeHtml(plu)} · ${format.escapeHtml(name)}${timestamp ? ` · ${format.escapeHtml(String(timestamp).slice(0, 19))}` : ''}`;
  }).join('\n');
  const text = [
    `⚠️ <b>Balanza: ${list.length} registro(s) con lote vacío</b>`,
    '',
    preview,
    list.length > 10 ? `… y ${list.length - 10} más` : '',
  ].filter(Boolean).join('\n');

  let sent = 0;
  for (const recipient of recipients) {
    if (await sendNotification(recipient, text, 'notification:scale_empty_lot')) sent += 1;
  }
  return { sent, recipients: recipients.length };
}

async function sendTest(userId) {
  if (!config.telegram.enabled || !config.telegram.token) {
    return { ok: false, reason: 'not-configured' };
  }
  const link = await links.loadActiveLinkForUser(userId);
  if (!link) return { ok: false, reason: 'not-linked' };
  const settings = await getSettings();
  const text = [
    '✅ <b>Notificaciones de Telegram activas</b>',
    '',
    `Empresa: ${format.escapeHtml(settings.company_name || 'WerpWeb')}`,
    `Fecha: ${format.formatDate(localDateISO())}`,
    '',
    'Vas a recibir los avisos que tengas habilitados en Mi perfil.',
  ].join('\n');
  const recipient = {
    user_id: Number(link.user_id),
    chat_id: Number(link.chat_id),
    telegram_user_id: Number(link.telegram_user_id),
  };
  const sent = await sendNotification(recipient, text, 'notification:test');
  return sent ? { ok: true } : { ok: false, reason: 'send-failed' };
}

// --------------------------------------------------------------- scheduler

async function loadState(key) {
  const row = await one(
    'SELECT last_sent_on FROM telegram_notification_state WHERE notification_key = ?',
    [key],
  );
  return row && row.last_sent_on ? String(row.last_sent_on).slice(0, 10) : null;
}

async function markState(key, dateISO) {
  await query(
    `INSERT INTO telegram_notification_state (notification_key, last_sent_on, last_sent_at)
     VALUES (?, ?, NOW())
     ON DUPLICATE KEY UPDATE last_sent_on = VALUES(last_sent_on), last_sent_at = NOW()`,
    [key, dateISO],
  );
}

async function runScheduledNotifications({ now = new Date(), force = false } = {}) {
  if (!config.telegram.enabled || !config.telegram.token) {
    return { skipped: 'not-configured' };
  }
  const settings = await getSettings();
  if (String(settings.telegram_notifications_enabled) !== '1') {
    return { skipped: 'disabled' };
  }
  if (!force && !isAfterNotifyTime(now, settings.telegram_notify_time)) {
    return { skipped: 'before-time' };
  }

  const today = localDateISO(now);
  const result = { tasks: 0, dueSoon: 0, daily: 0, weekly: 0 };

  if (String(settings.telegram_task_reminders) === '1' && await loadState(NOTIFICATION_KEYS.tasks) !== today) {
    result.tasks = await runTaskReminders();
    await markState(NOTIFICATION_KEYS.tasks, today);
  }
  if (String(settings.telegram_task_reminders) === '1') {
    result.dueSoon = await runTaskDueSoon();
  }
  if (String(settings.telegram_daily_summary) === '1' && await loadState(NOTIFICATION_KEYS.daily) !== today) {
    result.daily = await runDailySummary();
    await markState(NOTIFICATION_KEYS.daily, today);
  }
  const weeklyDay = Number(settings.telegram_weekly_day) || 1;
  if (
    String(settings.telegram_weekly_summary) === '1'
    && weekdayNumber(now) === weeklyDay
    && await loadState(NOTIFICATION_KEYS.weekly) !== today
  ) {
    result.weekly = await runWeeklySummary();
    await markState(NOTIFICATION_KEYS.weekly, today);
  }
  return result;
}

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const result = await runScheduledNotifications();
    if (result.tasks || result.dueSoon || result.daily || result.weekly) {
      console.log(
        `[telegram] notifications sent: ${result.tasks} task, ${result.dueSoon} due-soon, ${result.daily} daily, ${result.weekly} weekly`,
      );
    }
  } catch (error) {
    console.error('[telegram] notification scheduler failed:', error.message);
  } finally {
    ticking = false;
  }
}

function startTelegramNotifications() {
  if (timer) return;
  tick();
  timer = setInterval(tick, TICK_MS);
  if (typeof timer.unref === 'function') timer.unref();
}

function stopTelegramNotifications() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  localDateISO,
  weekdayNumber,
  parseNotifyTime,
  isAfterNotifyTime,
  loadPreferences,
  savePreferences,
  loadRecipients,
  renderTaskReminder,
  renderTaskAssigned,
  renderTaskDueSoon,
  renderDailySummary,
  renderWeeklySummary,
  collectTaskReminders,
  collectDailySummary,
  collectWeeklySummary,
  sendTest,
  notifyTaskAssigned,
  notifyScaleEmptyLots,
  runTaskDueSoon,
  runTaskReminders,
  runDailySummary,
  runWeeklySummary,
  runScheduledNotifications,
  startTelegramNotifications,
  stopTelegramNotifications,
};
