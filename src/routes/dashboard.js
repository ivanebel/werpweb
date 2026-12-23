'use strict';

const express = require('express');
const { query, one } = require('../db');
const helpers = require('../lib/helpers');
const { percentChange, statusInfo } = require('../lib/helpers');

const router = express.Router();

function iso(d) {
  return d.toISOString().slice(0, 10);
}

function monthStart(offset = 0) {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
}

router.get(['/', '/dashboard'], async (req, res, next) => {
  try {
    const wantsJson = req.query.format === 'json'
      || String(req.get('accept') || '').includes('application/json');
    const h = helpers.forLocale(req.locale);
    const showFinancials = ['admin', 'manager'].includes(req.session.user.role);
    const thisMonth = iso(monthStart(0));
    const nextMonth = iso(monthStart(1));
    const prevMonth = iso(monthStart(-1));
    const revenueRangeOffsets = {
      '6m': [-5, -4, -3, -2, -1, 0],
      '3m': [-2, -1, 0],
      prev: [-1],
      current: [0],
    };
    const revenueRange = Object.prototype.hasOwnProperty.call(revenueRangeOffsets, req.query.chart)
      ? req.query.chart
      : '6m';
    const chartOffsets = revenueRangeOffsets[revenueRange];
    const mixRange = Object.prototype.hasOwnProperty.call(revenueRangeOffsets, req.query.mix)
      ? req.query.mix
      : '3m';
    const mixOffsets = revenueRangeOffsets[mixRange];
    const chartStart = iso(monthStart(-5));
    const ninetyDaysAgo = iso(new Date(Date.now() - 90 * 86400000));
    const stockType = req.query.stock === 'for_sale' ? 'for_sale' : 'raw_material';

    const [
      revenueMonth,
      revenuePrev,
      posMonth,
      posPrev,
      purchasesMonth,
      purchasesPrev,
      openOrders,
      activeProduction,
      pendingDeliveries,
      lowStockCount,
      stockValue,
      customerCount,
      monthlySales,
      monthlyPosSales,
      monthlyPurchases,
      topProducts,
      productionByStatus,
      recentOrders,
      lowStock,
      activity,
    ] = await Promise.all([
      one(
        `SELECT COALESCE(SUM(total),0) v, COUNT(*) c FROM sales_invoices
          WHERE status IN ('sent','paid','overdue') AND invoice_date >= ? AND invoice_date < ?`,
        [thisMonth, nextMonth],
      ),
      one(
        `SELECT COALESCE(SUM(total),0) v FROM sales_invoices
          WHERE status IN ('sent','paid','overdue') AND invoice_date >= ? AND invoice_date < ?`,
        [prevMonth, thisMonth],
      ),
      one(
        `SELECT COALESCE(SUM(total),0) v, COUNT(*) c FROM pos_sales
          WHERE sale_date >= ? AND sale_date < ?`,
        [thisMonth, nextMonth],
      ),
      one(
        `SELECT COALESCE(SUM(total),0) v FROM pos_sales
          WHERE sale_date >= ? AND sale_date < ?`,
        [prevMonth, thisMonth],
      ),
      one(
        `SELECT COALESCE(SUM(total),0) v FROM purchase_invoices
          WHERE status IN ('received','paid','overdue') AND invoice_date >= ? AND invoice_date < ?`,
        [thisMonth, nextMonth],
      ),
      one(
        `SELECT COALESCE(SUM(total),0) v FROM purchase_invoices
          WHERE status IN ('received','paid','overdue') AND invoice_date >= ? AND invoice_date < ?`,
        [prevMonth, thisMonth],
      ),
      one(
        `SELECT COUNT(*) c, COALESCE(SUM(total),0) v FROM sales_orders
          WHERE status IN ('draft','confirmed','partially_delivered')`,
      ),
      one(
        `SELECT COUNT(*) c FROM production_orders WHERE status IN ('released','in_progress')`,
      ),
      one(`SELECT COUNT(*) c FROM deliveries WHERE status = 'pending'`),
      one(
        `SELECT COUNT(*) c FROM products
          WHERE track_stock = 1 AND status = 'active' AND stock_qty <= reorder_level`,
      ),
      one(
        `SELECT COALESCE(SUM(stock_qty * cost_price),0) v FROM products WHERE track_stock = 1`,
      ),
      one(`SELECT COUNT(*) c FROM customers WHERE status = 'active'`),
      query(
        `SELECT DATE_FORMAT(invoice_date, '%Y-%m') ym, COALESCE(SUM(total),0) v
           FROM sales_invoices
          WHERE status IN ('sent','paid','overdue') AND invoice_date >= ?
          GROUP BY ym ORDER BY ym`,
        [chartStart],
      ),
      query(
        `SELECT DATE_FORMAT(sale_date, '%Y-%m') ym, COALESCE(SUM(total),0) v
           FROM pos_sales
          WHERE sale_date >= ?
          GROUP BY ym ORDER BY ym`,
        [chartStart],
      ),
      query(
        `SELECT DATE_FORMAT(invoice_date, '%Y-%m') ym, COALESCE(SUM(total),0) v
           FROM purchase_invoices
          WHERE status IN ('received','paid','overdue') AND invoice_date >= ?
          GROUP BY ym ORDER BY ym`,
        [chartStart],
      ),
      query(
        `SELECT p.id, p.sku, p.name, SUM(ii.quantity) AS qty, SUM(ii.line_total) AS revenue
           FROM sales_invoice_items ii
           JOIN sales_invoices si ON si.id = ii.invoice_id
           JOIN products p ON p.id = ii.product_id
          WHERE si.status IN ('sent','paid','overdue') AND si.invoice_date >= ?
          GROUP BY p.id, p.sku, p.name ORDER BY revenue DESC LIMIT 5`,
        [ninetyDaysAgo],
      ),
      query(
        `SELECT status, COUNT(*) AS count FROM production_orders
          GROUP BY status ORDER BY FIELD(status, 'planned','released','in_progress','completed','cancelled')`,
      ),
      query(
        `SELECT so.id, so.order_no, so.order_date, so.status, so.total, c.company_name
           FROM sales_orders so JOIN customers c ON c.id = so.customer_id
          ORDER BY so.order_date DESC, so.id DESC LIMIT 6`,
      ),
      query(
        `SELECT id, sku, name, stock_qty, reorder_level, unit
           FROM products
          WHERE track_stock = 1 AND status = 'active' AND type = ?
            AND stock_qty <= reorder_level
          ORDER BY (stock_qty - reorder_level) ASC, name ASC LIMIT 6`,
        [stockType],
      ),
      query(
        `SELECT sm.id, sm.movement_type, sm.quantity, sm.notes, sm.created_at, p.sku, p.name
           FROM stock_movements sm JOIN products p ON p.id = sm.product_id
          ORDER BY sm.created_at DESC, sm.id DESC LIMIT 8`,
      ),
    ]);

    const monthKeys = chartOffsets.map((offset) => monthStart(offset).toISOString().slice(0, 7));
    const mixMonthKeys = mixOffsets.map((offset) => monthStart(offset).toISOString().slice(0, 7));
    const invoiceSalesMap = {};
    const posSalesMap = {};
    const salesMap = {};
    for (const row of monthlySales) {
      const value = Number(row.v);
      invoiceSalesMap[row.ym] = (invoiceSalesMap[row.ym] || 0) + value;
      salesMap[row.ym] = (salesMap[row.ym] || 0) + value;
    }
    for (const row of monthlyPosSales) {
      const value = Number(row.v);
      posSalesMap[row.ym] = (posSalesMap[row.ym] || 0) + value;
      salesMap[row.ym] = (salesMap[row.ym] || 0) + value;
    }
    const purchasesMap = Object.fromEntries(monthlyPurchases.map((r) => [r.ym, Number(r.v)]));
    const monthLabels = monthKeys.map((k) =>
      new Intl.DateTimeFormat(req.locale, { month: 'short', timeZone: 'UTC' }).format(new Date(`${k}-01T00:00:00Z`)),
    );

    const totalRevenue = monthKeys.reduce((sum, key) => sum + (salesMap[key] || 0), 0);
    const totalPurchases = monthKeys.reduce((sum, key) => sum + (purchasesMap[key] || 0), 0);
    const mixInvoiceSales = mixMonthKeys.reduce((sum, key) => sum + (invoiceSalesMap[key] || 0), 0);
    const mixPosSales = mixMonthKeys.reduce((sum, key) => sum + (posSalesMap[key] || 0), 0);
    const currentRevenue = Number(revenueMonth.v) + Number(posMonth.v);
    const previousRevenue = Number(revenuePrev.v) + Number(posPrev.v);

    const stats = {
      revenue: currentRevenue,
      revenueDelta: percentChange(currentRevenue, previousRevenue),
      revenueCount: Number(revenueMonth.c) + Number(posMonth.c),
      purchases: Number(purchasesMonth.v),
      purchasesDelta: percentChange(Number(purchasesMonth.v), Number(purchasesPrev.v)),
      openOrders: Number(openOrders.c),
      openOrderValue: Number(openOrders.v),
      activeProduction: Number(activeProduction.c),
      pendingDeliveries: Number(pendingDeliveries.c),
      lowStock: Number(lowStockCount.c),
      stockValue: Number(stockValue.v),
      customers: Number(customerCount.c),
      grossProfit: totalRevenue - totalPurchases,
    };

    const charts = {
      months: monthLabels,
      revenue: monthKeys.map((k) => salesMap[k] || 0),
      purchases: monthKeys.map((k) => purchasesMap[k] || 0),
      revenueMix: {
        labels: [req.t('Manufacturing sales (invoices)'), req.t('POS sales')],
        values: [mixInvoiceSales, mixPosSales],
      },
      production: {
        labels: productionByStatus.map((r) => statusInfo(r.status, req.locale).label),
        values: productionByStatus.map((r) => Number(r.count)),
      },
      topProducts: topProducts.map((r) => ({
        name: r.name,
        sku: r.sku,
        qty: Number(r.qty),
        revenue: Number(r.revenue),
      })),
    };

    if (!showFinancials) {
      // Do not send monetary figures to the dashboard of a staff user, even in
      // the JSON used by the charts.
      stats.revenue = 0;
      stats.revenueDelta = 0;
      stats.revenueCount = 0;
      stats.purchases = 0;
      stats.purchasesDelta = 0;
      stats.openOrderValue = 0;
      stats.stockValue = 0;
      stats.grossProfit = 0;
      charts.revenue = [];
      charts.purchases = [];
      charts.revenueMix = { labels: [], values: [] };
      charts.topProducts = [];
    }

    const revenueRangeOptions = [
      { value: '6m', label: req.t('Last 6 months') },
      { value: '3m', label: req.t('Last 3 months') },
      { value: 'prev', label: req.t('Previous month') },
      { value: 'current', label: req.t('Current month') },
    ];
    const selectedRevenueRange = revenueRangeOptions.find((option) => option.value === revenueRange)
      || revenueRangeOptions[0];
    const selectedMixRange = revenueRangeOptions.find((option) => option.value === mixRange)
      || revenueRangeOptions.find((option) => option.value === '3m');

    if (wantsJson) {
      const stockEmptyMessage = stockType === 'for_sale'
        ? req.t('No for-sale stock alerts.')
        : req.t('No raw material stock alerts.');
      res.set('Cache-Control', 'no-store');
      return res.json({
        params: { chart: revenueRange, mix: mixRange, stock: stockType },
        revenue: showFinancials ? {
          range: revenueRange,
          rangeLabel: selectedRevenueRange.label,
          months: monthLabels,
          revenue: monthKeys.map((k) => salesMap[k] || 0),
          purchases: monthKeys.map((k) => purchasesMap[k] || 0),
          totals: {
            revenue: totalRevenue,
            purchases: totalPurchases,
            grossContribution: totalRevenue - totalPurchases,
          },
        } : null,
        mix: showFinancials ? {
          range: mixRange,
          rangeLabel: selectedMixRange.label,
          labels: charts.revenueMix.labels,
          values: charts.revenueMix.values,
        } : null,
        stock: {
          type: stockType,
          emptyMessage: stockEmptyMessage,
          items: lowStock.map((p) => ({
            id: p.id,
            name: p.name,
            sku: p.sku,
            reorderLabel: req.t('reorder at {qty}', { qty: h.formatQty(p.reorder_level) }),
            stockLabel: `${h.formatQty(p.stock_qty)} ${p.unit}`,
          })),
        },
      });
    }

    res.render('dashboard', {
      title: req.t('Dashboard'),
      active: 'dashboard',
      breadcrumbs: [{ label: req.t('Dashboard') }],
      stats,
      charts,
      showFinancials,
      revenueRange,
      revenueRangeOptions,
      revenueRangeLabel: selectedRevenueRange.label,
      mixRange,
      mixRangeLabel: selectedMixRange.label,
      recentOrders: showFinancials ? recentOrders : [],
      lowStock,
      stockType,
      activity,
      greetingName: (req.session.user.name || 'there').split(' ')[0],
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
