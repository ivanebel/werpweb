'use strict';

const express = require('express');
const { query, one, scalar } = require('../db');
const { pagination, todayISO } = require('../lib/helpers');
const { loadVoucherDetail, loadVoucherReturns } = require('../lib/palletVouchers');

const router = express.Router();
const basePath = '/pallet-vouchers';

function validDate(value) {
  const raw = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === raw ? raw : null;
}

function parsePalletQty(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (!/^\d+$/.test(raw)) return null;
  const qty = Number.parseInt(raw, 10);
  return Number.isInteger(qty) && qty > 0 && qty <= 99999 ? qty : null;
}

function voucherValuesFromBody(body = {}) {
  return {
    voucher_date: String(body.voucher_date || '').trim().slice(0, 10),
    pallet_qty: String(body.pallet_qty === undefined || body.pallet_qty === null ? '' : body.pallet_qty).trim(),
    notes: String(body.notes || '').trim().slice(0, 500),
  };
}

function deliverySummaryForVoucher(voucher) {
  return {
    id: voucher.delivery_id,
    delivery_no: voucher.delivery_no,
    packing_slip_no: voucher.packing_slip_no,
    delivery_date: voucher.delivery_date,
    order_no: voucher.order_no,
    customer_order_no: voucher.customer_order_no,
    customer_name: voucher.customer_name,
    warehouse_name: voucher.warehouse_name,
    warehouse_code: voucher.warehouse_code,
    warehouse_address: voucher.warehouse_address,
    warehouse_city: voucher.warehouse_city,
  };
}

router.get('/', async (req, res, next) => {
  try {
    const search = String(req.query.q || '').trim();
    const requestedStatus = String(req.query.status || '');
    const status = ['pending', 'returned'].includes(requestedStatus) ? requestedStatus : '';
    const where = [];
    const params = [];

    if (search) {
      const like = `%${search}%`;
      where.push(`(v.voucher_no LIKE ? OR COALESCE(d.delivery_no, '') LIKE ?
        OR COALESCE(d.packing_slip_no, '') LIKE ? OR c.company_name LIKE ?
        OR COALESCE(cw.name, '') LIKE ? OR COALESCE(cw.code, '') LIKE ?
        OR COALESCE(v.notes, '') LIKE ?)`);
      params.push(like, like, like, like, like, like, like);
    }
    if (status === 'pending') where.push('v.pallet_qty > COALESCE(r.returned_qty, 0)');
    if (status === 'returned') where.push('v.pallet_qty <= COALESCE(r.returned_qty, 0)');

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const joins = `FROM pallet_vouchers v
      JOIN customers c ON c.id = v.customer_id
      LEFT JOIN customer_warehouses cw ON cw.id = v.warehouse_id
      LEFT JOIN deliveries d ON d.id = v.delivery_id
      LEFT JOIN (
        SELECT voucher_id, SUM(quantity) AS returned_qty
          FROM pallet_voucher_returns
         GROUP BY voucher_id
      ) r ON r.voucher_id = v.id`;
    const summary = await query(
      `SELECT v.customer_id, v.warehouse_id,
              c.company_name AS customer_name,
              cw.name AS warehouse_name, cw.code AS warehouse_code,
              COUNT(*) AS voucher_count,
              COALESCE(SUM(v.pallet_qty), 0) AS total_pallets,
              COALESCE(SUM(COALESCE(r.returned_qty, 0)), 0) AS returned_pallets,
              COALESCE(SUM(v.pallet_qty), 0) - COALESCE(SUM(COALESCE(r.returned_qty, 0)), 0) AS pending_pallets
         ${joins}
        GROUP BY v.customer_id, v.warehouse_id, c.company_name, cw.name, cw.code
       HAVING pending_pallets > 0
        ORDER BY pending_pallets DESC, c.company_name ASC, cw.name IS NULL, cw.name ASC`,
    );

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const perPage = 20;
    const total = Number(
      (await scalar(`SELECT COUNT(*) ${joins} ${whereSql}`, params)) || 0,
    );
    const pag = pagination(total, page, perPage);
    const rows = await query(
      `SELECT v.id, v.voucher_no, DATE_FORMAT(v.voucher_date, '%Y-%m-%d') AS voucher_date,
              v.pallet_qty, v.notes, v.delivery_id, v.customer_id, v.warehouse_id,
              c.company_name AS customer_name,
              cw.name AS warehouse_name, cw.code AS warehouse_code,
              d.delivery_no, d.packing_slip_no,
              COALESCE(r.returned_qty, 0) AS returned_qty,
              GREATEST(0, v.pallet_qty - COALESCE(r.returned_qty, 0)) AS remaining_qty
         ${joins}
         ${whereSql}
        ORDER BY v.voucher_date DESC, v.id DESC
        LIMIT ? OFFSET ?`,
      [...params, perPage, (pag.page - 1) * perPage],
    );

    const formattedRows = rows.map((row) => {
      const palletQty = Number(row.pallet_qty) || 0;
      const returnedQty = Number(row.returned_qty) || 0;
      return {
        ...row,
        pallet_qty: palletQty,
        returned_qty: returnedQty,
        remaining_qty: Math.max(0, palletQty - returnedQty),
        status: returnedQty <= 0 ? 'pending' : (returnedQty >= palletQty ? 'returned' : 'partial'),
      };
    });
    const pendingVouchers = Number(
      (await scalar(
        `SELECT COUNT(*) FROM pallet_vouchers v
           LEFT JOIN (
             SELECT voucher_id, SUM(quantity) AS returned_qty
               FROM pallet_voucher_returns
              GROUP BY voucher_id
           ) r ON r.voucher_id = v.id
          WHERE v.pallet_qty > COALESCE(r.returned_qty, 0)`,
      )) || 0,
    );
    const stats = {
      pendingPallets: summary.reduce((sum, row) => sum + Number(row.pending_pallets || 0), 0),
      pendingVouchers,
      locations: summary.length,
      totalVouchers: Number((await scalar('SELECT COUNT(*) FROM pallet_vouchers')) || 0),
    };

    return res.render('pallet-vouchers/index', {
      title: req.t('Pallet vouchers'),
      active: 'pallet-vouchers',
      breadcrumbs: [{ label: req.t('Sales') }, { label: req.t('Pallet vouchers') }],
      rows: formattedRows,
      summary,
      stats,
      pagination: pag,
      search,
      activeStatus: status,
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id(\\d+)', async (req, res, next) => {
  try {
    const voucher = await loadVoucherDetail(req.params.id);
    if (!voucher) {
      return next(Object.assign(new Error(req.t('Pallet voucher not found.')), { status: 404 }));
    }
    const returns = await loadVoucherReturns(voucher.id);
    return res.render('pallet-vouchers/show', {
      title: voucher.voucher_no,
      active: 'pallet-vouchers',
      breadcrumbs: [
        { label: req.t('Sales') },
        { label: req.t('Pallet vouchers'), href: basePath },
        { label: voucher.voucher_no },
      ],
      voucher,
      returns,
      today: todayISO(),
      errors: {},
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id(\\d+)/edit', async (req, res, next) => {
  try {
    const voucher = await loadVoucherDetail(req.params.id);
    if (!voucher) {
      return next(Object.assign(new Error(req.t('Pallet voucher not found.')), { status: 404 }));
    }
    return res.render('pallet-vouchers/form', {
      title: req.t('Edit pallet voucher'),
      active: 'pallet-vouchers',
      breadcrumbs: [
        { label: req.t('Sales') },
        { label: req.t('Pallet vouchers'), href: basePath },
        { label: voucher.voucher_no, href: `${basePath}/${voucher.id}` },
        { label: req.t('Edit') },
      ],
      mode: 'edit',
      action: `${basePath}/${voucher.id}`,
      cancelUrl: `${basePath}/${voucher.id}`,
      delivery: deliverySummaryForVoucher(voucher),
      row: {
        voucher_date: voucher.voucher_date,
        pallet_qty: voucher.pallet_qty,
        notes: voucher.notes || '',
      },
      errors: {},
      returnedQty: voucher.returned_qty,
      suggestedPallets: voucher.pallet_qty,
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id(\\d+)', async (req, res, next) => {
  try {
    const voucher = await loadVoucherDetail(req.params.id);
    if (!voucher) {
      return next(Object.assign(new Error(req.t('Pallet voucher not found.')), { status: 404 }));
    }
    const values = voucherValuesFromBody(req.body);
    const errors = {};
    const voucherDate = validDate(values.voucher_date);
    const palletQty = parsePalletQty(values.pallet_qty);
    if (!voucherDate) errors.voucher_date = req.t('Enter a valid voucher date.');
    if (!palletQty) errors.pallet_qty = req.t('Enter a pallet quantity greater than zero.');
    else if (palletQty < voucher.returned_qty) {
      errors.pallet_qty = req.t('Pallet quantity cannot be less than the returned quantity.');
    }

    if (Object.keys(errors).length) {
      return res.status(422).render('pallet-vouchers/form', {
        title: req.t('Edit pallet voucher'),
        active: 'pallet-vouchers',
        breadcrumbs: [
          { label: req.t('Sales') },
          { label: req.t('Pallet vouchers'), href: basePath },
          { label: voucher.voucher_no, href: `${basePath}/${voucher.id}` },
          { label: req.t('Edit') },
        ],
        mode: 'edit',
        action: `${basePath}/${voucher.id}`,
        cancelUrl: `${basePath}/${voucher.id}`,
        delivery: deliverySummaryForVoucher(voucher),
        row: values,
        errors,
        returnedQty: voucher.returned_qty,
        suggestedPallets: voucher.pallet_qty,
      });
    }

    await query(
      `UPDATE pallet_vouchers
          SET voucher_date = ?, pallet_qty = ?, notes = ?
        WHERE id = ?`,
      [voucherDate, palletQty, values.notes || null, voucher.id],
    );
    req.flash('success', req.t('Pallet voucher updated.'));
    return res.redirect(`${basePath}/${voucher.id}`);
  } catch (err) {
    return next(err);
  }
});

router.post('/:id(\\d+)/returns', async (req, res, next) => {
  try {
    const voucher = await loadVoucherDetail(req.params.id);
    if (!voucher) {
      return next(Object.assign(new Error(req.t('Pallet voucher not found.')), { status: 404 }));
    }
    if (voucher.remaining_qty <= 0) {
      req.flash('error', req.t('This pallet voucher has no pending pallets.'));
      return res.redirect(`${basePath}/${voucher.id}`);
    }
    const quantity = parsePalletQty(req.body.quantity);
    const returnDate = validDate(req.body.return_date) || todayISO();
    const notes = String(req.body.notes || '').trim().slice(0, 500) || null;
    if (!quantity || quantity > voucher.remaining_qty) {
      req.flash('error', req.t('Return quantity must be between 1 and the pending quantity.'));
      return res.redirect(`${basePath}/${voucher.id}`);
    }
    if (String(req.body.return_date || '').trim() && !validDate(req.body.return_date)) {
      req.flash('error', req.t('Enter a valid return date.'));
      return res.redirect(`${basePath}/${voucher.id}`);
    }
    await query(
      `INSERT INTO pallet_voucher_returns (voucher_id, return_date, quantity, notes, created_by)
       VALUES (?, ?, ?, ?, ?)`,
      [voucher.id, returnDate, quantity, notes, req.session.user.id],
    );
    req.flash('success', req.t('Pallet return registered.'));
    return res.redirect(`${basePath}/${voucher.id}`);
  } catch (err) {
    return next(err);
  }
});

router.post('/:id(\\d+)/returns/:returnId(\\d+)/delete', async (req, res, next) => {
  try {
    const voucher = await loadVoucherDetail(req.params.id);
    if (!voucher) {
      return next(Object.assign(new Error(req.t('Pallet voucher not found.')), { status: 404 }));
    }
    await query(
      'DELETE FROM pallet_voucher_returns WHERE id = ? AND voucher_id = ?',
      [req.params.returnId, voucher.id],
    );
    req.flash('success', req.t('Pallet return deleted.'));
    return res.redirect(`${basePath}/${voucher.id}`);
  } catch (err) {
    return next(err);
  }
});

router.post('/:id(\\d+)/delete', async (req, res, next) => {
  try {
    const voucher = await loadVoucherDetail(req.params.id);
    if (!voucher) {
      return next(Object.assign(new Error(req.t('Pallet voucher not found.')), { status: 404 }));
    }
    if (voucher.returned_qty > 0) {
      req.flash('error', req.t('Cannot delete a pallet voucher with registered returns.'));
      return res.redirect(`${basePath}/${voucher.id}`);
    }
    const deliveryId = voucher.delivery_id;
    await query('DELETE FROM pallet_vouchers WHERE id = ?', [voucher.id]);
    req.flash('success', req.t('Pallet voucher deleted.'));
    return res.redirect(deliveryId ? `/deliveries/${deliveryId}` : basePath);
  } catch (err) {
    return next(err);
  }
});

router.get('/:id(\\d+)/print', async (req, res, next) => {
  try {
    const voucher = await loadVoucherDetail(req.params.id);
    if (!voucher) {
      return next(Object.assign(new Error(req.t('Pallet voucher not found.')), { status: 404 }));
    }
    const returns = await loadVoucherReturns(voucher.id);
    const settings = await require('../lib/settings').getSettings();
    return res.render('pallet-vouchers/print', {
      layout: false,
      title: req.t('Pallet voucher {number}', { number: voucher.voucher_no }),
      voucher,
      returns,
      settings,
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
