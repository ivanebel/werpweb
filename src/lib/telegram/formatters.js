'use strict';

const config = require('../../config');

const STATUS_LABELS = {
  planned: 'Planificada',
  released: 'Liberada',
  in_progress: 'En proceso',
  completed: 'Completada',
  cancelled: 'Cancelada',
};

const TASK_PRIORITY_LABELS = {
  low: 'Baja',
  medium: 'Media',
  high: 'Alta',
};

const TASK_AREA_LABELS = {
  production: 'Producción',
  pos: 'POS',
  warehouse: 'Depósito',
  quality: 'Calidad',
  maintenance: 'Mantenimiento',
  systems: 'Sistemas',
  safety: 'Seguridad',
  administration: 'Administración',
  other: 'Otras',
};

const TASK_FILTER_LABELS = {
  mias: 'Mis tareas pendientes',
  hoy: 'Mis tareas para hoy',
  vencidas: 'Mis tareas vencidas',
  semana: 'Mis tareas de los próximos 7 días',
  todas: 'Todas las tareas pendientes',
  'sin-asignar': 'Tareas sin responsable',
};

const INCIDENT_STATUS_LABELS = {
  open: 'Abierto',
  in_progress: 'En proceso',
  waiting: 'En espera',
  resolved: 'Resuelto',
  closed: 'Cerrado',
  cancelled: 'Cancelado',
};

const INCIDENT_SEVERITY_LABELS = {
  low: 'Baja',
  medium: 'Media',
  high: 'Alta',
  critical: 'Crítica',
};

const INCIDENT_AREA_LABELS = {
  production: 'Producción',
  pos: 'POS',
  warehouse: 'Depósito',
  quality: 'Calidad',
  maintenance: 'Mantenimiento',
  systems: 'Sistemas',
  safety: 'Seguridad',
  other: 'Otras',
};

const INCIDENT_FILTER_LABELS = {
  activos: 'Incidentes activos',
  mios: 'Mis incidentes activos',
  urgentes: 'Incidentes urgentes',
  'sin-asignar': 'Incidentes sin responsable',
  todos: 'Todos los incidentes',
};

const STATUS_FILTERS = {
  planificadas: ['planned'],
  planificada: ['planned'],
  liberadas: ['released'],
  liberada: ['released'],
  'en-proceso': ['in_progress'],
  'en proceso': ['in_progress'],
  proceso: ['in_progress'],
  completadas: ['completed'],
  completada: ['completed'],
  canceladas: ['cancelled'],
  cancelada: ['cancelled'],
  activas: ['planned', 'released', 'in_progress'],
  todas: ['planned', 'released', 'in_progress', 'completed', 'cancelled'],
};

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatQty(value) {
  const n = Number(value) || 0;
  try {
    return new Intl.NumberFormat('es-AR', { maximumFractionDigits: 3 }).format(n);
  } catch {
    return String(n);
  }
}

function formatDate(value) {
  if (!value) return '—';
  const raw = String(value).slice(0, 10);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return escapeHtml(raw);
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function localDateISO(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function statusLabel(status) {
  return STATUS_LABELS[status] || escapeHtml(status || '');
}

function statusesForFilter(filter) {
  const normalized = String(filter || '').trim().toLowerCase();
  return STATUS_FILTERS[normalized] || STATUS_FILTERS.activas;
}

function filterLabel(statuses) {
  const labels = (statuses || []).map(statusLabel);
  return labels.length ? labels.join(', ') : 'Activas';
}

function orderLink(order) {
  const base = config.telegram.appPublicUrl;
  if (!base || !order || !order.id) return '';
  return `<a href="${escapeHtml(base)}/manufacturing/production-orders/${Number(order.id)}/readonly">Abrir en el ERP</a>`;
}

function helpMessage() {
  const bot = config.telegram.username ? `@${config.telegram.username}` : null;
  const botPhrase = bot ? ` a ${escapeHtml(bot)}` : ' al bot de Telegram de la empresa';
  return [
    '<b>Consultas y acciones del ERP</b>',
    '',
    '<b>Producción</b>',
    '/produccion — órdenes activas',
    '/produccion planificadas',
    '/produccion liberadas',
    '/produccion en-proceso',
    '/produccion todas',
    '/orden PRD-2026-0006 — detalle de una orden',
    '/faltantes — órdenes con faltantes de materiales',
    '',
    '<b>Stock y precios</b>',
    '/stock 32 — stock de un producto (SKU-00032)',
    '/price 32 — precios de un producto (SKU-00032)',
    '',
    '<b>Tareas</b>',
    '/tareas — mis tareas pendientes',
    '/tareas hoy · vencidas · semana · todas · sin-asignar',
    '',
    '<b>Incidentes</b>',
    '/incidentes — incidentes activos',
    '/incidentes mios · urgentes · sin-asignar · todos',
    '/incidente INC-2026-0001 — detalle de un incidente',
    '',
    '<b>Cuenta</b>',
    '/vincular CODIGO — vincular tu cuenta del ERP',
    '/desvincular — quitar el vínculo actual',
    '',
    `Para vincular tu cuenta, ingresá a <b>Mi perfil</b> en el ERP, generá un código y enviá <code>/vincular CODIGO</code>${botPhrase}.`,
  ].join('\n');
}

function linkInstructions() {
  const bot = config.telegram.username ? `@${config.telegram.username}` : null;
  const botPhrase = bot ? ` a ${escapeHtml(bot)}` : ' al bot de Telegram de la empresa';
  return [
    '<b>Tu cuenta todavía no está vinculada.</b>',
    '',
    '1. Ingresá a <b>Mi perfil</b> en el ERP.',
    '2. Generá un código de vinculación de Telegram.',
    `3. Enviá <code>/vincular CODIGO</code>${botPhrase}.`,
    '',
    'El código vence a los 10 minutos.',
  ].join('\n');
}

function linkedMessage(user) {
  return [
    `<b>Cuenta vinculada</b> como ${escapeHtml(user.name)} (${escapeHtml(user.role)}).`,
    '',
    'Ya podés usar /produccion, /orden, /faltantes, /stock, /price, /tareas e /incidentes.',
  ].join('\n');
}

function formatOrderList(result, statuses) {
  const orders = result.orders || [];
  if (!orders.length) {
    return `No hay órdenes de producción para el filtro <b>${escapeHtml(filterLabel(statuses))}</b>.`;
  }
  const parts = [`<b>Órdenes de producción</b> · ${escapeHtml(filterLabel(statuses))}`, ''];
  for (const order of orders) {
    parts.push(`<b>${escapeHtml(order.production_no)}</b> · ${statusLabel(order.status)}`);
    if (order.products && order.products.length) {
      for (const product of order.products) {
        parts.push(`• ${escapeHtml(product.name)} — ${formatQty(product.quantity)} ${escapeHtml(product.unit)}`);
      }
    } else {
      parts.push('• Sin productos cargados');
    }
    if (order.due_date) parts.push(`Vence: ${formatDate(order.due_date)}`);
    if (order.customer_name || order.order_no) {
      parts.push(`Cliente: ${escapeHtml(order.customer_name || '')}${order.order_no ? ` · ${escapeHtml(order.order_no)}` : ''}`);
    }
    const link = orderLink(order);
    if (link) parts.push(link);
    parts.push('');
  }
  if (result.total > result.shown) {
    parts.push(`Hay ${result.total - result.shown} orden(es) más. Usá un filtro más específico o mirá el ERP.`);
    parts.push('');
  }
  parts.push(`Total: ${result.total} orden(es)`);
  return parts.join('\n');
}

function formatOrderDetail(order, lines, requirements) {
  const parts = [
    `<b>${escapeHtml(order.production_no)}</b> · ${statusLabel(order.status)}`,
  ];
  if (order.start_date) parts.push(`Inicio: ${formatDate(order.start_date)}`);
  if (order.due_date) parts.push(`Vence: ${formatDate(order.due_date)}`);
  if (order.completed_at) parts.push(`Completada: ${formatDate(order.completed_at)}`);
  if (order.customer_name || order.order_no) {
    parts.push(`Cliente: ${escapeHtml(order.customer_name || '')}${order.order_no ? ` · ${escapeHtml(order.order_no)}` : ''}`);
  }
  parts.push('', '<b>Productos</b>');
  if (lines.length) {
    for (const line of lines) {
      parts.push(`• ${escapeHtml(line.name)} — ${formatQty(line.quantity)} ${escapeHtml(line.unit)}`);
      if (line.lot_number) parts.push(`  Lote: ${escapeHtml(line.lot_number)}`);
      if (line.expiry_date) parts.push(`  Vence: ${formatDate(line.expiry_date)}`);
    }
  } else {
    parts.push('• Sin productos cargados');
  }

  parts.push('', '<b>Materiales</b>');
  if (requirements.length) {
    const visible = requirements.slice(0, 15);
    for (const requirement of visible) {
      const name = requirement.material_name || requirement.class_name || requirement.component_name || 'Material';
      parts.push(`• ${escapeHtml(name)}: ${formatQty(requirement.quantity_required)} ${escapeHtml(requirement.unit)}`);
      parts.push(
        `  Asignado ${formatQty(requirement.quantity_allocated)} · Consumido ${formatQty(requirement.quantity_consumed)} · Faltante ${formatQty(requirement.shortage_qty)}`,
      );
    }
    if (requirements.length > visible.length) {
      parts.push(`… y ${requirements.length - visible.length} material(es) más.`);
    }
    const shortage = requirements.filter((row) => Number(row.shortage_qty) > 0.00005);
    parts.push('');
    parts.push(shortage.length ? '<b>Hay faltantes de materiales.</b>' : '<b>Sin faltantes de materiales.</b>');
  } else {
    parts.push('• Sin requerimientos de materiales.');
  }

  const link = orderLink(order);
  if (link) parts.push('', link);
  return parts.join('\n');
}

function formatShortages(result) {
  const orders = result.orders || [];
  if (!orders.length) return '<b>Sin faltantes</b>\nNo hay órdenes activas con faltantes de materiales.';
  const parts = ['<b>Órdenes con faltantes de materiales</b>', ''];
  for (const order of orders) {
    parts.push(`<b>${escapeHtml(order.production_no)}</b> · ${statusLabel(order.status)}`);
    if (order.due_date) parts.push(`Vence: ${formatDate(order.due_date)}`);
    for (const material of order.materials) {
      parts.push(`• ${escapeHtml(material.name)}: faltan ${formatQty(material.shortage_qty)} ${escapeHtml(material.unit)}`);
    }
    const link = orderLink(order);
    if (link) parts.push(link);
    parts.push('');
  }
  if (result.total > result.shown) {
    parts.push(`Hay ${result.total - result.shown} orden(es) más con faltantes.`);
    parts.push('');
  }
  parts.push(`Total: ${result.total} orden(es)`);
  return parts.join('\n');
}

function taskPriorityLabel(priority) {
  return TASK_PRIORITY_LABELS[priority] || escapeHtml(priority || '');
}

function taskAreaLabel(area) {
  return TASK_AREA_LABELS[area] || escapeHtml(area || '');
}

function taskOwnerLabel(task) {
  if (!task) return '';
  const employee = [task.assigned_employee_first, task.assigned_employee_last]
    .filter(Boolean)
    .join(' ')
    .trim();
  return task.assigned_name || employee || '';
}

function incidentStatusLabel(status) {
  return INCIDENT_STATUS_LABELS[status] || escapeHtml(status || '');
}

function incidentSeverityLabel(severity) {
  return INCIDENT_SEVERITY_LABELS[severity] || escapeHtml(severity || '');
}

function incidentAreaLabel(area) {
  return INCIDENT_AREA_LABELS[area] || escapeHtml(area || '');
}

function truncateText(value, maxLength = 600) {
  const text = String(value || '').trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength).trimEnd()}…`;
}

function formatTaskList(result, filter) {
  const tasks = result.tasks || [];
  const selected = result.filter || filter || 'mias';
  const title = TASK_FILTER_LABELS[selected] || TASK_FILTER_LABELS.mias;
  if (!tasks.length) {
    return `📋 <b>${escapeHtml(title)}</b>\nNo hay tareas pendientes para este filtro.`;
  }
  const today = localDateISO();
  const parts = [`📋 <b>${escapeHtml(title)}</b>`, ''];
  for (const task of tasks) {
    const due = String(task.due_date || '').slice(0, 10);
    const overdue = due && due < today;
    parts.push(`• <b>${escapeHtml(task.title)}</b>`);
    parts.push(`  Vence: ${formatDate(task.due_date)}${overdue ? ' · ⚠️ Vencida' : ''}`);
    const meta = [
      `Prioridad: ${taskPriorityLabel(task.priority)}`,
      `Área: ${taskAreaLabel(task.area)}`,
    ];
    if (!['mias', 'hoy', 'vencidas', 'semana'].includes(selected)) {
      const owner = taskOwnerLabel(task);
      meta.push(owner ? `Responsable: ${escapeHtml(owner)}` : 'Sin responsable');
    }
    parts.push(`  ${meta.join(' · ')}`);
    parts.push('');
  }
  if (result.total > result.shown) {
    parts.push(`Hay ${result.total - result.shown} tarea(s) más.`);
  }
  parts.push(`Total: ${result.total} tarea(s)`);
  return trimMessage(parts.join('\n'));
}

function formatTaskConfirmation(task, { actorName = null } = {}) {
  const due = String(task.due_date || '').slice(0, 10);
  const overdue = due && due < localDateISO();
  const owner = taskOwnerLabel(task);
  const parts = [
    '<b>¿Completar esta tarea?</b>',
    '',
    `📋 <b>${escapeHtml(task.title)}</b>`,
    `Vence: ${formatDate(task.due_date)}${overdue ? ' · ⚠️ Vencida' : ''}`,
    `Prioridad: ${taskPriorityLabel(task.priority)} · Área: ${taskAreaLabel(task.area)}`,
    `Responsable: ${owner ? escapeHtml(owner) : 'Sin responsable'}`,
  ];
  const description = truncateText(task.description, 700);
  if (description) parts.push('', escapeHtml(description));
  parts.push(
    '',
    actorName
      ? `Se registrará como completada por <b>${escapeHtml(actorName)}</b>.`
      : 'Se registrará como completada.',
  );
  return trimMessage(parts.join('\n'));
}

function formatTaskCompleted(task, { actorName = null } = {}) {
  const parts = [
    '✅ <b>Tarea completada</b>',
    '',
    `📋 <b>${escapeHtml(task.title)}</b>`,
    `Vence: ${formatDate(task.due_date)}`,
  ];
  if (actorName) parts.push(`Completada por ${escapeHtml(actorName)}.`);
  return trimMessage(parts.join('\n'));
}

function formatIncidentList(result, filter) {
  const incidents = result.incidents || [];
  const selected = result.filter || filter || 'activos';
  const title = INCIDENT_FILTER_LABELS[selected] || INCIDENT_FILTER_LABELS.activos;
  if (!incidents.length) {
    return `🚨 <b>${escapeHtml(title)}</b>\nNo hay incidentes para este filtro.`;
  }
  const parts = [`🚨 <b>${escapeHtml(title)}</b>`, ''];
  for (const incident of incidents) {
    parts.push(
      `• <b>${escapeHtml(incident.incident_no)}</b> · ${incidentStatusLabel(incident.status)} · ${incidentSeverityLabel(incident.severity)}`,
    );
    parts.push(`  ${escapeHtml(incident.title)}`);
    const meta = [`Área: ${incidentAreaLabel(incident.area)}`];
    meta.push(
      incident.assigned_to_name
        ? `Responsable: ${escapeHtml(incident.assigned_to_name)}`
        : 'Sin responsable',
    );
    if (incident.due_at) meta.push(`Vence: ${formatDate(incident.due_at)}`);
    parts.push(`  ${meta.join(' · ')}`);
    if (incident.last_activity_at) {
      parts.push(`  Última actividad: ${formatDate(incident.last_activity_at)}`);
    }
    parts.push('');
  }
  if (result.total > result.shown) {
    parts.push(`Hay ${result.total - result.shown} incidente(s) más.`);
  }
  parts.push(`Total: ${result.total} incidente(s)`);
  return trimMessage(parts.join('\n'));
}

function formatIncidentDetail(incident) {
  const parts = [
    `🚨 <b>${escapeHtml(incident.incident_no)}</b>`,
    `<b>${escapeHtml(incident.title)}</b>`,
    '',
    `Estado: ${incidentStatusLabel(incident.status)} · Severidad: ${incidentSeverityLabel(incident.severity)}`,
    `Área: ${incidentAreaLabel(incident.area)}`,
    `Reportado por: ${escapeHtml(incident.reported_by_name || '—')} · ${formatDate(incident.reported_at)}`,
    `Responsable: ${incident.assigned_to_name ? escapeHtml(incident.assigned_to_name) : 'Sin asignar'}`,
  ];
  if (incident.due_at) parts.push(`Vence: ${formatDate(incident.due_at)}`);
  const location = [
    incident.machine_name,
    incident.production_line_name,
    incident.pos_location_name,
  ].filter(Boolean);
  if (location.length) parts.push(`Ubicación: ${escapeHtml(location.join(' · '))}`);
  parts.push('', '<b>Descripción</b>', escapeHtml(truncateText(incident.description, 1200) || '—'));
  if (incident.resolution) {
    parts.push('', '<b>Resolución</b>', escapeHtml(truncateText(incident.resolution, 800)));
  }
  if (incident.resolved_at) parts.push('', `Resuelto: ${formatDate(incident.resolved_at)}`);
  if (incident.closed_at) parts.push(`Cerrado: ${formatDate(incident.closed_at)}`);
  if (incident.last_activity_at) {
    parts.push('', `Última actividad: ${formatDate(incident.last_activity_at)}`);
  }
  return trimMessage(parts.join('\n'));
}

function trimMessage(text) {
  const value = String(text || '');
  if (value.length <= 4096) return value;
  return `${value.slice(0, 3900)}\n… mensaje truncado.`;
}

function formatProductStock(product, matchedSku, reference) {
  const tracked = Number(product.track_stock) === 1;
  const stock = Number(product.stock_qty) || 0;
  const reorder = Number(product.reorder_level) || 0;
  const low = tracked && reorder > 0 && stock <= reorder;
  const lines = [
    `<b>${escapeHtml(product.name)}</b>`,
    `SKU: <code>${escapeHtml(product.sku)}</code>`,
    '',
  ];
  if (reference && String(reference).trim().toUpperCase() !== String(product.sku).toUpperCase()) {
    lines.push(`Buscado como: ${escapeHtml(reference)}`);
  }
  if (tracked) {
    lines.push(`Stock actual: <b>${formatQty(stock)} ${escapeHtml(product.unit)}</b>`);
    if (reorder > 0) {
      lines.push(`Nivel de reposición: ${formatQty(reorder)} ${escapeHtml(product.unit)}`);
    }
    lines.push(low ? '<b>⚠️ Bajo stock</b>' : 'Stock OK');
  } else {
    lines.push('Stock: sin control');
  }
  if (product.status === 'inactive') lines.push('Producto inactivo.');
  return lines.join('\n');
}

function formatStockNotFound(reference, candidates) {
  const attempted = (candidates || [])
    .map((candidate) => `<code>${escapeHtml(candidate)}</code>`)
    .join(', ');
  return [
    `No encontré un producto con SKU <b>${escapeHtml(reference)}</b>.`,
    attempted ? `Probé con: ${attempted}.` : '',
    '',
    'Usá <code>/stock 32</code> para SKU-00032 o el SKU completo.',
  ].filter(Boolean).join('\n');
}

function formatMoney(value, currency = 'USD') {
  const amount = Number(value) || 0;
  try {
    return new Intl.NumberFormat('es-AR', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

function formatProductPrice(product, reference, currency = 'USD') {
  const brand = product.brand_name ? `${escapeHtml(product.brand_name)} - ` : '';
  const lines = [
    `<b>${brand}${escapeHtml(product.name)}</b>`,
    `SKU: <code>${escapeHtml(product.sku)}</code>`,
  ];
  if (reference && String(reference).trim().toUpperCase() !== String(product.sku).toUpperCase()) {
    lines.push(`Buscado como: ${escapeHtml(reference)}`);
  }
  lines.push(
    '',
    `Costo bruto: ${formatMoney(product.cost_gross_price, currency)}`,
    `Costo neto: ${formatMoney(product.cost_price, currency)}`,
    `Venta bruta: ${formatMoney(product.sale_gross_price, currency)}`,
    `Venta neta: ${formatMoney(product.sale_price, currency)}`,
  );
  if (product.status === 'inactive') lines.push('', 'Producto inactivo.');
  return lines.join('\n');
}

function formatPriceNotFound(reference, candidates) {
  const attempted = (candidates || [])
    .map((candidate) => `<code>${escapeHtml(candidate)}</code>`)
    .join(', ');
  return [
    `No encontré un producto con SKU <b>${escapeHtml(reference)}</b>.`,
    attempted ? `Probé con: ${attempted}.` : '',
    '',
    'Usá <code>/price 32</code> para SKU-00032 o el SKU completo.',
  ].filter(Boolean).join('\n');
}

module.exports = {
  STATUS_LABELS,
  STATUS_FILTERS,
  TASK_PRIORITY_LABELS,
  TASK_AREA_LABELS,
  TASK_FILTER_LABELS,
  INCIDENT_STATUS_LABELS,
  INCIDENT_SEVERITY_LABELS,
  INCIDENT_AREA_LABELS,
  INCIDENT_FILTER_LABELS,
  escapeHtml,
  formatQty,
  formatDate,
  localDateISO,
  statusLabel,
  statusesForFilter,
  filterLabel,
  orderLink,
  helpMessage,
  linkInstructions,
  linkedMessage,
  formatOrderList,
  formatOrderDetail,
  formatShortages,
  formatProductStock,
  formatStockNotFound,
  formatMoney,
  formatProductPrice,
  formatPriceNotFound,
  taskPriorityLabel,
  taskAreaLabel,
  taskOwnerLabel,
  incidentStatusLabel,
  incidentSeverityLabel,
  incidentAreaLabel,
  formatTaskList,
  formatTaskConfirmation,
  formatTaskCompleted,
  formatIncidentList,
  formatIncidentDetail,
  trimMessage,
};
