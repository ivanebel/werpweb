'use strict';

const { query, one, getPool } = require('../../db');
const { getSettings } = require('../settings');
const catalogs = require('./catalogs');
const builder = require('./builder');
const arbaClient = require('./arbaClient');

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

async function createGeneratedBatch({
  deliveryId,
  userId = null,
  now = new Date(),
  t = defaultTranslate,
  requireNoCot = false,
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
    if (requireNoCot) {
      const [deliveryRows] = await conn.query('SELECT cot FROM deliveries WHERE id = ? FOR UPDATE', [delivery.id]);
      if (!deliveryRows.length) {
        await conn.rollback();
        return { ok: false, notFound: true };
      }
      if (deliveryRows[0].cot) {
        await conn.rollback();
        return {
          ok: false,
          reason: 'already-has-cot',
          delivery: { ...delivery, cot: deliveryRows[0].cot },
          items,
          settings,
          cotSettings: await loadCotSettings(),
          preview: null,
        };
      }
    }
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

async function downloadTxt({
  deliveryId,
  userId = null,
  now = new Date(),
  t = defaultTranslate,
} = {}) {
  return createGeneratedBatch({ deliveryId, userId, now, t, requireNoCot: false });
}

function formatRemitoErrors(errors = []) {
  if (!Array.isArray(errors) || !errors.length) return [];
  return errors.map((error) => {
    const code = error && error.codigo ? `[${error.codigo}] ` : '';
    return `${code}${error && error.descripcion ? error.descripcion : ''}`.trim();
  }).filter(Boolean);
}

function sameNumeroUnico(a, b) {
  const left = arbaClient.normalizeNumeroUnico(a);
  const right = arbaClient.normalizeNumeroUnico(b);
  if (left && left === right) return true;
  return catalogs.digits(left) === catalogs.digits(right) && catalogs.digits(left).length > 0;
}

async function recordBatchFailure(batchId, {
  status = 'error',
  xml = null,
  errorType = null,
  errorCode = null,
  errorMessage = null,
} = {}) {
  await query(
    `UPDATE cot_batches
        SET status = ?, response_xml = ?, error_type = ?, error_code = ?,
            error_message = ?, sent_at = COALESCE(sent_at, NOW())
      WHERE id = ?`,
    [
      status,
      xml || null,
      errorType ? String(errorType).slice(0, 20) : null,
      errorCode ? String(errorCode).slice(0, 20) : null,
      errorMessage ? String(errorMessage).slice(0, 1000) : null,
      batchId,
    ],
  );
}

async function sendToArba({
  deliveryId,
  userId = null,
  now = new Date(),
  t = defaultTranslate,
} = {}) {
  if (!arbaClient.isConfigured()) {
    return {
      ok: false,
      reason: 'not-configured',
      message: t('ARBA COT credentials are not configured. Set COT_USER and COT_PASSWORD in the .env file.'),
    };
  }

  const created = await createGeneratedBatch({ deliveryId, userId, now, t, requireNoCot: true });
  if (!created.ok) return created;

  const { batchId, filename, content, preview, delivery } = created;
  let sendResult;
  try {
    sendResult = await arbaClient.sendFile({ filename, content });
  } catch (error) {
    sendResult = {
      ok: false,
      reason: 'network-error',
      error: error && error.message ? error.message : 'Network error while contacting ARBA.',
      xml: '',
      httpStatus: null,
    };
  }

  if (sendResult.reason === 'not-configured') {
    await recordBatchFailure(batchId, {
      errorType: 'configuration',
      errorMessage: t('ARBA COT credentials are not configured. Set COT_USER and COT_PASSWORD in the .env file.'),
    });
    return {
      ok: false,
      reason: 'not-configured',
      batchId,
      delivery,
      preview,
      message: t('ARBA COT credentials are not configured. Set COT_USER and COT_PASSWORD in the .env file.'),
    };
  }

  if (sendResult.reason === 'timeout' || sendResult.reason === 'network-error') {
    const message = sendResult.reason === 'timeout'
      ? t('The ARBA request timed out. The remito could not be confirmed; check ARBA before trying again.')
      : t('Could not connect to ARBA: {message}. The remito could not be confirmed.', { message: sendResult.error || '' });
    await recordBatchFailure(batchId, {
      errorType: sendResult.reason,
      errorMessage: message,
    });
    return {
      ok: false,
      reason: sendResult.reason,
      message,
      batchId,
      delivery,
      preview,
    };
  }

  const parsed = arbaClient.parseCotResponse(sendResult.xml);

  if (!sendResult.xml || parsed.kind === 'unknown') {
    const message = parsed.parseError
      || (sendResult.httpStatus ? `ARBA returned HTTP ${sendResult.httpStatus}.` : 'ARBA returned an unexpected response.');
    await recordBatchFailure(batchId, {
      xml: sendResult.xml,
      errorType: 'response-error',
      errorCode: sendResult.httpStatus ? String(sendResult.httpStatus) : null,
      errorMessage: message,
    });
    return {
      ok: false,
      reason: 'unknown-response',
      message,
      batchId,
      delivery,
      preview,
      rawXml: sendResult.xml,
    };
  }

  if (parsed.kind === 'error') {
    const error = parsed.generalError || {};
    const message = [error.codigoError, error.mensajeError].filter(Boolean).join(' - ')
      || t('ARBA returned a general error.');
    await recordBatchFailure(batchId, {
      xml: sendResult.xml,
      errorType: error.tipoError || 'general',
      errorCode: error.codigoError || null,
      errorMessage: message,
    });
    return {
      ok: false,
      reason: 'arba-error',
      message,
      generalError: error,
      batchId,
      delivery,
      preview,
      rawXml: sendResult.xml,
    };
  }

  const [batchItems] = await getPool().query(
    'SELECT * FROM cot_batch_items WHERE batch_id = ? ORDER BY id ASC',
    [batchId],
  );
  const matched = new Map();
  const processed = [];
  const rejected = [];
  const unmatched = [];
  const updates = [];

  for (const remito of parsed.remitos) {
    const item = batchItems.find((row) => !matched.has(row.id) && sameNumeroUnico(row.numero_unico, remito.numeroUnico));
    if (!item) {
      unmatched.push(remito);
      continue;
    }
    matched.set(item.id, remito);
    const errorLines = formatRemitoErrors(remito.errors);
    if (remito.procesado === 'SI' && remito.cot) {
      processed.push({ item, remito });
      updates.push({
        type: 'processed',
        itemId: item.id,
        deliveryId: item.delivery_id,
        cot: remito.cot,
        errors: null,
      });
    } else {
      if (!errorLines.length) {
        errorLines.push(remito.procesado === 'SI'
          ? t('ARBA did not return a COT number for this remito.')
          : t('ARBA rejected the remito without details.'));
      }
      rejected.push({ item, remito, errors: errorLines });
      updates.push({
        type: 'rejected',
        itemId: item.id,
        deliveryId: item.delivery_id,
        cot: null,
        errors: errorLines.join('\n'),
      });
    }
  }

  const batchStatus = processed.length > 0
    ? (processed.length === batchItems.length && rejected.length === 0 ? 'processed' : 'partial')
    : 'error';
  let batchErrorMessage = null;
  if (rejected.length) {
    batchErrorMessage = rejected.map(({ remito, errors }) => `${remito.numeroUnico}: ${errors.join('; ')}`).join(' | ');
  }
  if (unmatched.length) {
    const unmatchedText = unmatched.map((remito) => remito.numeroUnico || '—').join(', ');
    batchErrorMessage = [batchErrorMessage, `${t('Unmatched ARBA responses:')} ${unmatchedText}`].filter(Boolean).join(' | ');
  }

  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      `UPDATE cot_batches
          SET status = ?, response_xml = ?, numero_comprobante = ?, codigo_integridad = ?,
              error_message = ?, sent_at = COALESCE(sent_at, NOW())
        WHERE id = ?`,
      [
        batchStatus,
        sendResult.xml,
        parsed.numeroComprobante || null,
        parsed.codigoIntegridad || null,
        batchErrorMessage ? String(batchErrorMessage).slice(0, 1000) : null,
        batchId,
      ],
    );
    for (const update of updates) {
      await conn.query(
        `UPDATE cot_batch_items
            SET status = ?, cot = ?, errors = ?, processed_at = NOW()
          WHERE id = ?`,
        [
          update.type === 'processed' ? 'processed' : 'rejected',
          update.cot,
          update.errors,
          update.itemId,
        ],
      );
      if (update.type === 'processed') {
        await conn.query(
          'UPDATE deliveries SET cot = ? WHERE id = ?',
          [update.cot, update.deliveryId],
        );
      }
    }
    await conn.commit();
  } catch (error) {
    await conn.rollback().catch(() => {});
    throw error;
  } finally {
    conn.release();
  }

  const assignedCot = processed.length ? processed[0].cot : null;
  const assignedMessage = assignedCot
    ? String(t('COT assigned: {cot}', { cot: assignedCot })).replace('{cot}', assignedCot)
    : null;
  return {
    ok: processed.length > 0,
    reason: processed.length > 0 ? null : 'rejected',
    batchId,
    batchStatus,
    delivery: { ...delivery, cot: assignedCot || delivery.cot || null },
    preview,
    processed: processed.map(({ remito }) => remito),
    rejected: rejected.map(({ remito, errors }) => ({ ...remito, errors })),
    unmatched,
    message: processed.length > 0
      ? assignedMessage
      : (batchErrorMessage || t('ARBA rejected the remito.')),
    rawXml: sendResult.xml,
  };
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
  sendToArba,
  loadDeliveryCotHistory,
  isArbaConfigured: arbaClient.isConfigured,
  defaultTranslate,
};
