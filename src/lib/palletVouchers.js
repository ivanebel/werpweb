'use strict';

const { query, one } = require('../db');
const { packingDefaults } = require('./packing');

function suggestedPalletCount(items = []) {
  let total = 0;
  for (const item of items) {
    const defaults = packingDefaults(item.quantity, item);
    const pallets = Number(item.slip_pallets ?? defaults.pallets) || 0;
    if (pallets > 0) total += Math.max(1, Math.ceil(pallets - 1e-6));
  }
  return total;
}

async function loadVoucherByDelivery(deliveryId) {
  return one(
    `SELECT id, voucher_no
       FROM pallet_vouchers
      WHERE delivery_id = ?
      LIMIT 1`,
    [deliveryId],
  );
}

async function loadVoucherDetail(id) {
  const row = await one(
    `SELECT v.*,
            DATE_FORMAT(v.voucher_date, '%Y-%m-%d') AS voucher_date,
            c.customer_no, c.company_name AS customer_name,
            c.tax_id AS customer_tax_id, c.tax_id_type AS customer_tax_id_type,
            c.contact_name AS customer_contact, c.email AS customer_email,
            c.phone AS customer_phone,
            c.address_line1 AS customer_address, c.address_line2 AS customer_address2,
            c.city AS customer_city, c.state AS customer_state,
            c.postal_code AS customer_postal, c.country AS customer_country,
            cw.name AS warehouse_name, cw.code AS warehouse_code,
            cw.contact_name AS warehouse_contact, cw.email AS warehouse_email,
            cw.phone AS warehouse_phone,
            cw.address_line1 AS warehouse_address, cw.address_line2 AS warehouse_address2,
            cw.city AS warehouse_city, cw.state AS warehouse_state,
            cw.postal_code AS warehouse_postal, cw.country AS warehouse_country,
            d.delivery_no, d.packing_slip_no,
            DATE_FORMAT(d.delivery_date, '%Y-%m-%d') AS delivery_date,
            so.order_no, so.customer_order_no,
            COALESCE((
              SELECT SUM(r.quantity)
                FROM pallet_voucher_returns r
               WHERE r.voucher_id = v.id
            ), 0) AS returned_qty
       FROM pallet_vouchers v
       JOIN customers c ON c.id = v.customer_id
       LEFT JOIN customer_warehouses cw ON cw.id = v.warehouse_id
       LEFT JOIN deliveries d ON d.id = v.delivery_id
       LEFT JOIN sales_orders so ON so.id = d.sales_order_id
      WHERE v.id = ?
      LIMIT 1`,
    [id],
  );
  if (!row) return null;
  const palletQty = Number(row.pallet_qty) || 0;
  const returnedQty = Number(row.returned_qty) || 0;
  return {
    ...row,
    pallet_qty: palletQty,
    returned_qty: returnedQty,
    remaining_qty: Math.max(0, palletQty - returnedQty),
    status: returnedQty <= 0 ? 'pending' : (returnedQty >= palletQty ? 'returned' : 'partial'),
  };
}

async function loadVoucherReturns(voucherId) {
  return query(
    `SELECT r.id, DATE_FORMAT(r.return_date, '%Y-%m-%d') AS return_date,
            r.quantity, r.notes, r.created_at, u.name AS created_by_name
       FROM pallet_voucher_returns r
       LEFT JOIN users u ON u.id = r.created_by
      WHERE r.voucher_id = ?
      ORDER BY r.return_date ASC, r.id ASC`,
    [voucherId],
  );
}

module.exports = {
  suggestedPalletCount,
  loadVoucherByDelivery,
  loadVoucherDetail,
  loadVoucherReturns,
};
