'use strict';

const express = require('express');
const { query, one, scalar } = require('../db');
const { pagination, addDaysISO } = require('../lib/helpers');
const { requireRole } = require('../middleware/web');

const router = express.Router();
const manageOrders = requireRole('admin', 'manager');

const STATUSES = ['submitted', 'processing', 'printed', 'cancelled'];

function parseId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function parseDate(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return iso[0];
  const local = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (!local) return null;
  const valueIso = `${local[3]}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}`;
  const date = new Date(`${valueIso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === valueIso
    ? valueIso
    : null;
}

function todayLocalISO() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function resolveRange(source = {}) {
  const to = parseDate(source.to) || todayLocalISO();
  const from = parseDate(source.from) || to;
  return from > to ? { from: to, to: from } : { from, to };
}

function numeric(row, key) {
  const value = Number(row?.[key] || 0);
  return Number.isFinite(value) ? value : 0;
}

async function findOrder(id) {
  return one(
    `SELECT o.*, l.code AS pos_code, l.name AS pos_name,
            u.name AS printed_by_name
       FROM internal_orders o
       JOIN pos_locations l ON l.id = o.pos_id
       LEFT JOIN users u ON u.id = o.printed_by
      WHERE o.id = ? LIMIT 1`,
    [id],
  );
}

async function loadOrderItems(orderIds) {
  if (!orderIds.length) return new Map();
  const rows = await query(
    `SELECT *
       FROM internal_order_items
      WHERE order_id IN (${orderIds.map(() => '?').join(',')})
      ORDER BY order_id ASC, line_no ASC, id ASC`,
    orderIds,
  );
  const map = new Map();
  for (const row of rows) {
    const list = map.get(Number(row.order_id)) || [];
    list.push({
      ...row,
      quantity: numeric(row, 'quantity'),
      sent_quantity: row.sent_quantity === null ? null : numeric(row, 'sent_quantity'),
    });
    map.set(Number(row.order_id), list);
  }
  return map;
}

async function loadOrdersWithItems(filters, { limit = 200 } = {}) {
  const { whereSql, params } = filters;
  const rows = await query(
    `SELECT o.*, l.code AS pos_code, l.name AS pos_name
       FROM internal_orders o
       JOIN pos_locations l ON l.id = o.pos_id
      WHERE ${whereSql}
      ORDER BY o.requested_at ASC, o.id ASC
      LIMIT ?`,
    [...params, limit],
  );
  const items = await loadOrderItems(rows.map((row) => Number(row.id)));
  return rows.map((row) => {
    const orderItems = items.get(Number(row.id)) || [];
    return {
      ...row,
      line_count: numeric(row, 'line_count'),
      products: orderItems.filter((item) => item.kind !== 'supply'),
      supplies: orderItems.filter((item) => item.kind === 'supply'),
      items: orderItems,
    };
  });
}

router.get('/', async (req, res, next) => {
  try {
    const range = resolveRange(req.query);
    const posId = parseId(req.query.pos);
    const status = STATUSES.includes(req.query.status) ? req.query.status : '';
    const search = String(req.query.q || '').trim();
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);

    const where = ['o.requested_at >= ? AND o.requested_at < ?'];
    const params = [range.from, addDaysISO(range.to, 1)];
    if (posId) {
      where.push('o.pos_id = ?');
      params.push(posId);
    }
    if (status) {
      where.push('o.status = ?');
      params.push(status);
    }
    if (search) {
      where.push('(o.order_no LIKE ? OR o.requested_by LIKE ? OR l.name LIKE ? OR l.code LIKE ?)');
      const like = `%${search}%`;
      params.push(like, like, like, like);
    }
    const whereSql = where.join(' AND ');

    const total = Number(
      (await scalar(
        `SELECT COUNT(*)
           FROM internal_orders o
           JOIN pos_locations l ON l.id = o.pos_id
          WHERE ${whereSql}`,
        params,
      )) || 0,
    );
    const pag = pagination(total, page, 20);

    const [rows, locations, statsRows] = await Promise.all([
      query(
        `SELECT o.*, l.code AS pos_code, l.name AS pos_name
           FROM internal_orders o
           JOIN pos_locations l ON l.id = o.pos_id
          WHERE ${whereSql}
          ORDER BY o.requested_at DESC, o.id DESC
          LIMIT ? OFFSET ?`,
        [...params, pag.perPage, (pag.page - 1) * pag.perPage],
      ),
      query(
        `SELECT id, code, name
           FROM pos_locations
          WHERE status = 'active'
          ORDER BY name ASC, code ASC`,
      ),
      query(
        `SELECT COUNT(*) AS orders_count,
                COALESCE(SUM(CASE WHEN o.status = 'submitted' THEN 1 ELSE 0 END), 0) AS submitted_count,
                COALESCE(SUM(CASE WHEN o.status = 'printed' THEN 1 ELSE 0 END), 0) AS printed_count,
                COALESCE(SUM(o.line_count), 0) AS line_count
           FROM internal_orders o
           JOIN pos_locations l ON l.id = o.pos_id
          WHERE ${whereSql}`,
        params,
      ),
    ]);

    const stats = statsRows[0] || {};
    res.render('internal-orders/index', {
      title: req.t('Internal orders'),
      active: 'pos-internal-orders',
      breadcrumbs: [{ label: req.t('Point of Sale') }, { label: req.t('Internal orders') }],
      rows,
      pagination: pag,
      range,
      posId,
      status,
      statuses: STATUSES,
      search,
      locations,
      stats: {
        orders: numeric(stats, 'orders_count'),
        submitted: numeric(stats, 'submitted_count'),
        printed: numeric(stats, 'printed_count'),
        lines: numeric(stats, 'line_count'),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/print', async (req, res, next) => {
  try {
    const ids = String(req.query.ids || '')
      .split(',')
      .map((value) => parseId(value))
      .filter((value) => value !== null)
      .slice(0, 200);

    let filters;
    if (ids.length) {
      filters = {
        whereSql: `o.id IN (${ids.map(() => '?').join(',')})`,
        params: ids,
      };
    } else {
      const range = resolveRange(req.query);
      const posId = parseId(req.query.pos);
      const status = STATUSES.includes(req.query.status) ? req.query.status : '';
      const where = ['o.requested_at >= ? AND o.requested_at < ?'];
      const params = [range.from, addDaysISO(range.to, 1)];
      if (posId) {
        where.push('o.pos_id = ?');
        params.push(posId);
      }
      if (status) {
        where.push('o.status = ?');
        params.push(status);
      }
      filters = { whereSql: where.join(' AND '), params };
    }

    const orders = await loadOrdersWithItems(filters, { limit: 200 });
    res.render('internal-orders/print', {
      title: req.t('Internal orders'),
      orders,
      generatedAt: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id(\\d+)/print', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) {
    return next(Object.assign(new Error(req.t('Internal order not found')), { status: 404 }));
  }
  return res.redirect(`/pos/internal-orders/print?ids=${id}`);
});

router.get('/:id(\\d+)', async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const order = id ? await findOrder(id) : null;
    if (!order) {
      return next(Object.assign(new Error(req.t('Internal order not found')), { status: 404 }));
    }
    const items = await loadOrderItems([Number(order.id)]);
    const orderItems = items.get(Number(order.id)) || [];
    res.render('internal-orders/show', {
      title: order.order_no || req.t('Internal order'),
      active: 'pos-internal-orders',
      breadcrumbs: [
        { label: req.t('Point of Sale') },
        { label: req.t('Internal orders'), href: '/pos/internal-orders' },
        { label: order.order_no || `#${order.id}` },
      ],
      order: {
        ...order,
        line_count: numeric(order, 'line_count'),
      },
      products: orderItems.filter((item) => item.kind !== 'supply'),
      supplies: orderItems.filter((item) => item.kind === 'supply'),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/status', manageOrders, async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const order = id ? await findOrder(id) : null;
    if (!order) {
      return next(Object.assign(new Error(req.t('Internal order not found')), { status: 404 }));
    }
    const status = STATUSES.includes(req.body.status) ? req.body.status : 'submitted';
    if (status === 'printed') {
      await query(
        `UPDATE internal_orders
            SET status = 'printed', printed_at = NOW(), printed_by = ?
          WHERE id = ?`,
        [req.session.user.id, order.id],
      );
    } else {
      await query(
        `UPDATE internal_orders
            SET status = ?, printed_at = NULL, printed_by = NULL
          WHERE id = ?`,
        [status, order.id],
      );
    }
    req.flash('success', req.t('Internal order status updated.'));
    res.redirect(`/pos/internal-orders/${order.id}`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
