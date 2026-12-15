'use strict';

const { query, one } = require('../../db');

const ACTIVE_STATUSES = ['planned', 'released', 'in_progress'];
const ALL_STATUSES = ['planned', 'released', 'in_progress', 'completed', 'cancelled'];

function validStatuses(statuses) {
  const list = [...new Set((statuses || []).filter((status) => ALL_STATUSES.includes(status)))];
  return list.length ? list : ACTIVE_STATUSES;
}

async function listProductionOrders(statuses = ACTIVE_STATUSES, limit = 10) {
  const selected = validStatuses(statuses);
  const placeholders = selected.map(() => '?').join(',');
  const rows = await query(
    `SELECT po.id, po.production_no, po.status, po.start_date, po.due_date,
            po.completed_at, so.order_no, c.company_name AS customer_name
       FROM production_orders po
       LEFT JOIN sales_orders so ON so.id = po.sales_order_id
       LEFT JOIN customers c ON c.id = so.customer_id
      WHERE po.status IN (${placeholders})
      ORDER BY (po.due_date IS NULL), po.due_date, po.id
      LIMIT ?`,
    [...selected, Number(limit) || 10],
  );
  const totalRows = await query(
    `SELECT COUNT(*) AS count
       FROM production_orders
      WHERE status IN (${placeholders})`,
    selected,
  );
  const ids = rows.map((row) => Number(row.id));
  if (ids.length) {
    const linePlaceholders = ids.map(() => '?').join(',');
    const lines = await query(
      `SELECT l.production_order_id, l.quantity, l.lot_number, l.expiry_date,
              p.sku, p.name, p.unit
         FROM production_order_lines l
         JOIN products p ON p.id = l.product_id
        WHERE l.production_order_id IN (${linePlaceholders})
        ORDER BY l.sort_order, l.id`,
      ids,
    );
    const byOrder = new Map();
    for (const line of lines) {
      const key = Number(line.production_order_id);
      const list = byOrder.get(key) || [];
      list.push({
        quantity: Number(line.quantity) || 0,
        lot_number: line.lot_number,
        expiry_date: line.expiry_date,
        sku: line.sku,
        name: line.name,
        unit: line.unit,
      });
      byOrder.set(key, list);
    }
    for (const row of rows) {
      row.products = byOrder.get(Number(row.id)) || [];
    }
  } else {
    for (const row of rows) row.products = [];
  }
  return {
    orders: rows,
    total: Number(totalRows[0] && totalRows[0].count) || 0,
    shown: rows.length,
    statuses: selected,
  };
}

async function findProductionOrder(reference) {
  const raw = String(reference || '').trim();
  if (!raw) return null;
  const numeric = /^\d+$/.test(raw) ? Number(raw) : 0;
  return one(
    `SELECT po.*, so.order_no, c.company_name AS customer_name
       FROM production_orders po
       LEFT JOIN sales_orders so ON so.id = po.sales_order_id
       LEFT JOIN customers c ON c.id = so.customer_id
      WHERE UPPER(po.production_no) = UPPER(?)
         OR po.id = ?
      LIMIT 1`,
    [raw, numeric],
  );
}

async function getOrderLines(orderId) {
  return query(
    `SELECT l.quantity, l.lot_number, l.expiry_date,
            p.sku, p.name, p.unit
       FROM production_order_lines l
       JOIN products p ON p.id = l.product_id
      WHERE l.production_order_id = ?
      ORDER BY l.sort_order, l.id`,
    [orderId],
  );
}

async function getOrderRequirements(orderId) {
  return query(
    `SELECT r.*, mc.code AS class_code, mc.name AS class_name,
            p.sku AS component_sku, p.name AS component_name,
            COALESCE(mc.name, p.name) AS material_name
       FROM production_order_requirements r
       LEFT JOIN material_classes mc ON mc.id = r.material_class_id
       LEFT JOIN products p ON p.id = r.component_id
      WHERE r.production_order_id = ?
      ORDER BY r.sort_order, r.id`,
    [orderId],
  );
}

async function listShortageOrders(statuses = ACTIVE_STATUSES, limit = 10) {
  const selected = validStatuses(statuses);
  const placeholders = selected.map(() => '?').join(',');
  const rows = await query(
    `SELECT po.id, po.production_no, po.status, po.due_date,
            r.shortage_qty, r.unit,
            COALESCE(mc.name, p.name) AS material_name
       FROM production_order_requirements r
       JOIN production_orders po ON po.id = r.production_order_id
       LEFT JOIN material_classes mc ON mc.id = r.material_class_id
       LEFT JOIN products p ON p.id = r.component_id
      WHERE po.status IN (${placeholders})
        AND r.shortage_qty > 0.00005
      ORDER BY (po.due_date IS NULL), po.due_date, po.id, r.sort_order, r.id`,
    selected,
  );
  const grouped = new Map();
  for (const row of rows) {
    const key = Number(row.id);
    let order = grouped.get(key);
    if (!order) {
      order = {
        id: Number(row.id),
        production_no: row.production_no,
        status: row.status,
        due_date: row.due_date,
        materials: [],
      };
      grouped.set(key, order);
    }
    order.materials.push({
      name: row.material_name,
      unit: row.unit,
      shortage_qty: Number(row.shortage_qty) || 0,
    });
  }
  const orders = [...grouped.values()];
  return {
    orders: orders.slice(0, Number(limit) || 10),
    total: orders.length,
    shown: Math.min(orders.length, Number(limit) || 10),
    statuses: selected,
  };
}

function skuCandidates(reference) {
  const raw = String(reference || '').trim();
  if (!raw) return [];
  const candidates = [];
  const add = (value) => {
    const normalized = String(value || '').trim().toUpperCase();
    if (normalized && !candidates.includes(normalized)) candidates.push(normalized);
  };
  add(raw);
  const digits = raw.match(/^(?:SKU-?)?(\d+)$/i);
  if (digits) {
    add(`SKU-${digits[1].padStart(5, '0')}`);
  }
  return candidates;
}

async function getProductBySku(reference) {
  const candidates = skuCandidates(reference);
  for (const candidate of candidates) {
    const product = await one(
      `SELECT p.id, p.sku, p.name, p.unit, p.stock_qty, p.reorder_level,
              p.track_stock, p.status, p.is_manufactured, p.is_sellable,
              p.is_purchasable, p.cost_gross_price, p.cost_vat_rate,
              p.cost_levy_rate, p.cost_price, p.sale_gross_price,
              p.sale_vat_rate, p.sale_price, b.name AS brand_name
         FROM products p
         LEFT JOIN brands b ON b.id = p.brand_id
        WHERE UPPER(p.sku) = ?
        LIMIT 1`,
      [candidate],
    );
    if (product) return { product, matched_sku: candidate, candidates };
  }
  return { product: null, matched_sku: null, candidates };
}

async function getProductStock(reference) {
  return getProductBySku(reference);
}

// ---------------------------------------------------------------------- tasks

const ACTIVE_TASK_FILTERS = new Set(['mias', 'hoy', 'vencidas', 'semana', 'todas', 'sin-asignar']);
const TASK_FILTER_ALIASES = {
  mias: 'mias',
  mis: 'mias',
  propias: 'mias',
  propia: 'mias',
  hoy: 'hoy',
  'para hoy': 'hoy',
  vencidas: 'vencidas',
  vencida: 'vencidas',
  atrasadas: 'vencidas',
  atrasada: 'vencidas',
  semana: 'semana',
  'esta semana': 'semana',
  '7 dias': 'semana',
  proximas: 'semana',
  todas: 'todas',
  todos: 'todas',
  'sin asignar': 'sin-asignar',
  'sin-asignar': 'sin-asignar',
  sinasignar: 'sin-asignar',
  sinresponsable: 'sin-asignar',
};

function normalizeFilterWord(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

function filterFromArgs(args, aliases, fallback) {
  const normalized = normalizeFilterWord(args);
  if (!normalized) return fallback;
  if (aliases[normalized]) return aliases[normalized];
  const first = normalized.split(' ')[0];
  return aliases[first] || fallback;
}

function taskFilterFromArgs(args) {
  return filterFromArgs(args, TASK_FILTER_ALIASES, 'mias');
}

async function listTaskOccurrences({ userId = null, filter = 'mias', limit = 8 } = {}) {
  const selected = ACTIVE_TASK_FILTERS.has(filter) ? filter : 'mias';
  const where = ["o.status = 'pending'"];
  const params = [];
  if (selected === 'mias' || selected === 'hoy' || selected === 'vencidas' || selected === 'semana') {
    where.push('o.assigned_to = ?');
    params.push(Number(userId) || 0);
  }
  if (selected === 'hoy') where.push('o.due_date = CURDATE()');
  if (selected === 'vencidas') where.push('o.due_date < CURDATE()');
  if (selected === 'semana') {
    where.push('o.due_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY)');
  }
  if (selected === 'sin-asignar') {
    where.push('o.assigned_to IS NULL AND o.assigned_employee_id IS NULL');
  }
  const whereSql = where.join(' AND ');
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 8));
  const rows = await query(
    `SELECT o.id, o.task_id, o.due_date, o.status, o.assigned_to, o.assigned_employee_id,
            t.title, t.description, t.area, t.priority, t.recurrence_unit,
            u.name AS assigned_name,
            e.first_name AS assigned_employee_first, e.last_name AS assigned_employee_last
       FROM task_occurrences o
       JOIN tasks t ON t.id = o.task_id
       LEFT JOIN users u ON u.id = o.assigned_to
       LEFT JOIN employees e ON e.id = o.assigned_employee_id
      WHERE ${whereSql}
      ORDER BY o.due_date ASC, FIELD(t.priority, 'high', 'medium', 'low'), t.title, o.id
      LIMIT ?`,
    [...params, safeLimit],
  );
  const totalRow = await one(
    `SELECT COUNT(*) AS count
       FROM task_occurrences o
       JOIN tasks t ON t.id = o.task_id
      WHERE ${whereSql}`,
    params,
  );
  return {
    tasks: rows,
    total: Number(totalRow && totalRow.count) || 0,
    shown: rows.length,
    filter: selected,
    limit: safeLimit,
  };
}

async function findTaskOccurrence(id) {
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) return null;
  return one(
    `SELECT o.id, o.task_id, o.due_date, o.status, o.assigned_to, o.assigned_employee_id,
            o.completed_at, o.completed_by, o.completion_notes,
            t.title, t.description, t.area, t.priority, t.recurrence_unit,
            u.name AS assigned_name,
            e.first_name AS assigned_employee_first, e.last_name AS assigned_employee_last,
            cu.name AS completed_by_name
       FROM task_occurrences o
       JOIN tasks t ON t.id = o.task_id
       LEFT JOIN users u ON u.id = o.assigned_to
       LEFT JOIN employees e ON e.id = o.assigned_employee_id
       LEFT JOIN users cu ON cu.id = o.completed_by
      WHERE o.id = ?
      LIMIT 1`,
    [numeric],
  );
}

// ------------------------------------------------------------------ incidents

const INCIDENT_ACTIVE_STATUSES = ['open', 'in_progress', 'waiting'];
const ACTIVE_INCIDENT_FILTERS = new Set(['activos', 'mios', 'urgentes', 'sin-asignar', 'todos']);
const INCIDENT_FILTER_ALIASES = {
  activos: 'activos',
  activo: 'activos',
  abiertos: 'activos',
  abierto: 'activos',
  mios: 'mios',
  mis: 'mios',
  propios: 'mios',
  propias: 'mios',
  urgentes: 'urgentes',
  urgente: 'urgentes',
  criticos: 'urgentes',
  graves: 'urgentes',
  'sin asignar': 'sin-asignar',
  'sin-asignar': 'sin-asignar',
  sinasignar: 'sin-asignar',
  todos: 'todos',
  todas: 'todos',
};

function incidentFilterFromArgs(args) {
  return filterFromArgs(args, INCIDENT_FILTER_ALIASES, 'activos');
}

async function listIncidents({ userId = null, filter = 'activos', limit = 8 } = {}) {
  const selected = ACTIVE_INCIDENT_FILTERS.has(filter) ? filter : 'activos';
  const where = [];
  const params = [];
  if (selected === 'activos' || selected === 'mios' || selected === 'urgentes' || selected === 'sin-asignar') {
    where.push(`i.status IN (${INCIDENT_ACTIVE_STATUSES.map(() => '?').join(',')})`);
    params.push(...INCIDENT_ACTIVE_STATUSES);
  }
  if (selected === 'mios') {
    where.push('i.assigned_to = ?');
    params.push(Number(userId) || 0);
  }
  if (selected === 'urgentes') {
    where.push("i.severity IN ('high', 'critical')");
  }
  if (selected === 'sin-asignar') {
    where.push('i.assigned_to IS NULL');
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const order = selected === 'todos'
    ? `ORDER BY FIELD(i.status, 'open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'),
                FIELD(i.severity, 'critical', 'high', 'medium', 'low'),
                i.last_activity_at DESC, i.id DESC`
    : `ORDER BY FIELD(i.severity, 'critical', 'high', 'medium', 'low'),
                i.last_activity_at DESC, i.id DESC`;
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 8));
  const rows = await query(
    `SELECT i.id, i.incident_no, i.title, i.area, i.severity, i.status,
            i.reported_at, i.due_at, i.last_activity_at, i.assigned_to, i.reported_by,
            rb.name AS reported_by_name, ab.name AS assigned_to_name
       FROM incidents i
       LEFT JOIN users rb ON rb.id = i.reported_by
       LEFT JOIN users ab ON ab.id = i.assigned_to
       ${whereSql}
       ${order}
      LIMIT ?`,
    [...params, safeLimit],
  );
  const totalRow = await one(
    `SELECT COUNT(*) AS count FROM incidents i ${whereSql}`,
    params,
  );
  return {
    incidents: rows,
    total: Number(totalRow && totalRow.count) || 0,
    shown: rows.length,
    filter: selected,
    limit: safeLimit,
  };
}

async function findIncident(reference) {
  const raw = String(reference || '').trim().replace(/^#/, '');
  if (!raw) return null;
  const numeric = /^\d+$/.test(raw) ? Number(raw) : 0;
  return one(
    `SELECT i.*,
            rb.name AS reported_by_name,
            ab.name AS assigned_to_name,
            m.name AS machine_name,
            pl.code AS production_line_code, pl.name AS production_line_name,
            pos.code AS pos_location_code, pos.name AS pos_location_name
       FROM incidents i
       LEFT JOIN users rb ON rb.id = i.reported_by
       LEFT JOIN users ab ON ab.id = i.assigned_to
       LEFT JOIN machines m ON m.id = i.machine_id
       LEFT JOIN production_lines pl ON pl.id = i.production_line_id
       LEFT JOIN pos_locations pos ON pos.id = i.pos_location_id
      WHERE UPPER(i.incident_no) = UPPER(?)
         OR i.id = ?
      LIMIT 1`,
    [raw, numeric],
  );
}

module.exports = {
  ACTIVE_STATUSES,
  ALL_STATUSES,
  validStatuses,
  listProductionOrders,
  findProductionOrder,
  getOrderLines,
  getOrderRequirements,
  listShortageOrders,
  skuCandidates,
  getProductBySku,
  getProductStock,
  normalizeFilterWord,
  taskFilterFromArgs,
  listTaskOccurrences,
  findTaskOccurrence,
  incidentFilterFromArgs,
  listIncidents,
  findIncident,
};
