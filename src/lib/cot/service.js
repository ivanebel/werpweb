'use strict';

const { query, one, getPool } = require('../../db');
const { getSettings } = require('../settings');
const catalogs = require('./catalogs');
const builder = require('./builder');

function defaultTranslate(key, params = {}) {
  return String(key).replace(/\{(\w+)\}/g, (match, name) => (
    params[name] === undefined || params[name] === null ? match : String(params[name])
  ));
}

async function loadCotSettings() {
  const row = await one('SELECT * FROM cot_settings WHERE id = 1 LIMIT 1');
  if (row) return row;
  return {
    id: 1,
    legal_name: null,
    street: null,
    street_number: null,
    address_complement: null,
    floor: null,
    apartment: null,
    neighborhood: null,
    postal_code: null,
    city: null,
    province_code: null,
    plant_number: '001',
    door_number: '001',
    next_sequence: 1,
    route_type: 'R',
    origin_holder: 0,
    delivery_at_origin: 0,
    destination_holder: 1,
  };
}

async function loadCotDelivery(deliveryId) {
  const id = Number(deliveryId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return one(
    `SELECT d.*,
            c.company_name AS customer_name,
            c.tax_id AS customer_tax_id,
            c.tax_id_type AS customer_tax_id_type,
            c.address_line1 AS customer_address,
            c.city AS customer_city,
            c.state AS customer_state,
            c.postal_code AS customer_postal,
            c.cot_name AS customer_cot_name,
            c.cot_destination_gtin AS customer_cot_destination_gtin,
            c.cot_street AS customer_cot_street,
            c.cot_street_number AS customer_cot_street_number,
            c.cot_address_complement AS customer_cot_address_complement,
            c.cot_floor AS customer_cot_floor,
            c.cot_apartment AS customer_cot_apartment,
            c.cot_neighborhood AS customer_cot_neighborhood,
            c.cot_postal_code AS customer_cot_postal_code,
            c.cot_city AS customer_cot_city,
            c.cot_province_code AS customer_cot_province_code,
            so.order_no,
            so.subtotal AS order_subtotal,
            so.discount_total AS order_discount_total,
            cw.id AS warehouse_id,
            cw.name AS warehouse_name,
            cw.code AS warehouse_code,
            cw.address_line1 AS warehouse_address,
            cw.address_line2 AS warehouse_address2,
            cw.city AS warehouse_city,
            cw.state AS warehouse_state,
            cw.postal_code AS warehouse_postal,
            cw.cot_destination_gtin AS warehouse_cot_destination_gtin,
            cw.cot_street AS warehouse_cot_street,
            cw.cot_street_number AS warehouse_cot_street_number,
            cw.cot_address_complement AS warehouse_cot_address_complement,
            cw.cot_floor AS warehouse_cot_floor,
            cw.cot_apartment AS warehouse_cot_apartment,
            cw.cot_neighborhood AS warehouse_cot_neighborhood,
            cw.cot_postal_code AS warehouse_cot_postal_code,
            cw.cot_city AS warehouse_cot_city,
            cw.cot_province_code AS warehouse_cot_province_code,
            ca.tax_id AS carrier_tax_id,
            ca.company_name AS carrier_company_name
       FROM deliveries d
       LEFT JOIN customers c ON c.id = d.customer_id
       LEFT JOIN sales_orders so ON so.id = d.sales_order_id
       LEFT JOIN customer_warehouses cw ON cw.id = so.customer_warehouse_id
       LEFT JOIN carriers ca ON ca.id = d.carrier_id
      WHERE d.id = ?
      LIMIT 1`,
    [id],
  );
}

async function loadCotDeliveryItems(deliveryId) {
  return query(
    `SELECT di.*,
            p.id AS product_id,
            p.sku,
            p.name AS product_name,
            p.unit AS product_unit,
            p.sold_by_weight,
            p.weight_kg,
            p.ean13,
            p.dun14,
            p.cot_nomenclature_code,
            p.sale_gross_price,
            b.name AS brand_name,
            soi.unit_price AS order_unit_price,
            soi.tax_rate AS order_tax_rate,
            soi.weight_per_unit AS order_weight_per_unit,
            soi.quantity AS order_quantity
       FROM delivery_items di
       JOIN products p ON p.id = di.product_id
       LEFT JOIN brands b ON b.id = p.brand_id
       LEFT JOIN sales_order_items soi ON soi.id = di.sales_order_item_id
      WHERE di.delivery_id = ?
      ORDER BY di.id`,
    [Number(deliveryId)],
  );
}

async function buildPreview({
  deliveryId,
  sequence = null,
  fileDate = catalogs.localDateISO(),
  today = catalogs.localDateISO(),
  t = defaultTranslate,
} = {}) {
  const delivery = await loadCotDelivery(deliveryId);
  if (!delivery) return null;
  const [items, settings, cotSettings] = await Promise.all([
    loadCotDeliveryItems(delivery.id),
    getSettings(),
    loadCotSettings(),
  ]);
  const preview = builder.buildDeliveryPayload({
    delivery,
    items,
    settings,
    cotSettings,
    sequence: sequence === null || sequence === undefined ? cotSettings.next_sequence : sequence,
    fileDate,
    today,
    t,
  });
  return { delivery, items, settings, cotSettings, preview };
}

async function downloadTxt({
  deliveryId,
  userId = null,
  now = new Date(),
  t = defaultTranslate,
} = {}) {
  const delivery = await loadCotDelivery(deliveryId);
  if (!delivery) return { ok: false, notFound: true };
  const [items, settings] = await Promise.all([
    loadCotDeliveryItems(delivery.id),
    getSettings(),
  ]);
  const fileDate = catalogs.localDateISO(now);
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const [settingRows] = await conn.query('SELECT * FROM cot_settings WHERE id = 1 LIMIT 1 FOR UPDATE');
    const cotSettings = settingRows[0] || await loadCotSettings();
    const sequence = Number(cotSettings.next_sequence || 1);
    const preview = builder.buildDeliveryPayload({
      delivery,
      items,
      settings,
      cotSettings,
      sequence,
      fileDate,
      today: fileDate,
      t,
    });
    if (preview.errors.length) {
      await conn.rollback();
      return {
        ok: false,
        delivery,
        items,
        settings,
        cotSettings,
        preview,
      };
    }
    const [result] = await conn.query(
      `INSERT INTO cot_batches
         (delivery_count, filename, sequence, file_date, cuit, plant_number, door_number,
          status, txt_content, created_by)
       VALUES (1, ?, ?, ?, ?, ?, ?, 'generated', ?, ?)`,
      [
        preview.filename,
        sequence,
        preview.file_date,
        preview.payload.cuit,
        preview.payload.plant_number,
        preview.payload.door_number,
        preview.content,
        userId || null,
      ],
    );
    await conn.query(
      `INSERT INTO cot_batch_items (batch_id, delivery_id, numero_unico, status)
       VALUES (?, ?, ?, 'pending')`,
      [result.insertId, delivery.id, preview.numero_unico],
    );
    await conn.query(
      'UPDATE cot_settings SET next_sequence = ?, updated_by = ? WHERE id = 1',
      [sequence + 1, userId || null],
    );
    await conn.commit();
    return {
      ok: true,
      batchId: Number(result.insertId),
      filename: preview.filename,
      content: preview.content,
      preview,
      delivery,
      settings,
      cotSettings,
    };
  } catch (error) {
    await conn.rollback().catch(() => {});
    if (error && error.code === 'ER_DUP_ENTRY') {
      const duplicate = new Error('A COT TXT file with this sequence and date already exists. Check the COT sequence setting.');
      duplicate.status = 409;
      throw duplicate;
    }
    throw error;
  } finally {
    conn.release();
  }
}

async function loadDeliveryCotHistory(deliveryId, limit = 5) {
  return query(
    `SELECT i.id, i.batch_id, i.numero_unico, i.status, i.cot, i.errors, i.created_at,
            b.filename, b.sequence, b.status AS batch_status
       FROM cot_batch_items i
       JOIN cot_batches b ON b.id = i.batch_id
      WHERE i.delivery_id = ?
      ORDER BY b.id DESC
      LIMIT ?`,
    [Number(deliveryId), Number(limit) || 5],
  );
}

module.exports = {
  loadCotSettings,
  loadCotDelivery,
  loadCotDeliveryItems,
  buildPreview,
  downloadTxt,
  loadDeliveryCotHistory,
  defaultTranslate,
};
