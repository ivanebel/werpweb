'use strict';

const config = require('../../config');
const links = require('./links');
const queries = require('./queries');
const format = require('./formatters');
const taskLibrary = require('../tasks');
const { getSettings } = require('../settings');

function normalizeWord(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function parseCommand(text) {
  const raw = String(text || '').trim();
  if (!raw.startsWith('/')) return { command: null, args: '' };
  const parts = raw.split(/\s+/);
  const command = normalizeWord(parts[0].slice(1).split('@')[0]);
  return { command, args: parts.slice(1).join(' ').trim() };
}

function telegramUserFromMessage(message, chat) {
  const from = message.from || {};
  return {
    id: Number(from.id),
    chatId: Number(chat.id),
    username: from.username || null,
    firstName: from.first_name || null,
    lastName: from.last_name || null,
  };
}

function appButton(text, path) {
  const base = config.telegram.appPublicUrl;
  if (!base) return null;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return { text, url: `${base}${normalizedPath}` };
}

function buttonLabelPart(value, maxLength = 34) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function canCompleteTask(occurrence, link) {
  if (!occurrence || occurrence.status !== 'pending') return false;
  const userId = Number(link && (link.user_id || link.id));
  if (Number(occurrence.assigned_to) === userId) return true;
  return ['admin', 'manager'].includes(String(link && link.role));
}

function buildTaskListReplyMarkup(result, link) {
  const rows = [];
  for (const task of result.tasks || []) {
    if (!canCompleteTask(task, link)) continue;
    const due = task.due_date ? format.formatDate(task.due_date).slice(0, 5) : '—';
    rows.push([{
      text: `✅ ${due} · ${buttonLabelPart(task.title)}`,
      callback_data: `task:complete:${Number(task.id)}`,
    }]);
  }
  const url = appButton('📋 Abrir agenda', '/tasks');
  if (url) rows.push([url]);
  return rows.length ? { inline_keyboard: rows } : null;
}

function buildTaskConfirmReplyMarkup(occurrenceId) {
  const id = Number(occurrenceId);
  return {
    inline_keyboard: [[
      { text: '✅ Sí, completar', callback_data: `task:confirm:${id}` },
      { text: 'Cancelar', callback_data: `task:cancel:${id}` },
    ]],
  };
}

function buildIncidentListReplyMarkup(result) {
  const rows = [];
  for (const incident of result.incidents || []) {
    rows.push([{
      text: `🔎 ${incident.incident_no}`,
      callback_data: `incident:view:${Number(incident.id)}`,
    }]);
  }
  const url = appButton('🚨 Abrir incidentes', '/incidents');
  if (url) rows.push([url]);
  return rows.length ? { inline_keyboard: rows } : null;
}

function buildIncidentDetailReplyMarkup(incident) {
  const url = appButton('Abrir en el ERP', `/incidents/${Number(incident.id)}`);
  return url ? { inline_keyboard: [[url]] } : null;
}

function buildOrderDetailReplyMarkup(order) {
  const base = config.telegram.appPublicUrl;
  if (!base || !order || !order.id) return null;
  return {
    inline_keyboard: [[{
      text: 'Abrir en el ERP',
      url: `${base}/manufacturing/production-orders/${Number(order.id)}/readonly`,
    }]],
  };
}

function parseCallbackData(data) {
  const raw = String(data || '').trim();
  const parts = raw.split(':');
  if (parts.length !== 3) return null;
  const [domain, action, rawId] = parts;
  if (!/^\d+$/.test(rawId)) return null;
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  if (domain === 'task' && ['complete', 'confirm', 'cancel'].includes(action)) {
    return { domain, action, id };
  }
  if (domain === 'incident' && action === 'view') {
    return { domain, action, id };
  }
  return null;
}

async function handleCallbackQuery(callbackQuery) {
  const message = callbackQuery && callbackQuery.message;
  const from = callbackQuery && callbackQuery.from;
  if (!message || !message.chat || message.chat.type !== 'private' || !from || !from.id) {
    return null;
  }
  const link = await links.loadLinkByTelegramUser(Number(from.id));
  if (!link || Number(link.is_active) !== 1) {
    return {
      answerText: 'Tu cuenta de Telegram no está vinculada a un usuario activo del ERP.',
      answerAlert: true,
      user: null,
    };
  }
  if (Number(link.chat_id) !== Number(message.chat.id)) {
    return {
      answerText: 'Esta acción no corresponde a tu chat de Telegram.',
      answerAlert: true,
      user: link,
    };
  }
  await links.touchLink(link.id);

  const action = parseCallbackData(callbackQuery.data);
  if (!action) {
    return { answerText: 'Opción no válida.', answerAlert: true, user: link };
  }

  if (action.domain === 'task') {
    if (action.action === 'cancel') {
      return {
        answerText: 'Cancelado',
        editMessage: { text: '❌ Operación cancelada.', replyMarkup: { inline_keyboard: [] } },
        user: link,
      };
    }

    const occurrence = await queries.findTaskOccurrence(action.id);
    if (!occurrence) {
      return { answerText: 'No encontré la tarea.', answerAlert: true, user: link };
    }
    if (occurrence.status !== 'pending') {
      return {
        answerText: 'La tarea ya fue completada.',
        answerAlert: true,
        user: link,
        editMessage: {
          text: format.formatTaskCompleted(occurrence, { actorName: occurrence.completed_by_name || null }),
          replyMarkup: { inline_keyboard: [] },
        },
      };
    }
    if (!canCompleteTask(occurrence, link)) {
      return {
        answerText: 'No tenés permiso para completar esta tarea.',
        answerAlert: true,
        user: link,
      };
    }
    if (action.action === 'complete') {
      return {
        answerText: '',
        sendMessage: {
          text: format.formatTaskConfirmation(occurrence, { actorName: link.user_name }),
          replyMarkup: buildTaskConfirmReplyMarkup(occurrence.id),
        },
        user: link,
      };
    }
    if (action.action === 'confirm') {
      try {
        await taskLibrary.completeOccurrence({ id: occurrence.id, userId: Number(link.user_id) });
      } catch (error) {
        if (error && error.status === 422) {
          return {
            answerText: 'La tarea ya fue completada.',
            answerAlert: true,
            user: link,
            editMessage: {
              text: format.formatTaskCompleted(occurrence, { actorName: link.user_name }),
              replyMarkup: { inline_keyboard: [] },
            },
          };
        }
        throw error;
      }
      return {
        answerText: '✅ Tarea completada',
        editMessage: {
          text: format.formatTaskCompleted(occurrence, { actorName: link.user_name }),
          replyMarkup: { inline_keyboard: [] },
        },
        user: link,
      };
    }
  }

  if (action.domain === 'incident' && action.action === 'view') {
    const incident = await queries.findIncident(action.id);
    if (!incident) {
      return { answerText: 'No encontré el incidente.', answerAlert: true, user: link };
    }
    return {
      answerText: '',
      sendMessage: {
        text: format.formatIncidentDetail(incident),
        replyMarkup: buildIncidentDetailReplyMarkup(incident),
      },
      user: link,
    };
  }

  return { answerText: 'Opción no válida.', answerAlert: true, user: link };
}

async function handleMessage(message, chat) {
  const text = String(message.text || '');
  const { command, args } = parseCommand(text);
  const telegramUser = telegramUserFromMessage(message, chat);

  if (!command) {
    const existing = await links.loadLinkByTelegramUser(telegramUser.id);
    return {
      text: existing && existing.is_active ? format.helpMessage() : format.linkInstructions(),
      user: existing || null,
    };
  }

  if (command === 'vincular' || command === 'link') {
    const code = args.split(/\s+/)[0] || '';
    if (!code) {
      return {
        text: 'Usá <code>/vincular CODIGO</code> con el código que generaste en <b>Mi perfil</b>.',
        user: null,
      };
    }
    const result = await links.linkTelegramUser(code, telegramUser);
    if (result.ok) {
      return { text: format.linkedMessage(result.user), user: result.user };
    }
    if (result.reason === 'inactive_user') {
      return { text: 'El usuario del ERP está inactivo. Hablá con un administrador.', user: null };
    }
    return {
      text: 'Código inválido o vencido. Generá uno nuevo desde <b>Mi perfil</b> en el ERP.',
      user: null,
    };
  }

  if (command === 'desvincular' || command === 'unlink') {
    await links.revokeTelegramLink(telegramUser.id);
    return {
      text: 'Tu cuenta de Telegram fue desvinculada del ERP.',
      user: null,
    };
  }

  if (['start', 'ayuda', 'help', 'comandos'].includes(command)) {
    return { text: format.helpMessage(), user: null };
  }

  const link = await links.loadLinkByTelegramUser(telegramUser.id);
  if (!link || Number(link.is_active) !== 1) {
    return { text: format.linkInstructions(), user: null };
  }
  await links.touchLink(link.id);

  if (['produccion', 'producciones', 'ordenes'].includes(command)) {
    const statuses = format.statusesForFilter(args || 'activas');
    const result = await queries.listProductionOrders(statuses, 10);
    return { text: format.formatOrderList(result, statuses), user: link };
  }

  if (['tareas', 'agenda'].includes(command)) {
    await taskLibrary.ensureAllTaskOccurrences();
    const filter = queries.taskFilterFromArgs(args);
    const result = await queries.listTaskOccurrences({
      userId: Number(link.user_id),
      filter,
      limit: 8,
    });
    return {
      text: format.formatTaskList(result, filter),
      user: link,
      replyMarkup: buildTaskListReplyMarkup(result, link),
    };
  }

  if (command === 'incidentes') {
    const filter = queries.incidentFilterFromArgs(args);
    const result = await queries.listIncidents({
      userId: Number(link.user_id),
      filter,
      limit: 8,
    });
    return {
      text: format.formatIncidentList(result, filter),
      user: link,
      replyMarkup: buildIncidentListReplyMarkup(result),
    };
  }

  if (['incidente', 'inc'].includes(command)) {
    const reference = args.split(/\s+/)[0] || '';
    if (!reference) {
      return {
        text: 'Usá <code>/incidente INC-2026-0001</code> o <code>/incidentes</code> para ver la lista.',
        user: link,
      };
    }
    const incident = await queries.findIncident(reference);
    if (!incident) {
      return {
        text: `No encontré el incidente <b>${format.escapeHtml(reference)}</b>. Probá con <code>/incidentes</code>.`,
        user: link,
      };
    }
    return {
      text: format.formatIncidentDetail(incident),
      user: link,
      replyMarkup: buildIncidentDetailReplyMarkup(incident),
    };
  }

  if (['orden', 'op', 'detalle'].includes(command)) {
    const reference = args.split(/\s+/)[0] || '';
    if (!reference) {
      return { text: 'Usá <code>/orden PRD-2026-0006</code>.', user: link };
    }
    const order = await queries.findProductionOrder(reference);
    if (!order) {
      return {
        text: `No encontré la orden <b>${format.escapeHtml(reference)}</b>. Probá con <code>/produccion</code> para ver las órdenes activas.`,
        user: link,
      };
    }
    const [orderLines, requirements] = await Promise.all([
      queries.getOrderLines(order.id),
      queries.getOrderRequirements(order.id),
    ]);
    return {
      text: format.formatOrderDetail(order, orderLines, requirements),
      user: link,
      replyMarkup: buildOrderDetailReplyMarkup(order),
    };
  }

  if (command === 'faltantes' || command === 'faltante') {
    const result = await queries.listShortageOrders(queries.ACTIVE_STATUSES, 10);
    return { text: format.formatShortages(result), user: link };
  }

  if (['stock', 'existencia', 'existencias'].includes(command)) {
    const reference = args.split(/\s+/)[0] || '';
    if (!reference) {
      return {
        text: 'Usá <code>/stock 32</code> para consultar SKU-00032, o <code>/stock SKU-00032</code>.',
        user: link,
      };
    }
    const result = await queries.getProductBySku(reference);
    return {
      text: result.product
        ? format.formatProductStock(result.product, result.matched_sku, reference)
        : format.formatStockNotFound(reference, result.candidates),
      user: link,
    };
  }

  if (['price', 'precio', 'precios'].includes(command)) {
    const reference = args.split(/\s+/)[0] || '';
    if (!reference) {
      return {
        text: 'Usá <code>/price 32</code> para consultar SKU-00032, o <code>/price SKU-00032</code>.',
        user: link,
      };
    }
    const result = await queries.getProductBySku(reference);
    if (!result.product) {
      return { text: format.formatPriceNotFound(reference, result.candidates), user: link };
    }
    const settings = await getSettings();
    return {
      text: format.formatProductPrice(result.product, reference, settings.currency || 'USD'),
      user: link,
    };
  }

  return { text: format.helpMessage(), user: link };
}

module.exports = {
  normalizeWord,
  parseCommand,
  parseCallbackData,
  telegramUserFromMessage,
  canCompleteTask,
  buildTaskListReplyMarkup,
  buildTaskConfirmReplyMarkup,
  buildIncidentListReplyMarkup,
  buildIncidentDetailReplyMarkup,
  buildOrderDetailReplyMarkup,
  handleMessage,
  handleCallbackQuery,
};
