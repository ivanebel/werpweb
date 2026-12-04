'use strict';

const round4 = (value) => Math.round((Number(value) + Number.EPSILON) * 10000) / 10000;

function isCreditNoteTicket(ticketType) {
  const text = String(ticketType || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  return text.includes('CREDITO') || text.includes('CREDIT NOTE') || text.includes('DEVOLUCION') || text.includes('RETURN');
}

async function applyPosSaleStock(conn, { saleId, ticketType, ticketNumber, userId = null }) {
  if (isCreditNoteTicket(ticketType)) {
    return { posted: 0, zero: 0, skipped: true, reason: 'credit-note' };
  }
  const [existing] = await conn.query(
    `SELECT COALESCE(SUM(quantity), 0) AS net
       FROM stock_movements
      WHERE reference_type = 'pos_sale' AND reference_id = ?`,
    [saleId],
  );
  if (Number(existing[0] && existing[0].net) < -0.00005) {
    return { posted: 0, zero: 0, skipped: true, reason: 'already-posted' };
  }

  const [items] = await conn.query(
    'SELECT product_id, quantity FROM pos_sale_items WHERE sale_id = ? ORDER BY id',
    [saleId],
  );
  let postedCount = 0;
  let zeroCount = 0;
  for (const item of items) {
    const requested = round4(Number(item.quantity) || 0);
    if (!item.product_id || requested <= 0) continue;
    const [products] = await conn.query('SELECT * FROM products WHERE id = ? FOR UPDATE', [item.product_id]);
    const product = products[0];
    if (!product || Number(product.track_stock) !== 1) continue;

    const available = round4(Math.max(0, Number(product.stock_qty) || 0));
    const posted = round4(Math.min(requested, available));
    if (posted > 0) {
      await conn.query('UPDATE products SET stock_qty = stock_qty - ? WHERE id = ?', [posted, product.id]);
    }

    const unit = String(product.unit || '').trim();
    let notes;
    if (posted <= 0) {
      notes = `POS sale ${ticketNumber || `#${saleId}`} - no stock available`;
      zeroCount += 1;
    } else if (posted < requested) {
      const short = round4(requested - posted);
      notes = `POS sale ${ticketNumber || `#${saleId}`} - short by ${short}${unit ? ` ${unit}` : ''}`;
    } else {
      notes = `POS sale ${ticketNumber || `#${saleId}`}`;
    }

    await conn.query(
      `INSERT INTO stock_movements
         (product_id, movement_type, quantity, unit_cost, reference_type, reference_id, notes, created_by)
       VALUES (?, 'sale_out', ?, ?, 'pos_sale', ?, ?, ?)`,
      [product.id, posted > 0 ? -posted : 0, Number(product.cost_price) || 0, saleId, notes, userId],
    );
    postedCount += 1;
  }
  return { posted: postedCount, zero: zeroCount, skipped: false };
}

async function reversePosSaleStock(conn, { saleId, ticketNumber, userId = null, reason = 'reversed' }) {
  const [movements] = await conn.query(
    `SELECT product_id, SUM(quantity) AS net_qty
       FROM stock_movements
      WHERE reference_type = 'pos_sale' AND reference_id = ?
      GROUP BY product_id`,
    [saleId],
  );
  let reversed = 0;
  for (const movement of movements) {
    const restore = round4(-Number(movement.net_qty || 0));
    if (Math.abs(restore) < 0.00005) continue;
    const [products] = await conn.query('SELECT * FROM products WHERE id = ? FOR UPDATE', [movement.product_id]);
    const product = products[0];
    if (!product) continue;
    await conn.query('UPDATE products SET stock_qty = stock_qty + ? WHERE id = ?', [restore, product.id]);
    await conn.query(
      `INSERT INTO stock_movements
         (product_id, movement_type, quantity, unit_cost, reference_type, reference_id, notes, created_by)
       VALUES (?, 'adjustment', ?, ?, 'pos_sale', ?, ?, ?)`,
      [
        product.id,
        restore,
        Number(product.cost_price) || 0,
        saleId,
        `POS sale reversal: ${ticketNumber || `#${saleId}`} (${reason})`,
        userId,
      ],
    );
    reversed += 1;
  }
  return { reversed };
}

module.exports = {
  isCreditNoteTicket,
  applyPosSaleStock,
  reversePosSaleStock,
};
