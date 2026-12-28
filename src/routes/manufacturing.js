'use strict';

const express = require('express');
const { query, one, scalar, getPool, withTransaction } = require('../db');
const { nextNumber } = require('../lib/sequences');
const { pagination, todayISO, addDaysISO, lotFromDate, toNumber, statusInfo, formatMoney } = require('../lib/helpers');
const { snapshotMaterials, completeProductionOrder } = require('../lib/production');
const materials = require('../lib/materials');
const productionFloor = require('../lib/productionFloor');
const productionStock = require('../lib/productionStock');
const productionProgress = require('../lib/productionProgress');
const { requireRole } = require('../middleware/web');
const config = require('../config');
const { runScaleSync } = require('../lib/scaleSync');
const { runScaleIngest } = require('../lib/scaleIngest');
const {
  postScaleRecordStock,
  SCALE_STATS_SELECT,
  loadScaleUniqueStats,
} = require('../lib/scaleRecords');
const { updateSettings } = require('../lib/settings');

const round4 = materials.round4;

const router = express.Router();
const manageMaterials = requireRole('admin', 'manager');

const MACHINE_TYPES = [
  {
    value: 'portioning',
    label: 'Portioning machine',
    hint: 'Automatic or semi-automatic slicers, portioning machines and similar equipment.',
  },
  {
    value: 'thermoforming',
    label: 'Thermoforming machine',
    hint: 'Thermoforming, sealing and packaging equipment.',
  },
  {
    value: 'weighing_labeling',
    label: 'Weighing and labeling machine',
    hint: 'Scales, weigh-price labelers and inline weighing equipment.',
  },
  {
    value: 'other',
    label: 'Other',
    hint: 'Any other machine type.',
  },
];

function machineTypeLabel(value, t = (text) => text) {
  const type = MACHINE_TYPES.find((item) => item.value === value);
  return type ? t(type.label) : t('Other');
}

function machineFormValues(body = {}) {
  return {
    name: String(body.name || '').trim().slice(0, 80),
    full_name: String(body.full_name || '').trim().slice(0, 255),
    serial_number: String(body.serial_number || '').trim().slice(0, 120) || null,
    machine_type: MACHINE_TYPES.some((type) => type.value === body.machine_type) ? body.machine_type : '',
    status: ['active', 'inactive'].includes(body.status) ? body.status : 'active',
  };
}

function machineDefaults() {
  return {
    name: '',
    full_name: '',
    serial_number: '',
    machine_type: '',
    status: 'active',
  };
}

async function validateMachine(values, t, existingId = 0) {
  const errors = {};
  if (!values.name) errors.name = t('Short name is required.');
  if (!values.full_name) errors.full_name = t('Complete name, brand and model are required.');
  if (values.serial_number && values.serial_number.length > 120) {
    errors.serial_number = t('Serial number is too long.');
  }
  if (!values.machine_type) errors.machine_type = t('Select a machine type.');
  if (!errors.name) {
    const duplicate = await one(
      'SELECT id FROM machines WHERE name = ? AND id <> ? LIMIT 1',
      [values.name, existingId],
    );
    if (duplicate) errors.name = t('A machine with this short name already exists.');
  }
  return errors;
}

function renderMachineForm(req, res, { row, errors = {}, mode = 'create', status = 200 }) {
  return res.status(status).render('manufacturing/machines/form', {
    title: mode === 'create' ? req.t('New machine') : req.t('Edit machine'),
    active: 'manufacturing-machines',
    breadcrumbs: [
      { label: req.t('Manufacturing') },
      { label: req.t('Machines'), href: '/manufacturing/machines' },
      { label: mode === 'create' ? req.t('New machine') : (row.name || req.t('Edit')) },
    ],
    mode,
    action: mode === 'create' ? '/manufacturing/machines' : `/manufacturing/machines/${row.id}`,
    row,
    errors,
    machineTypes: MACHINE_TYPES.map((type) => ({
      value: type.value,
      label: req.t(type.label),
      hint: req.t(type.hint),
    })),
  });
}

function arr(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function parseDateInput(value) {
  const raw = String(value || '').trim();
  let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  let year;
  let month;
  let day;
  if (match) {
    [, year, month, day] = match;
  } else {
    match = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (!match) return null;
    [, day, month, year] = match;
  }
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

// Scale filters accept ISO dates, dd/mm/yyyy dates and datetime values. A
// date-only "to" value includes the whole day, which is what users expect.
function filterDateTime(value, endOfDay = false) {
  const raw = String(value || '').trim();
  let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  let year;
  let month;
  let day;
  if (match) {
    [, year, month, day] = match;
  } else {
    match = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (!match) return null;
    [, day, month, year] = match;
  }
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;

  const hasTime = match[4] !== undefined;
  const hours = hasTime ? Number(match[4]) : (endOfDay ? 23 : 0);
  const minutes = hasTime ? Number(match[5]) : (endOfDay ? 59 : 0);
  const seconds = hasTime ? Number(match[6] || (endOfDay ? 59 : 0)) : (endOfDay ? 59 : 0);
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  const pad = (part) => String(part).padStart(2, '0');
  return `${date} ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function dateTimeInputValue(value, endOfDay = false) {
  const normalized = filterDateTime(value, endOfDay);
  if (!normalized) return '';
  const [date, time] = normalized.split(' ');
  const [year, month, day] = date.split('-');
  return `${day}/${month}/${year} ${time.slice(0, 5)}`;
}

function scaleRecordFilters(queryParams) {
  const lot = String(queryParams.lot || '').trim();
  const product = String(queryParams.product || '').trim();
  const label = String(queryParams.label || '').trim();
  const range = ['in', 'out', 'unknown'].includes(String(queryParams.range || ''))
    ? String(queryParams.range)
    : '';
  const duplicates = String(queryParams.duplicates || '') === '1';
  const unmatched = String(queryParams.unmatched || '') === '1';
  const from = filterDateTime(queryParams.from, false);
  const to = filterDateTime(queryParams.to, true);
  const where = [];
  const params = [];
  if (lot) {
    where.push('sr.lot_number LIKE ?');
    params.push(`%${lot}%`);
  }
  if (product) {
    where.push('(p.name LIKE ? OR p.sku LIKE ? OR CAST(sr.legacy_product_id AS CHAR) LIKE ?)');
    params.push(`%${product}%`, `%${product}%`, `%${product}%`);
  }
  if (label) {
    where.push('sr.label_id LIKE ?');
    params.push(`%${label}%`);
  }
  if (from) {
    where.push('sr.weighed_at >= ?');
    params.push(from);
  }
  if (to) {
    where.push('sr.weighed_at <= ?');
    params.push(to);
  }
  if (range === 'in') where.push('sr.in_range = 1');
  if (range === 'out') where.push('sr.in_range = 0');
  if (range === 'unknown') where.push('sr.in_range IS NULL');
  if (duplicates) where.push('sr.duplicate_label = 1');
  if (unmatched) where.push('sr.product_id IS NULL');
  return { where, params, lot, product, label, range, duplicates, unmatched, from, to };
}

async function productOptions(type) {
  const rows = await query(
    `SELECT p.id, p.name, p.type, p.unit, p.cost_price, p.sale_price, p.stock_qty,
            b.name AS brand_name
       FROM products p
       LEFT JOIN brands b ON b.id = p.brand_id
      WHERE p.status = 'active' AND p.type = ?
      ORDER BY b.name, p.name`,
    [type],
  );
  return rows.map((p) => ({
    value: String(p.id),
    label: `${p.brand_name ? `${p.brand_name} - ` : ''}${p.name}`,
    cost: Number(p.cost_price),
    sale: Number(p.sale_price),
    stock: Number(p.stock_qty),
    unit: p.unit,
    type: p.type,
  }));
}

async function bomFormOptions() {
  const [outputProducts, componentProducts, classes] = await Promise.all([
    productOptions('finished_good'),
    productOptions('raw_material'),
    materials.loadMaterialClasses(),
  ]);
  return { outputProducts, componentProducts, classes };
}

async function materialProductOptions() {
  const rows = await query(
    `SELECT p.id, p.sku, p.name, p.type, p.unit, p.cost_price, p.stock_qty, p.status,
            b.name AS brand_name
       FROM products p
       LEFT JOIN brands b ON b.id = p.brand_id
      WHERE p.type = 'raw_material'
      ORDER BY p.status, b.name, p.name`,
  );
  return rows.map((p) => ({
    value: String(p.id),
    label: `${p.brand_name ? `${p.brand_name} - ` : ''}${p.name}${p.status === 'inactive' ? ' (inactive)' : ''}`,
    cost: Number(p.cost_price),
    stock: Number(p.stock_qty),
    unit: p.unit,
    type: p.type,
    status: p.status,
  }));
}

async function loadBom(id) {
  return one(
    `SELECT b.*, p.name AS product_name, p.sku AS product_sku, p.sale_price, p.cost_price AS product_cost,
            p.unit AS product_unit, pc.name AS category_name
       FROM boms b
       JOIN products p ON p.id = b.product_id
       LEFT JOIN product_categories pc ON pc.id = p.category_id
      WHERE b.id = ? LIMIT 1`,
    [id],
  );
}

async function loadBomItems(id) {
  const lineCosts = await materials.loadBomLineCosts([id]);
  return lineCosts.get(Number(id)) || [];
}

// -------------------------------------------------------- material classes
async function loadMaterialClass(id) {
  return one('SELECT * FROM material_classes WHERE id = ? LIMIT 1', [id]);
}

async function loadMaterialClassMembers(id) {
  return query(
    `SELECT mcm.*, p.sku, p.name, p.unit AS product_unit, p.type AS product_type,
            p.stock_qty, p.cost_price, p.cost_gross_price, p.cost_levy_rate
       FROM material_class_members mcm
       JOIN products p ON p.id = mcm.product_id
      WHERE mcm.class_id = ?
      ORDER BY mcm.priority, mcm.id`,
    [id],
  );
}

function materialClassDefaults() {
  return {
    code: '',
    name: '',
    unit: 'unit',
    allow_mix: 1,
    cost_method: 'priority',
    status: 'active',
    is_bottom_film: 0,
    is_top_film: 0,
    coil_quantity: 0,
    notes: '',
    members: [{ product_id: '', priority: 100, conversion_factor: 1, status: 'active', notes: '' }],
  };
}

function collectClassMembers(body, productMap, t = (value) => value) {
  const productIds = arr(body.member_product_id);
  const priorities = arr(body.member_priority);
  const factors = arr(body.member_conversion_factor);
  const statuses = arr(body.member_status);
  const notes = arr(body.member_notes);
  const count = Math.max(productIds.length, priorities.length, factors.length, statuses.length, notes.length);
  const rows = [];
  const errors = [];
  const seen = new Set();
  for (let i = 0; i < count; i += 1) {
    const productId = Number.parseInt(productIds[i], 10);
    if (!productId) continue;
    const product = productMap.get(productId);
    if (!product) {
      errors.push(t('Member {line}: select an active product.', { line: rows.length + 1 }));
      continue;
    }
    if (product.type === 'service') {
      errors.push(t('Member {line}: services cannot be used as material class members.', { line: rows.length + 1 }));
      continue;
    }
    if (seen.has(productId)) {
      errors.push(t('The same product cannot be added twice to a material class.'));
      continue;
    }
    const factor = toNumber(factors[i], 0);
    if (factor <= 0) {
      errors.push(t('Member {line}: conversion factor must be greater than zero.', { line: rows.length + 1 }));
      continue;
    }
    const priority = Number.parseInt(priorities[i], 10);
    if (!Number.isInteger(priority) || priority < 0) {
      errors.push(t('Member {line}: priority must be zero or greater.', { line: rows.length + 1 }));
      continue;
    }
    seen.add(productId);
    rows.push({
      product_id: productId,
      priority,
      conversion_factor: factor,
      status: statuses[i] === 'inactive' ? 'inactive' : 'active',
      notes: String(notes[i] || '').trim().slice(0, 255) || null,
    });
  }
  if (!rows.length) errors.push(t('Add at least one active product member to the material class.'));
  return { rows, errors };
}

function validateMaterialClass(body, req) {
  const values = {
    code: String(body.code || '').trim().toUpperCase(),
    name: String(body.name || '').trim(),
    unit: String(body.unit || '').trim().slice(0, 20),
    allow_mix: body.allow_mix === '1' || body.allow_mix === 'on' || body.allow_mix === 'true' ? 1 : 0,
    cost_method: ['priority', 'average', 'lowest', 'highest'].includes(body.cost_method) ? body.cost_method : 'priority',
    status: body.status === 'inactive' ? 'inactive' : 'active',
    is_bottom_film: body.is_bottom_film === '1' || body.is_bottom_film === 'on' ? 1 : 0,
    is_top_film: body.is_top_film === '1' || body.is_top_film === 'on' ? 1 : 0,
    coil_quantity: toNumber(body.coil_quantity, 0),
    notes: String(body.notes || '').trim().slice(0, 500) || null,
  };
  const errors = {};
  if (!/^[A-Z0-9_-]{2,30}$/.test(values.code)) {
    errors.code = req.t('Use 2-30 letters, numbers, hyphens or underscores.');
  }
  if (!values.name) errors.name = req.t('Name is required.');
  else if (values.name.length > 150) errors.name = req.t('Name must be 150 characters or fewer.');
  if (!values.unit) errors.unit = req.t('Unit is required.');
  if ((values.is_bottom_film || values.is_top_film) && values.coil_quantity <= 0) {
    errors.coil_quantity = req.t('Enter a coil quantity greater than zero for a film material class.');
  }
  return { values, errors };
}

async function renderMaterialClassForm(req, res, options = {}) {
  const { status = 200, row, items, errors = {}, memberErrors = [], mode = 'create' } = options;
  const products = await materialProductOptions();
  return res.status(status).render('manufacturing/material-classes/form', {
    title: mode === 'create' ? req.t('New material class') : req.t('Edit material class'),
    active: 'manufacturing-material-classes',
    breadcrumbs: [
      { label: req.t('Manufacturing') },
      { label: req.t('Material classes'), href: '/manufacturing/material-classes' },
      { label: mode === 'create' ? req.t('New material class') : (row.name || req.t('Edit')) },
    ],
    products,
    row,
    items: items && items.length ? items : materialClassDefaults().members,
    errors,
    memberErrors,
    mode,
    action: mode === 'create' ? '/manufacturing/material-classes' : `/manufacturing/material-classes/${row.id}`,
  });
}

router.get('/material-classes', manageMaterials, async (req, res, next) => {
  try {
    const classes = await materials.loadMaterialClasses();
    const usage = await query(
      `SELECT material_class_id, COUNT(*) AS bom_count
         FROM bom_items
        WHERE material_class_id IS NOT NULL
        GROUP BY material_class_id`,
    );
    const usageById = new Map(usage.map((row) => [Number(row.material_class_id), Number(row.bom_count) || 0]));
    res.render('manufacturing/material-classes/index', {
      title: req.t('Material classes'),
      active: 'manufacturing-material-classes',
      breadcrumbs: [
        { label: req.t('Manufacturing') },
        { label: req.t('Material classes') },
      ],
      classes: classes.map((row) => ({ ...row, bom_count: usageById.get(Number(row.id)) || 0 })),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/material-classes/new', manageMaterials, async (req, res, next) => {
  try {
    return renderMaterialClassForm(req, res, {
      row: materialClassDefaults(),
      items: materialClassDefaults().members,
      mode: 'create',
    });
  } catch (err) {
    next(err);
  }
});

router.get('/material-classes/:id(\\d+)/edit', manageMaterials, async (req, res, next) => {
  try {
    const row = await loadMaterialClass(req.params.id);
    if (!row) return next(Object.assign(new Error(req.t('Material class not found.')), { status: 404 }));
    const members = await loadMaterialClassMembers(row.id);
    return renderMaterialClassForm(req, res, {
      row: { ...row, allow_mix: Number(row.allow_mix) === 1 ? 1 : 0 },
      items: members,
      mode: 'edit',
    });
  } catch (err) {
    next(err);
  }
});

router.post('/material-classes', manageMaterials, async (req, res, next) => {
  try {
    const products = await materialProductOptions();
    const productMap = new Map(products.map((product) => [Number(product.value), product]));
    const { values, errors } = validateMaterialClass(req.body, req);
    const membersResult = collectClassMembers(req.body, productMap, req.t);
    if (Object.keys(errors).length || membersResult.errors.length) {
      return renderMaterialClassForm(req, res, {
        status: 422,
        row: { ...materialClassDefaults(), ...values, members: membersResult.rows },
        items: membersResult.rows,
        errors,
        memberErrors: membersResult.errors,
        mode: 'create',
      });
    }
    const duplicate = await one('SELECT id FROM material_classes WHERE code = ? OR name = ? LIMIT 1', [values.code, values.name]);
    if (duplicate) {
      errors.code = req.t('A material class with this code or name already exists.');
      return renderMaterialClassForm(req, res, {
        status: 422,
        row: { ...materialClassDefaults(), ...values, members: membersResult.rows },
        items: membersResult.rows,
        errors,
        memberErrors: [],
        mode: 'create',
      });
    }
    const id = await withTransaction(async (conn) => {
      const [result] = await conn.query(
        `INSERT INTO material_classes
           (code, name, unit, allow_mix, cost_method, status, is_bottom_film, is_top_film, coil_quantity, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          values.code, values.name, values.unit, values.allow_mix, values.cost_method, values.status,
          values.is_bottom_film, values.is_top_film, values.coil_quantity, values.notes,
        ],
      );
      for (const member of membersResult.rows) {
        await conn.query(
          `INSERT INTO material_class_members (class_id, product_id, priority, conversion_factor, status, notes)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [result.insertId, member.product_id, member.priority, member.conversion_factor, member.status, member.notes],
        );
      }
      return result.insertId;
    });
    req.flash('success', 'Material class created.');
    return res.redirect(`/manufacturing/material-classes/${id}/edit`);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'A material class with this code or name already exists.');
      return res.redirect('/manufacturing/material-classes/new');
    }
    next(err);
  }
});

router.post('/material-classes/:id(\\d+)', manageMaterials, async (req, res, next) => {
  try {
    const existing = await loadMaterialClass(req.params.id);
    if (!existing) return next(Object.assign(new Error(req.t('Material class not found.')), { status: 404 }));
    const products = await materialProductOptions();
    const productMap = new Map(products.map((product) => [Number(product.value), product]));
    const { values, errors } = validateMaterialClass(req.body, req);
    const membersResult = collectClassMembers(req.body, productMap, req.t);
    if (Object.keys(errors).length || membersResult.errors.length) {
      return renderMaterialClassForm(req, res, {
        status: 422,
        row: { ...existing, ...values, id: existing.id, members: membersResult.rows },
        items: membersResult.rows,
        errors,
        memberErrors: membersResult.errors,
        mode: 'edit',
      });
    }
    const duplicate = await one(
      'SELECT id FROM material_classes WHERE (code = ? OR name = ?) AND id <> ? LIMIT 1',
      [values.code, values.name, existing.id],
    );
    if (duplicate) {
      errors.code = req.t('A material class with this code or name already exists.');
      return renderMaterialClassForm(req, res, {
        status: 422,
        row: { ...existing, ...values, id: existing.id, members: membersResult.rows },
        items: membersResult.rows,
        errors,
        memberErrors: [],
        mode: 'edit',
      });
    }
    await withTransaction(async (conn) => {
      await conn.query(
        `UPDATE material_classes
            SET code = ?, name = ?, unit = ?, allow_mix = ?, cost_method = ?, status = ?,
                is_bottom_film = ?, is_top_film = ?, coil_quantity = ?, notes = ?
          WHERE id = ?`,
        [
          values.code, values.name, values.unit, values.allow_mix, values.cost_method, values.status,
          values.is_bottom_film, values.is_top_film, values.coil_quantity, values.notes, existing.id,
        ],
      );
      await conn.query('DELETE FROM material_class_members WHERE class_id = ?', [existing.id]);
      for (const member of membersResult.rows) {
        await conn.query(
          `INSERT INTO material_class_members (class_id, product_id, priority, conversion_factor, status, notes)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [existing.id, member.product_id, member.priority, member.conversion_factor, member.status, member.notes],
        );
      }
    });
    req.flash('success', 'Material class updated.');
    return res.redirect('/manufacturing/material-classes');
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'A material class with this code or name already exists.');
      return res.redirect(`/manufacturing/material-classes/${req.params.id}/edit`);
    }
    next(err);
  }
});

router.post('/material-classes/:id(\\d+)/delete', manageMaterials, async (req, res, next) => {
  try {
    const existing = await loadMaterialClass(req.params.id);
    if (!existing) return next(Object.assign(new Error(req.t('Material class not found.')), { status: 404 }));
    const [usage, requirements] = await Promise.all([
      scalar('SELECT COUNT(*) FROM bom_items WHERE material_class_id = ?', [existing.id]),
      scalar('SELECT COUNT(*) FROM production_order_requirements WHERE material_class_id = ?', [existing.id]),
    ]);
    if (Number(usage) > 0 || Number(requirements) > 0) {
      req.flash('error', 'This material class is used by a BOM or production order. Mark it inactive instead.');
      return res.redirect('/manufacturing/material-classes');
    }
    await getPool().query('DELETE FROM material_classes WHERE id = ?', [existing.id]);
    req.flash('success', 'Material class deleted.');
    return res.redirect('/manufacturing/material-classes');
  } catch (err) {
    next(err);
  }
});

// ------------------------------------------------------------------- BOM list
router.get('/boms', async (req, res, next) => {
  try {
    const search = String(req.query.q || '').trim();
    const status = String(req.query.status || '');
    const where = [];
    const params = [];
    if (search) {
      where.push('(p.name LIKE ? OR p.sku LIKE ? OR b.name LIKE ? OR b.version LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (status) {
      where.push('b.status = ?');
      params.push(status);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const perPage = 12;
    const total = Number(
      (await scalar(
        `SELECT COUNT(*) FROM boms b JOIN products p ON p.id = b.product_id ${whereSql}`,
        params,
      )) || 0,
    );
    const pag = pagination(total, page, perPage);
    const rows = await query(
      `SELECT b.*, p.name AS product_name, p.sku AS product_sku, p.sale_price,
              (SELECT COUNT(*) FROM bom_items bi WHERE bi.bom_id = b.id) AS component_count,
              (SELECT COUNT(*) FROM bom_items bi WHERE bi.bom_id = b.id AND bi.material_class_id IS NOT NULL) AS class_count
         FROM boms b JOIN products p ON p.id = b.product_id
         ${whereSql}
        ORDER BY b.id DESC
        LIMIT ? OFFSET ?`,
      [...params, perPage, (pag.page - 1) * perPage],
    );
    const lineCosts = await materials.loadBomLineCosts(rows.map((row) => Number(row.id)));
    for (const row of rows) {
      const items = lineCosts.get(Number(row.id)) || [];
      const materialCost = items.reduce((sum, item) => sum + item.line_cost, 0);
      row.unit_cost = materialCost / (Number(row.output_qty) || 1);
    }

    res.render('manufacturing/boms/index', {
      title: req.t('Bills of Materials'),
      active: 'manufacturing-boms',
      breadcrumbs: [{ label: req.t('Manufacturing') }, { label: req.t('Bills of materials') }],
      rows,
      pagination: pag,
      search,
      activeStatus: status,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/boms/new', async (req, res, next) => {
  try {
    const { outputProducts, componentProducts, classes } = await bomFormOptions();
    const row = {
      product_id: req.query.product_id || '',
      name: '',
      version: 'v1',
      output_qty: 1,
      status: 'draft',
      notes: '',
    };
    const items = [{ item_type: 'component', component_id: '', material_class_id: '', quantity: 1, scrap_percent: 0 }];
    res.render('manufacturing/boms/form', {
      title: req.t('New BOM'),
      active: 'manufacturing-boms',
      breadcrumbs: [
        { label: req.t('Manufacturing') },
        { label: req.t('Bills of materials'), href: '/manufacturing/boms' },
        { label: req.t('New BOM') },
      ],
      outputProducts,
      componentProducts,
      classes,
      row,
      items,
      errors: {},
      itemErrors: [],
      mode: 'create',
      action: '/manufacturing/boms',
    });
  } catch (err) {
    next(err);
  }
});

function collectBomItems(body, t = (value) => value, classMap = new Map(), outputProductId = 0) {
  const types = arr(body.item_type);
  const componentIds = arr(body.component_id);
  const classIds = arr(body.material_class_id);
  const qtys = arr(body.quantity);
  const scraps = arr(body.scrap_percent);
  const count = Math.max(types.length, componentIds.length, classIds.length, qtys.length, scraps.length);
  const items = [];
  const errors = [];
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    const type = types[i] === 'class' ? 'class' : 'component';
    const componentId = Number.parseInt(componentIds[i], 10);
    const classId = Number.parseInt(classIds[i], 10);
    const qty = toNumber(qtys[i], 0);
    const scrap = toNumber(scraps[i], 0);
    const hasValue = (type === 'class' ? classId : componentId) || qty || scrap;
    if (!hasValue) continue;
    if (type === 'class') {
      if (!classId) {
        errors.push(t('Every material class line needs a class.'));
        continue;
      }
      const materialClass = classMap.get(classId);
      if (!materialClass) {
        errors.push(t('Select a valid material class.'));
        continue;
      }
      if ((materialClass.members || []).some((member) => Number(member.product_id) === Number(outputProductId))) {
        errors.push(t('A BOM cannot contain its own output product through a material class.'));
        continue;
      }
      if (seen.has(`class:${classId}`)) {
        errors.push(t('The same material class cannot be added twice.'));
        continue;
      }
      seen.add(`class:${classId}`);
      if (qty <= 0) {
        errors.push(t('Every material class needs a quantity greater than zero.'));
        continue;
      }
      items.push({
        item_type: 'class',
        component_id: null,
        material_class_id: classId,
        quantity: qty,
        scrap_percent: scrap,
      });
    } else {
      if (!componentId) {
        errors.push(t('Every component line needs a component.'));
        continue;
      }
      if (Number(componentId) === Number(outputProductId)) {
        errors.push(t('A BOM cannot contain its own output product.'));
        continue;
      }
      if (seen.has(`component:${componentId}`)) {
        errors.push(t('The same component cannot be added twice.'));
        continue;
      }
      seen.add(`component:${componentId}`);
      if (qty <= 0) {
        errors.push(t('Every component needs a quantity greater than zero.'));
        continue;
      }
      items.push({
        item_type: 'component',
        component_id: componentId,
        material_class_id: null,
        quantity: qty,
        scrap_percent: scrap,
      });
    }
  }
  if (!items.length) errors.push(t('Add at least one component or material class to the BOM.'));
  return { items, errors };
}

router.post('/boms', async (req, res, next) => {
  try {
    const { outputProducts, componentProducts, classes } = await bomFormOptions();
    const classMap = new Map(classes.map((row) => [Number(row.id), row]));
    const productId = Number.parseInt(req.body.product_id, 10);
    const { items, errors } = collectBomItems(req.body, req.t, classMap, productId);
    const fieldErrors = {};
    if (!productId) fieldErrors.product_id = req.t('Select the product this BOM produces.');
    if (!['draft', 'active', 'archived'].includes(req.body.status)) fieldErrors.status = req.t('Invalid status.');
    if (toNumber(req.body.output_qty, 0) <= 0) {
      fieldErrors.output_qty = req.t('Output quantity must be greater than zero.');
    }
    if (!String(req.body.name || '').trim()) fieldErrors.name = req.t('BOM name is required.');

    if (Object.keys(fieldErrors).length || errors.length) {
      return res.status(422).render('manufacturing/boms/form', {
        title: req.t('New BOM'),
        active: 'manufacturing-boms',
        breadcrumbs: [
          { label: req.t('Manufacturing') },
          { label: req.t('Bills of materials'), href: '/manufacturing/boms' },
          { label: req.t('New BOM') },
        ],
        outputProducts,
        componentProducts,
        classes,
        row: req.body,
        items: items.length ? items : [{ item_type: 'component', component_id: '', material_class_id: '', quantity: 1, scrap_percent: 0 }],
        errors: fieldErrors,
        itemErrors: errors,
        mode: 'create',
        action: '/manufacturing/boms',
      });
    }

    const bomId = await withTransaction(async (conn) => {
      const [result] = await conn.query(
        `INSERT INTO boms (product_id, name, version, output_qty, status, notes) VALUES (?, ?, ?, ?, ?, ?)`,
        [
          productId,
          String(req.body.name).trim().slice(0, 180),
          String(req.body.version || 'v1').trim().slice(0, 20),
          toNumber(req.body.output_qty, 1),
          req.body.status,
          (req.body.notes || '').slice(0, 5000) || null,
        ],
      );
      let sort = 0;
      for (const item of items) {
        await conn.query(
          `INSERT INTO bom_items
             (bom_id, component_id, material_class_id, quantity, scrap_percent, sort_order)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [result.insertId, item.component_id, item.material_class_id, item.quantity, item.scrap_percent, sort++],
        );
      }
      return result.insertId;
    });

    req.flash('success', 'BOM created.');
    res.redirect(`/manufacturing/boms/${bomId}`);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'This product already has a BOM with that version.');
      return res.redirect('/manufacturing/boms/new');
    }
    next(err);
  }
});

router.get('/boms/:id(\\d+)', async (req, res, next) => {
  try {
    const bom = await loadBom(req.params.id);
    if (!bom) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('BOM') })), { status: 404 }));
    }
    const items = await loadBomItems(bom.id);
    const materialCost = items.reduce((s, i) => s + Number(i.line_cost), 0);
    const unitCost = materialCost / (Number(bom.output_qty) || 1);
    const margin = Number(bom.sale_price) - unitCost;
    const productionOrders = await query(
      `SELECT DISTINCT po.id, po.production_no, l.quantity, po.status, po.due_date, so.order_no
         FROM production_orders po
         JOIN production_order_lines l ON l.production_order_id = po.id
         LEFT JOIN sales_orders so ON so.id = po.sales_order_id
        WHERE l.bom_id = ? ORDER BY po.id DESC LIMIT 10`,
      [bom.id],
    );

    res.render('manufacturing/boms/show', {
      title: bom.name,
      active: 'manufacturing-boms',
      breadcrumbs: [
        { label: req.t('Manufacturing') },
        { label: req.t('Bills of materials'), href: '/manufacturing/boms' },
        { label: bom.name },
      ],
      bom,
      items,
      materialCost,
      unitCost,
      margin,
      productionOrders,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/boms/:id(\\d+)/edit', async (req, res, next) => {
  try {
    const bom = await loadBom(req.params.id);
    if (!bom) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('BOM') })), { status: 404 }));
    }
    const items = await loadBomItems(bom.id);
    const { outputProducts, componentProducts, classes } = await bomFormOptions();
    res.render('manufacturing/boms/form', {
      title: req.t('Edit {name}', { name: bom.name }),
      active: 'manufacturing-boms',
      breadcrumbs: [
        { label: req.t('Manufacturing') },
        { label: req.t('Bills of materials'), href: '/manufacturing/boms' },
        { label: bom.name, href: `/manufacturing/boms/${bom.id}` },
        { label: req.t('Edit') },
      ],
      outputProducts,
      componentProducts,
      classes,
      row: bom,
      items,
      errors: {},
      itemErrors: [],
      mode: 'edit',
      action: `/manufacturing/boms/${bom.id}`,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/boms/:id(\\d+)', async (req, res, next) => {
  try {
    const bom = await loadBom(req.params.id);
    if (!bom) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('BOM') })), { status: 404 }));
    }
    const { outputProducts, componentProducts, classes } = await bomFormOptions();
    const classMap = new Map(classes.map((row) => [Number(row.id), row]));
    const productId = Number.parseInt(req.body.product_id, 10);
    const { items, errors } = collectBomItems(req.body, req.t, classMap, productId);
    const fieldErrors = {};
    if (!productId) fieldErrors.product_id = req.t('Select the product this BOM produces.');
    if (!['draft', 'active', 'archived'].includes(req.body.status)) fieldErrors.status = req.t('Invalid status.');
    if (toNumber(req.body.output_qty, 0) <= 0) {
      fieldErrors.output_qty = req.t('Output quantity must be greater than zero.');
    }
    if (!String(req.body.name || '').trim()) fieldErrors.name = req.t('BOM name is required.');

    if (Object.keys(fieldErrors).length || errors.length) {
      return res.status(422).render('manufacturing/boms/form', {
        title: req.t('Edit {name}', { name: bom.name }),
        active: 'manufacturing-boms',
        breadcrumbs: [
          { label: req.t('Manufacturing') },
          { label: req.t('Bills of materials'), href: '/manufacturing/boms' },
          { label: bom.name, href: `/manufacturing/boms/${bom.id}` },
          { label: req.t('Edit') },
        ],
        outputProducts,
        componentProducts,
        classes,
        row: { ...bom, ...req.body },
        items: items.length ? items : [{ item_type: 'component', component_id: '', material_class_id: '', quantity: 1, scrap_percent: 0 }],
        errors: fieldErrors,
        itemErrors: errors,
        mode: 'edit',
        action: `/manufacturing/boms/${bom.id}`,
      });
    }

    await withTransaction(async (conn) => {
      await conn.query(
        `UPDATE boms SET product_id = ?, name = ?, version = ?, output_qty = ?, status = ?, notes = ? WHERE id = ?`,
        [
          productId,
          String(req.body.name).trim().slice(0, 180),
          String(req.body.version || 'v1').trim().slice(0, 20),
          toNumber(req.body.output_qty, 1),
          req.body.status,
          (req.body.notes || '').slice(0, 5000) || null,
          bom.id,
        ],
      );
      await conn.query('DELETE FROM bom_items WHERE bom_id = ?', [bom.id]);
      let sort = 0;
      for (const item of items) {
        await conn.query(
          `INSERT INTO bom_items
             (bom_id, component_id, material_class_id, quantity, scrap_percent, sort_order)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [bom.id, item.component_id, item.material_class_id, item.quantity, item.scrap_percent, sort++],
        );
      }
    });

    req.flash('success', 'BOM updated.');
    res.redirect(`/manufacturing/boms/${bom.id}`);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'This product already has a BOM with that version.');
      return res.redirect(`/manufacturing/boms/${req.params.id}/edit`);
    }
    next(err);
  }
});

router.post('/boms/:id(\\d+)/delete', async (req, res, next) => {
  try {
    const bom = await loadBom(req.params.id);
    if (!bom) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('BOM') })), { status: 404 }));
    }
    const used = await scalar('SELECT COUNT(*) FROM production_order_lines WHERE bom_id = ?', [bom.id]);
    if (Number(used) > 0) {
      req.flash('error', 'This BOM is used by production orders and cannot be deleted. Archive it instead.');
      return res.redirect(`/manufacturing/boms/${bom.id}`);
    }
    await getPool().query('DELETE FROM boms WHERE id = ?', [bom.id]);
    req.flash('success', 'BOM deleted.');
    res.redirect('/manufacturing/boms');
  } catch (err) {
    next(err);
  }
});

// --------------------------------------------------------- production orders

async function bomOptions(productionOrderId = null) {
  return query(
    `SELECT b.id, b.name, b.version, b.output_qty, b.status,
            b.product_id, p.name AS product_name, p.sku, p.unit
       FROM boms b JOIN products p ON p.id = b.product_id
      WHERE (b.status = 'active'
        ${productionOrderId ? 'OR b.id IN (SELECT bom_id FROM production_order_lines WHERE production_order_id = ?)' : ''})
      ORDER BY p.name, b.version`,
    productionOrderId ? [productionOrderId] : [],
  );
}

async function productionFormOptions(productionOrderId = null, selectedSalesOrderIds = []) {
  const boms = await bomOptions(productionOrderId);
  const selected = [...new Set((selectedSalesOrderIds || []).map(Number).filter((id) => id > 0))];
  const salesOrderFilter = selected.length
    ? `(so.status IN ('confirmed','partially_delivered') OR so.id IN (${selected.map(() => '?').join(',')}))`
    : "so.status IN ('confirmed','partially_delivered')";
  const salesOrders = await query(
    `SELECT so.id, so.order_no, so.expected_date, c.company_name FROM sales_orders so
       JOIN customers c ON c.id = so.customer_id
      WHERE ${salesOrderFilter}
      ORDER BY so.order_date DESC LIMIT 250`,
    selected,
  );
  return { boms, salesOrders };
}

function parseSalesOrderIds(body, allowedOptions = null) {
  const allowed = allowedOptions
    ? new Set(allowedOptions.map((option) => Number(option.id)))
    : null;
  const ids = [];
  for (const value of arr(body.sales_order_ids)) {
    const id = Number.parseInt(value, 10);
    if (id > 0 && (!allowed || allowed.has(id)) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

async function loadProductionSalesOrderIds(productionOrderId) {
  const rows = await query(
    `SELECT sales_order_id FROM production_order_sales_orders
      WHERE production_order_id = ?
      ORDER BY sort_order, sales_order_id`,
    [productionOrderId],
  );
  if (rows.length) return rows.map((row) => Number(row.sales_order_id));
  const legacy = await one(
    'SELECT sales_order_id FROM production_orders WHERE id = ? AND sales_order_id IS NOT NULL LIMIT 1',
    [productionOrderId],
  );
  return legacy ? [Number(legacy.sales_order_id)] : [];
}

async function loadProductionSalesOrders(productionOrderId) {
  const rows = await query(
    `SELECT so.id, so.order_no, so.expected_date, c.company_name
       FROM production_order_sales_orders poso
       JOIN sales_orders so ON so.id = poso.sales_order_id
       JOIN customers c ON c.id = so.customer_id
      WHERE poso.production_order_id = ?
      ORDER BY poso.sort_order, so.id`,
    [productionOrderId],
  );
  if (rows.length) return rows;
  const legacy = await one(
    `SELECT so.id, so.order_no, so.expected_date, c.company_name
       FROM production_orders po
       JOIN sales_orders so ON so.id = po.sales_order_id
       JOIN customers c ON c.id = so.customer_id
      WHERE po.id = ? AND po.sales_order_id IS NOT NULL LIMIT 1`,
    [productionOrderId],
  );
  return legacy ? [legacy] : [];
}

function defaultProductionLine(startDate, bomId = '') {
  return {
    bom_id: bomId,
    quantity: 1,
    lot_number: lotFromDate(startDate || todayISO()),
    expiry_date: '',
    notes: '',
  };
}

function collectProductionLines(body, boms, t = (value) => value) {
  const bomIds = arr(body.line_bom_id);
  const quantities = arr(body.line_quantity);
  const lots = arr(body.line_lot_number);
  const expiries = arr(body.line_expiry_date);
  const notes = arr(body.line_notes);
  const count = Math.max(bomIds.length, quantities.length, lots.length, expiries.length, notes.length);
  const byId = new Map(boms.map((bom) => [String(bom.id), bom]));
  const seen = new Set();
  const seenProducts = new Set();
  const rows = [];
  const lines = [];
  const errors = [];

  for (let i = 0; i < count; i++) {
    const raw = {
      bom_id: String(bomIds[i] || '').trim(),
      quantity: String(quantities[i] || '').trim(),
      lot_number: String(lots[i] || '').trim(),
      expiry_date: String(expiries[i] || '').trim(),
      notes: String(notes[i] || '').trim(),
    };
    if (!raw.bom_id && !raw.quantity && !raw.lot_number && !raw.expiry_date && !raw.notes) continue;
    rows.push(raw);
    const lineNumber = rows.length;
    const bomId = Number.parseInt(raw.bom_id, 10);
    const bom = byId.get(String(bomId));
    if (!bom) {
      errors.push(t('Line {line}: select a valid BOM.', { line: lineNumber }));
      continue;
    }
    if (seen.has(bomId)) {
      errors.push(t('Line {line}: this BOM is already in the order.', { line: lineNumber }));
      continue;
    }
    if (seenProducts.has(bom.product_id)) {
      errors.push(t('Line {line}: this product is already produced by another BOM in the order.', { line: lineNumber }));
      continue;
    }
    seen.add(bomId);
    seenProducts.add(bom.product_id);
    const quantity = toNumber(raw.quantity, 0);
    if (quantity <= 0) {
      errors.push(t('Line {line}: quantity must be greater than zero.', { line: lineNumber }));
    }
    if (!raw.lot_number) {
      errors.push(t('Line {line}: lot number is required.', { line: lineNumber }));
    }
    const expiryDate = parseDateInput(raw.expiry_date);
    if (!expiryDate) {
      errors.push(t('Line {line}: valid expiry date required.', { line: lineNumber }));
    }
    lines.push({
      bom_id: bomId,
      product_id: bom.product_id,
      quantity,
      lot_number: raw.lot_number.slice(0, 60),
      expiry_date: expiryDate,
      notes: raw.notes.slice(0, 5000) || null,
      sort_order: lines.length,
    });
  }

  if (!rows.length) errors.push(t('Add at least one BOM line.'));
  return { rows, lines, errors };
}

async function loadProductionLines(productionOrderId) {
  return query(
    `SELECT l.*, b.name AS bom_name, b.version, b.output_qty, b.status AS bom_status,
            p.name AS product_name, p.sku, p.unit, p.stock_qty AS product_stock
       FROM production_order_lines l
       JOIN boms b ON b.id = l.bom_id
       JOIN products p ON p.id = l.product_id
      WHERE l.production_order_id = ?
      ORDER BY l.sort_order, l.id`,
    [productionOrderId],
  );
}

async function loadProductionRequirements(productionOrderId) {
  return query(
    `SELECT r.*, mc.code AS class_code, mc.name AS class_name, mc.unit AS class_unit,
            p.sku AS component_sku, p.name AS component_name, p.unit AS component_unit,
            p.stock_qty AS component_stock
       FROM production_order_requirements r
       LEFT JOIN material_classes mc ON mc.id = r.material_class_id
       LEFT JOIN products p ON p.id = r.component_id
      WHERE r.production_order_id = ?
      ORDER BY r.sort_order, r.id`,
    [productionOrderId],
  );
}

async function loadProductionMaterials(productionOrderId) {
  return query(
    `SELECT m.*, p.sku, p.name, p.unit, p.stock_qty, p.track_stock, p.cost_price,
            r.material_class_id, mc.code AS class_code, mc.name AS class_name,
            (m.quantity_required * COALESCE(NULLIF(m.unit_cost, 0), p.cost_price)) AS line_cost
       FROM production_order_materials m
       JOIN products p ON p.id = m.component_id
       LEFT JOIN production_order_requirements r ON r.id = m.requirement_id
       LEFT JOIN material_classes mc ON mc.id = m.material_class_id
      WHERE m.production_order_id = ?
      ORDER BY COALESCE(mc.name, p.name), m.priority, m.id`,
    [productionOrderId],
  );
}

async function reservedForOrder(productionOrderId) {
  const rows = await query(
    `SELECT m.component_id, SUM(m.quantity_required) AS quantity
       FROM production_order_materials m
       JOIN production_orders po ON po.id = m.production_order_id
      WHERE po.status IN ('planned', 'released', 'in_progress')
        AND po.id <> ?
      GROUP BY m.component_id`,
    [productionOrderId],
  );
  return new Map(rows.map((row) => [Number(row.component_id), Number(row.quantity) || 0]));
}

async function loadProductionOrder(productionOrderId) {
  return one(
    `SELECT po.*, so.order_no, so.customer_order_no, c.company_name AS customer_name
       FROM production_orders po
       LEFT JOIN sales_orders so ON so.id = po.sales_order_id
       LEFT JOIN customers c ON c.id = so.customer_id
      WHERE po.id = ? LIMIT 1`,
    [productionOrderId],
  );
}

function productionFormLocals(req, options) {
  const breadcrumbs = [
    { label: req.t('Manufacturing') },
    { label: req.t('Production orders'), href: '/manufacturing/production-orders' },
  ];
  if (options.mode === 'edit') {
    breadcrumbs.push(
      { label: options.row.production_no, href: `/manufacturing/production-orders/${options.row.id}` },
      { label: req.t('Edit') },
    );
  } else {
    breadcrumbs.push({ label: req.t('New order') });
  }
  return {
    title: options.title,
    active: 'manufacturing-production',
    breadcrumbs,
    boms: options.boms,
    salesOrders: options.salesOrders,
    row: options.row,
    lines: options.lines,
    errors: options.errors || {},
    lineErrors: options.lineErrors || [],
    mode: options.mode,
    action: options.action,
    defaultLot: lotFromDate(options.row.start_date || todayISO()),
  };
}

router.get('/production-orders', async (req, res, next) => {
  try {
    const search = String(req.query.q || '').trim();
    const status = String(req.query.status || '');
    const where = [];
    const params = [];
    if (search) {
      where.push(`(po.production_no LIKE ? OR so.order_no LIKE ? OR EXISTS (
        SELECT 1 FROM production_order_sales_orders poso
          JOIN sales_orders sos ON sos.id = poso.sales_order_id
         WHERE poso.production_order_id = po.id AND sos.order_no LIKE ?
      ) OR EXISTS (
        SELECT 1 FROM production_order_lines l JOIN products p ON p.id = l.product_id
         WHERE l.production_order_id = po.id
           AND (p.name LIKE ? OR p.sku LIKE ? OR l.lot_number LIKE ?)
      ))`);
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (status) {
      where.push('po.status = ?');
      params.push(status);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const perPage = 12;
    const total = Number(
      (await scalar(
        `SELECT COUNT(*) FROM production_orders po
           LEFT JOIN sales_orders so ON so.id = po.sales_order_id
           ${whereSql}`,
        params,
      )) || 0,
    );
    const pag = pagination(total, page, perPage);
    const rows = await query(
      `SELECT po.*, so.order_no,
              (SELECT COUNT(*) FROM production_order_lines l WHERE l.production_order_id = po.id) AS line_count,
              (SELECT p.name FROM production_order_lines l JOIN products p ON p.id = l.product_id
                WHERE l.production_order_id = po.id ORDER BY l.sort_order, l.id LIMIT 1) AS first_product_name,
              (SELECT p.sku FROM production_order_lines l JOIN products p ON p.id = l.product_id
                WHERE l.production_order_id = po.id ORDER BY l.sort_order, l.id LIMIT 1) AS first_product_sku,
              (SELECT GROUP_CONCAT(DISTINCT l.lot_number ORDER BY l.lot_number SEPARATOR ', ')
                 FROM production_order_lines l
                WHERE l.production_order_id = po.id AND l.lot_number IS NOT NULL AND l.lot_number <> '') AS lot_summary,
              (SELECT COUNT(*) FROM production_order_sales_orders poso
                WHERE poso.production_order_id = po.id) AS sales_order_count,
              (SELECT GROUP_CONCAT(sos.order_no ORDER BY poso.sort_order, sos.id SEPARATOR ', ')
                 FROM production_order_sales_orders poso
                 JOIN sales_orders sos ON sos.id = poso.sales_order_id
                WHERE poso.production_order_id = po.id) AS order_nos,
              (SELECT MIN(l.expiry_date) FROM production_order_lines l
                WHERE l.production_order_id = po.id AND l.expiry_date IS NOT NULL) AS next_expiry
         FROM production_orders po
         LEFT JOIN sales_orders so ON so.id = po.sales_order_id
         ${whereSql}
        ORDER BY FIELD(po.status, 'in_progress','released','planned','completed','cancelled'), po.due_date ASC, po.id DESC
        LIMIT ? OFFSET ?`,
      [...params, perPage, (pag.page - 1) * perPage],
    );
    const progressMap = await productionProgress.loadOrderProgress(rows.map((row) => row.id));
    for (const row of rows) {
      row.progress = progressMap.get(Number(row.id)) || {
        lines: [],
        percent: 0,
        has_scale_data: false,
        open_lines: 0,
        closed_lines: 0,
        total_lines: 0,
      };
    }
    const counts = await one(
      `SELECT SUM(status = 'planned') AS planned, SUM(status = 'released') AS released,
              SUM(status = 'in_progress') AS in_progress, SUM(status = 'completed') AS completed
         FROM production_orders`,
    );
    res.render('manufacturing/production/index', {
      title: req.t('Production Orders'),
      active: 'manufacturing-production',
      breadcrumbs: [{ label: req.t('Manufacturing') }, { label: req.t('Production orders') }],
      rows,
      pagination: pag,
      search,
      activeStatus: status,
      counts: {
        planned: Number(counts.planned || 0),
        released: Number(counts.released || 0),
        in_progress: Number(counts.in_progress || 0),
        completed: Number(counts.completed || 0),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/production-orders/bom-suggestions', async (req, res, next) => {
  try {
    const ids = [...new Set(
      String(req.query.ids || '')
        .split(',')
        .map((value) => Number.parseInt(value, 10))
        .filter((id) => Number.isInteger(id) && id > 0),
    )].slice(0, 250);
    if (!ids.length) {
      return res.json({ suggestions: [], unmatched: [] });
    }

    const placeholders = ids.map(() => '?').join(',');
    const rows = await query(
      `SELECT soi.product_id, p.name AS product_name, p.sku, p.unit,
              SUM(GREATEST(COALESCE(soi.quantity, 0) - COALESCE(soi.delivered_qty, 0), 0)) AS pending_quantity,
              (SELECT b.id
                 FROM boms b
                WHERE b.product_id = soi.product_id AND b.status = 'active'
                ORDER BY b.id DESC
                LIMIT 1) AS bom_id
         FROM sales_order_items soi
         JOIN sales_orders so ON so.id = soi.order_id
         JOIN products p ON p.id = soi.product_id
        WHERE so.id IN (${placeholders})
          AND so.status IN ('confirmed', 'partially_delivered')
        GROUP BY soi.product_id, p.name, p.sku, p.unit
       HAVING pending_quantity > 0.0005
        ORDER BY MIN(soi.id)`,
      ids,
    );

    const suggestions = [];
    const unmatched = [];
    for (const row of rows) {
      const item = {
        product_id: Number(row.product_id),
        product_name: row.product_name,
        sku: row.sku || '',
        unit: row.unit || '',
        quantity: Number(row.pending_quantity) || 0,
      };
      if (row.bom_id) {
        suggestions.push({ ...item, bom_id: Number(row.bom_id) });
      } else {
        unmatched.push(item);
      }
    }
    return res.json({ suggestions, unmatched });
  } catch (err) {
    return next(err);
  }
});

router.get('/production-orders/new', async (req, res, next) => {
  try {
    const initialSalesOrderId = Number.parseInt(req.query.sales_order_id, 10);
    const selectedSalesOrderIds = initialSalesOrderId > 0 ? [initialSalesOrderId] : [];
    const options = await productionFormOptions(null, selectedSalesOrderIds);
    const today = todayISO();
    const row = {
      sales_order_ids: selectedSalesOrderIds,
      start_date: today,
      due_date: addDaysISO(today, 14),
      notes: '',
    };
    const lines = [defaultProductionLine(today, req.query.bom_id || '')];
    res.render('manufacturing/production/form', productionFormLocals(req, {
      title: req.t('New Production Order'),
      mode: 'create',
      action: '/manufacturing/production-orders',
      row,
      lines,
      ...options,
    }));
  } catch (err) {
    next(err);
  }
});

router.post('/production-orders', async (req, res, next) => {
  try {
    const requestedSalesOrderIds = parseSalesOrderIds(req.body);
    const options = await productionFormOptions(null, requestedSalesOrderIds);
    const selectedSalesOrderIds = parseSalesOrderIds(req.body, options.salesOrders);
    const { rows, lines, errors: lineErrors } = collectProductionLines(req.body, options.boms, req.t);
    const errors = {};
    const startDate = parseDateInput(req.body.start_date);
    const dueDate = req.body.due_date ? parseDateInput(req.body.due_date) : null;
    if (!startDate) {
      errors.start_date = req.t('Valid start date required.');
    }
    if (req.body.due_date && !dueDate) {
      errors.due_date = req.t('Valid due date required.');
    }
    if (!errors.start_date && !errors.due_date && dueDate && dueDate < startDate) {
      errors.due_date = req.t('Due date cannot be before the start date.');
    }
    const row = {
      ...req.body,
      start_date: startDate,
      due_date: dueDate,
      sales_order_ids: selectedSalesOrderIds,
    };

    if (Object.keys(errors).length || lineErrors.length) {
      return res.status(422).render('manufacturing/production/form', productionFormLocals(req, {
        title: req.t('New Production Order'),
        mode: 'create',
        action: '/manufacturing/production-orders',
        row,
        lines: rows.length ? rows : [defaultProductionLine(startDate)],
        errors,
        lineErrors,
        ...options,
      }));
    }

    const id = await withTransaction(async (conn) => {
      const productionNo = await nextNumber({
        prefix: 'PRD',
        table: 'production_orders',
        column: 'production_no',
        date: startDate,
        conn,
      });
      const [result] = await conn.query(
        `INSERT INTO production_orders
           (production_no, sales_order_id, start_date, due_date, status, notes, created_by)
         VALUES (?, ?, ?, ?, 'planned', ?, ?)`,
        [
          productionNo,
          selectedSalesOrderIds[0] || null,
          startDate,
          dueDate || null,
          (req.body.notes || '').slice(0, 5000) || null,
          req.session.user.id,
        ],
      );
      for (const [index, salesOrderId] of selectedSalesOrderIds.entries()) {
        await conn.query(
          `INSERT INTO production_order_sales_orders
             (production_order_id, sales_order_id, sort_order)
           VALUES (?, ?, ?)`,
          [result.insertId, salesOrderId, index],
        );
      }
      let sort = 0;
      for (const line of lines) {
        await conn.query(
          `INSERT INTO production_order_lines
             (production_order_id, bom_id, product_id, quantity, lot_number, expiry_date, notes, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            result.insertId,
            line.bom_id,
            line.product_id,
            line.quantity,
            line.lot_number,
            line.expiry_date,
            line.notes,
            sort++,
          ],
        );
      }
      await snapshotMaterials(conn, result.insertId);
      return result.insertId;
    });

    req.flash('success', 'Production order created.');
    res.redirect(`/manufacturing/production-orders/${id}`);
  } catch (err) {
    next(err);
  }
});

router.get('/production-orders/:id(\\d+)', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    }
    const lines = await loadProductionLines(order.id);
    const requirements = await loadProductionRequirements(order.id);
    const allocations = await loadProductionMaterials(order.id);
    const salesOrders = await loadProductionSalesOrders(order.id);
    const reserved = await reservedForOrder(order.id);
    for (const allocation of allocations) {
      allocation.reserved_other = reserved.get(Number(allocation.component_id)) || 0;
      allocation.available = Math.max(
        0,
        (Number(allocation.stock_qty) || 0) - allocation.reserved_other,
      );
    }
    const shortage = requirements.some((requirement) => Number(requirement.shortage_qty) > 0.00005)
      || allocations.some((allocation) => (
        Number(allocation.track_stock) === 1
        && Number(allocation.stock_qty) < Number(allocation.quantity_required)
      ));

    const progressMap = await productionProgress.loadOrderProgress([order.id]);
    const orderProgress = progressMap.get(Number(order.id)) || {
      order_id: Number(order.id),
      lines: [],
      percent: 0,
      has_scale_data: false,
      open_lines: 0,
      closed_lines: 0,
      total_lines: 0,
    };
    const progressByLine = new Map(orderProgress.lines.map((line) => [Number(line.line_id), line]));
    for (const requirement of requirements) {
      const required = Math.max(0, Number(requirement.quantity_required) || 0);
      const consumed = Math.max(0, Number(requirement.quantity_consumed) || 0);
      requirement.consumed_percent = required > 0
        ? Math.min(100, (consumed / required) * 100)
        : 0;
    }
    const stageOneRequirements = requirements.filter((requirement) => Number(requirement.quantity_required) > 0);
    const stageOnePercent = stageOneRequirements.length
      ? stageOneRequirements.reduce((sum, requirement) => sum + Number(requirement.consumed_percent || 0), 0)
        / stageOneRequirements.length
      : 0;

    const actions = [];
    if (['released', 'in_progress'].includes(order.status)) {
      actions.push({ href: `/manufacturing/floor?order_id=${order.id}`, label: req.t('Open production floor'), tone: 'primary' });
    }
    if (order.status === 'planned') {
      actions.push({ action: 'status', value: 'released', label: req.t('Release to production'), tone: 'primary' });
      actions.push({ href: `/manufacturing/production-orders/${order.id}/edit`, label: req.t('Edit'), tone: 'secondary' });
    }
    if (order.status === 'released') {
      actions.push({ action: 'status', value: 'in_progress', label: req.t('Start production'), tone: 'primary' });
    }
    if (order.status === 'in_progress' && !orderProgress.has_scale_data) {
      actions.push({ action: 'status', value: 'completed', label: req.t('Complete & consume stock'), tone: 'success', confirm: true });
    }
    if (['planned', 'released', 'in_progress'].includes(order.status)) {
      actions.push({ href: `/manufacturing/production-orders/${order.id}/materials`, label: req.t('Edit material allocation'), tone: 'secondary' });
      actions.push({ href: `/manufacturing/production-orders/${order.id}/batches`, label: req.t('Edit batch details'), tone: 'secondary' });
      actions.push({ action: 'status', value: 'cancelled', label: req.t('Cancel'), tone: 'danger', confirm: true });
    }

    res.render('manufacturing/production/show', {
      title: order.production_no,
      active: 'manufacturing-production',
      breadcrumbs: [
        { label: req.t('Manufacturing') },
        { label: req.t('Production orders'), href: '/manufacturing/production-orders' },
        { label: order.production_no },
      ],
      order,
      lines,
      requirements,
      allocations,
      materials: allocations,
      salesOrders,
      shortage,
      actions,
      orderProgress,
      progressByLine,
      stageOnePercent,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/production-orders/:id(\\d+)/readonly', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    }
    const [lines, requirements, allocations] = await Promise.all([
      loadProductionLines(order.id),
      loadProductionRequirements(order.id),
      loadProductionMaterials(order.id),
    ]);
    const shortage = requirements.some((requirement) => Number(requirement.shortage_qty) > 0.00005);
    res.set('X-Robots-Tag', 'noindex, nofollow');
    return res.render('manufacturing/production/readonly', {
      title: `${order.production_no} · ${req.t('Read-only')}`,
      active: 'manufacturing-production',
      breadcrumbs: [
        { label: req.t('Manufacturing') },
        { label: req.t('Production orders'), href: '/manufacturing/production-orders' },
        { label: order.production_no },
        { label: req.t('Read-only') },
      ],
      order,
      lines,
      requirements,
      allocations,
      shortage,
    });
  } catch (err) {
    next(err);
  }
});

async function loadAllocationPageData(orderId) {
  const requirements = await loadProductionRequirements(orderId);
  const allocations = await loadProductionMaterials(orderId);
  const reserved = await reservedForOrder(orderId);
  const classIds = requirements.filter((row) => row.material_class_id).map((row) => Number(row.material_class_id));
  const members = await materials.loadClassMembers({ classIds, activeOnly: false });
  const membersByClass = new Map();
  for (const member of members) {
    const list = membersByClass.get(member.class_id) || [];
    list.push(member);
    membersByClass.set(member.class_id, list);
  }
  const allocationsByRequirement = new Map();
  for (const allocation of allocations) {
    const key = Number(allocation.requirement_id);
    const list = allocationsByRequirement.get(key) || [];
    list.push(allocation);
    allocationsByRequirement.set(key, list);
  }
  for (const requirement of requirements) {
    const requirementAllocations = allocationsByRequirement.get(Number(requirement.id)) || [];
    requirement.allocations = requirementAllocations;
    if (requirement.material_class_id) {
      requirement.members = (membersByClass.get(Number(requirement.material_class_id)) || [])
        .sort(materials.sortMembers)
        .map((member) => {
          const allocated = requirementAllocations
            .filter((row) => Number(row.component_id) === Number(member.product_id))
            .reduce((sum, row) => sum + Number(row.quantity_required), 0);
          const reservedQty = reserved.get(Number(member.product_id)) || 0;
          const available = Math.max(0, (Number(member.stock_qty) || 0) - reservedQty);
          return {
            ...member,
            unit_cost: materials.memberUnitCost(member),
            reserved_other: reservedQty,
            available,
            allocated: Number(allocated) || 0,
          };
        });
    } else {
      const allocation = requirementAllocations[0] || null;
      const reservedQty = reserved.get(Number(requirement.component_id)) || 0;
      requirement.members = [];
      requirement.allocation = allocation;
      requirement.reserved_other = reservedQty;
      requirement.available = Math.max(0, (Number(requirement.component_stock) || 0) - reservedQty);
    }
  }
  return { requirements, allocations, reserved };
}

async function renderAllocationPage(req, res, options = {}) {
  const { status = 200, order, errors = [], posted = {} } = options;
  const data = await loadAllocationPageData(order.id);
  const currency = (res.locals.settings && res.locals.settings.currency) || 'USD';
  return res.status(status).render('manufacturing/production/materials', {
    title: req.t('Material allocation'),
    active: 'manufacturing-production',
    breadcrumbs: [
      { label: req.t('Manufacturing') },
      { label: req.t('Production orders'), href: '/manufacturing/production-orders' },
      { label: order.production_no, href: `/manufacturing/production-orders/${order.id}` },
      { label: req.t('Material allocation') },
    ],
    order,
    ...data,
    errors,
    posted,
    money: (value) => formatMoney(value, currency, req.locale),
  });
}

router.get('/production-orders/:id(\\d+)/materials', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    if (!['planned', 'released', 'in_progress'].includes(order.status)) {
      req.flash('error', 'Material allocation cannot be changed for this production order.');
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }
    return renderAllocationPage(req, res, { order });
  } catch (err) {
    next(err);
  }
});

router.post('/production-orders/:id(\\d+)/materials', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    if (!['planned', 'released', 'in_progress'].includes(order.status)) {
      req.flash('error', 'Material allocation cannot be changed for this production order.');
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }

    const data = await loadAllocationPageData(order.id);
    const errors = [];
    const posted = {};
    const reservedInOrder = new Map();
    const classRequirements = data.requirements.filter((row) => row.material_class_id);
    for (const requirement of classRequirements) {
      let totalClass = 0;
      for (const member of requirement.members) {
        if (member.status !== 'active' || member.product_status === 'inactive') continue;
        const field = `allocation_${requirement.id}_${member.product_id}`;
        const raw = req.body[field];
        const quantity = raw === undefined || raw === '' ? 0 : Number(raw);
        posted[field] = raw === undefined ? '' : raw;
        if (!Number.isFinite(quantity) || quantity < 0) {
          errors.push(req.t('Line {line}: quantities must be zero or greater.', { line: requirement.class_name || requirement.id }));
          continue;
        }
        const available = Math.max(
          0,
          Number(member.available) - (reservedInOrder.get(Number(member.product_id)) || 0),
        );
        if (quantity > available + 0.00005) {
          errors.push(req.t('Line {line}: {product} only has {available} available.', {
            line: requirement.class_name || requirement.id,
            product: member.name,
            available,
          }));
          continue;
        }
        reservedInOrder.set(
          Number(member.product_id),
          (reservedInOrder.get(Number(member.product_id)) || 0) + quantity,
        );
        totalClass += quantity * Number(member.conversion_factor);
      }
      if (totalClass > Number(requirement.quantity_required) + 0.00005) {
        errors.push(req.t('Line {line}: allocation exceeds the requirement of {required} {unit}.', {
          line: requirement.class_name || requirement.id,
          required: requirement.quantity_required,
          unit: requirement.unit,
        }));
      }
    }

    if (errors.length) {
      return renderAllocationPage(req, res, { status: 422, order, errors, posted });
    }

    await withTransaction(async (conn) => {
      for (const requirement of classRequirements) {
        const members = requirement.members;
        const firstPriority = members.filter((member) => member.status === 'active' && member.product_status !== 'inactive').sort(materials.sortMembers)[0]?.priority;
        let totalClass = 0;
        await conn.query('DELETE FROM production_order_materials WHERE requirement_id = ?', [requirement.id]);
        for (const member of members) {
          if (member.status !== 'active' || member.product_status === 'inactive') continue;
          const field = `allocation_${requirement.id}_${member.product_id}`;
          const quantity = Number(req.body[field] || 0);
          if (!Number.isFinite(quantity) || quantity <= 0) continue;
          const classQuantity = quantity * Number(member.conversion_factor);
          totalClass += classQuantity;
          await conn.query(
            `INSERT INTO production_order_materials
               (production_order_id, requirement_id, material_class_id, component_id,
                quantity_required, quantity_consumed, source_count, priority,
                conversion_factor, unit_cost, is_substitute)
             VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
            [
              order.id,
              requirement.id,
              requirement.material_class_id,
              member.product_id,
              quantity,
              requirement.source_count,
              member.priority,
              member.conversion_factor,
              materials.memberUnitCost(member),
              firstPriority !== undefined && Number(member.priority) > Number(firstPriority) ? 1 : 0,
            ],
          );
        }
        await conn.query(
          `UPDATE production_order_requirements
              SET quantity_allocated = ?, shortage_qty = ?
            WHERE id = ?`,
          [
            round4(totalClass),
            Math.max(0, round4(Number(requirement.quantity_required) - totalClass)),
            requirement.id,
          ],
        );
      }
    });

    req.flash('success', 'Material allocation updated.');
    return res.redirect(`/manufacturing/production-orders/${order.id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/production-orders/:id(\\d+)/reallocate', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    if (!['planned', 'released', 'in_progress'].includes(order.status)) {
      req.flash('error', 'Material allocation cannot be changed for this production order.');
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }
    await withTransaction(async (conn) => {
      await snapshotMaterials(conn, order.id);
    });
    req.flash('success', 'Material allocation recalculated by priority and available stock.');
    return res.redirect(`/manufacturing/production-orders/${order.id}`);
  } catch (err) {
    next(err);
  }
});

router.get('/production-orders/:id(\\d+)/edit', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    }
    if (order.status !== 'planned') {
      req.flash('error', 'Only planned production orders can be edited.');
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }
    const selectedSalesOrderIds = await loadProductionSalesOrderIds(order.id);
    const formOptions = await productionFormOptions(order.id, selectedSalesOrderIds);
    let lines = await loadProductionLines(order.id);
    if (!lines.length) lines = [defaultProductionLine(order.start_date || todayISO())];
    res.render('manufacturing/production/form', productionFormLocals(req, {
      title: req.t('Edit {number}', { number: order.production_no }),
      mode: 'edit',
      action: `/manufacturing/production-orders/${order.id}`,
      row: {
        ...order,
        start_date: order.start_date || todayISO(),
        due_date: order.due_date || '',
        notes: order.notes || '',
        sales_order_ids: selectedSalesOrderIds,
      },
      lines,
      ...formOptions,
    }));
  } catch (err) {
    next(err);
  }
});

router.post('/production-orders/:id(\\d+)', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    }
    if (order.status !== 'planned') {
      req.flash('error', 'Only planned production orders can be edited.');
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }
    const requestedSalesOrderIds = parseSalesOrderIds(req.body);
    const options = await productionFormOptions(order.id, requestedSalesOrderIds);
    const selectedSalesOrderIds = parseSalesOrderIds(req.body, options.salesOrders);
    const { rows, lines, errors: lineErrors } = collectProductionLines(req.body, options.boms, req.t);
    const errors = {};
    const startDate = parseDateInput(req.body.start_date);
    const dueDate = req.body.due_date ? parseDateInput(req.body.due_date) : null;
    if (!startDate) {
      errors.start_date = req.t('Valid start date required.');
    }
    if (req.body.due_date && !dueDate) {
      errors.due_date = req.t('Valid due date required.');
    }
    if (!errors.start_date && !errors.due_date && dueDate && dueDate < startDate) {
      errors.due_date = req.t('Due date cannot be before the start date.');
    }

    if (Object.keys(errors).length || lineErrors.length) {
      return res.status(422).render('manufacturing/production/form', productionFormLocals(req, {
        title: req.t('Edit {number}', { number: order.production_no }),
        mode: 'edit',
        action: `/manufacturing/production-orders/${order.id}`,
        row: {
          ...order,
          ...req.body,
          start_date: startDate,
          due_date: dueDate,
          sales_order_ids: selectedSalesOrderIds,
        },
        lines: rows.length ? rows : [defaultProductionLine(startDate)],
        errors,
        lineErrors,
        ...options,
      }));
    }

    const existingLines = await loadProductionLines(order.id);
    const linesChanged = existingLines.length !== lines.length
      || existingLines.some((line, index) => (
        Number(line.bom_id) !== Number(lines[index].bom_id)
        || Math.abs(Number(line.quantity) - Number(lines[index].quantity)) > 0.00005
      ));

    await withTransaction(async (conn) => {
      await conn.query(
        `UPDATE production_orders
            SET sales_order_id = ?, start_date = ?, due_date = ?, notes = ?,
                bom_id = NULL, product_id = NULL, quantity = NULL, lot_number = NULL, expiry_date = NULL
          WHERE id = ?`,
        [
          selectedSalesOrderIds[0] || null,
          startDate,
          dueDate || null,
          (req.body.notes || '').slice(0, 5000) || null,
          order.id,
        ],
      );
      await conn.query('DELETE FROM production_order_sales_orders WHERE production_order_id = ?', [order.id]);
      for (const [index, salesOrderId] of selectedSalesOrderIds.entries()) {
        await conn.query(
          `INSERT INTO production_order_sales_orders
             (production_order_id, sales_order_id, sort_order)
           VALUES (?, ?, ?)`,
          [order.id, salesOrderId, index],
        );
      }
      await conn.query('DELETE FROM production_order_lines WHERE production_order_id = ?', [order.id]);
      let sort = 0;
      for (const line of lines) {
        await conn.query(
          `INSERT INTO production_order_lines
             (production_order_id, bom_id, product_id, quantity, lot_number, expiry_date, notes, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            order.id,
            line.bom_id,
            line.product_id,
            line.quantity,
            line.lot_number,
            line.expiry_date,
            line.notes,
            sort++,
          ],
        );
      }
      if (linesChanged) await snapshotMaterials(conn, order.id);
    });

    req.flash('success', 'Production order updated.');
    res.redirect(`/manufacturing/production-orders/${order.id}`);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'Each BOM can only appear once in a production order.');
      return res.redirect(`/manufacturing/production-orders/${req.params.id}/edit`);
    }
    next(err);
  }
});

router.get('/production-orders/:id(\\d+)/batches', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    }
    if (!['planned', 'released', 'in_progress'].includes(order.status)) {
      req.flash('error', 'Batch details cannot be changed for this production order.');
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }
    const lines = await loadProductionLines(order.id);
    res.render('manufacturing/production/batches', {
      title: req.t('Batch details'),
      active: 'manufacturing-production',
      breadcrumbs: [
        { label: req.t('Manufacturing') },
        { label: req.t('Production orders'), href: '/manufacturing/production-orders' },
        { label: order.production_no, href: `/manufacturing/production-orders/${order.id}` },
        { label: req.t('Batch details') },
      ],
      order,
      lines,
      errors: [],
    });
  } catch (err) {
    next(err);
  }
});

router.post('/production-orders/:id(\\d+)/batches', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    }
    if (!['planned', 'released', 'in_progress'].includes(order.status)) {
      req.flash('error', 'Batch details cannot be changed for this production order.');
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }
    const lines = await loadProductionLines(order.id);
    const ids = arr(req.body.line_id);
    const lots = arr(req.body.line_lot_number);
    const expiries = arr(req.body.line_expiry_date);
    const notes = arr(req.body.line_notes);
    const errors = [];
    const updates = [];
    const byId = new Map(lines.map((line) => [String(line.id), line]));
    const submitted = lines.map((line) => {
      const index = ids.indexOf(String(line.id));
      if (index < 0) return line;
      const expiryRaw = String(expiries[index] || '').trim();
      const expiryDate = parseDateInput(expiryRaw);
      return {
        ...line,
        lot_number: String(lots[index] || '').trim(),
        expiry_date: expiryDate || expiryRaw,
        notes: String(notes[index] || '').trim(),
      };
    });

    submitted.forEach((line, index) => {
      if (!line.lot_number) errors.push(req.t('Line {line}: lot number is required.', { line: index + 1 }));
      const expiryDate = parseDateInput(line.expiry_date);
      if (!expiryDate) {
        errors.push(req.t('Line {line}: valid expiry date required.', { line: index + 1 }));
      }
      if (byId.has(String(line.id)) && line.lot_number && expiryDate) {
        updates.push({
          id: line.id,
          lot_number: line.lot_number.slice(0, 60),
          expiry_date: expiryDate,
          notes: line.notes.slice(0, 5000) || null,
        });
      }
    });

    if (errors.length) {
      return res.status(422).render('manufacturing/production/batches', {
        title: req.t('Batch details'),
        active: 'manufacturing-production',
        breadcrumbs: [
          { label: req.t('Manufacturing') },
          { label: req.t('Production orders'), href: '/manufacturing/production-orders' },
          { label: order.production_no, href: `/manufacturing/production-orders/${order.id}` },
          { label: req.t('Batch details') },
        ],
        order,
        lines: submitted,
        errors,
      });
    }

    await withTransaction(async (conn) => {
      for (const update of updates) {
        await conn.query(
          'UPDATE production_order_lines SET lot_number = ?, expiry_date = ?, notes = ? WHERE id = ? AND production_order_id = ?',
          [update.lot_number, update.expiry_date, update.notes, update.id, order.id],
        );
      }
    });

    req.flash('success', 'Batch details updated.');
    res.redirect(`/manufacturing/production-orders/${order.id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/production-orders/:id(\\d+)/status', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    }
    const target = req.body.status;
    const allowed = {
      planned: ['released', 'cancelled'],
      released: ['in_progress', 'cancelled'],
      in_progress: ['completed', 'cancelled'],
    };
    if (!(allowed[order.status] || []).includes(target)) {
      req.flash('error', 'Cannot change status from {from} to {to}.', {
        from: statusInfo(order.status, req.locale).label,
        to: statusInfo(target, req.locale).label,
      });
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }

    if (target === 'completed') {
      const progressMap = await productionProgress.loadOrderProgress([order.id]);
      const orderProgress = progressMap.get(Number(order.id));
      if (orderProgress && (orderProgress.has_scale_data || orderProgress.closed_lines > 0)) {
        req.flash('error', req.t('This order has scale production records. Close each production line from the progress panel instead.'));
        return res.redirect(`/manufacturing/production-orders/${order.id}`);
      }
      const result = await completeProductionOrder(order.id, req.session.user.id);
      req.flash('success', 'Production completed. {lines} products produced and materials consumed.', {
        lines: result.lines,
      });
    } else {
      await getPool().query('UPDATE production_orders SET status = ? WHERE id = ?', [target, order.id]);
      req.flash('success', 'Production order marked as {status}.', {
        status: statusInfo(target, req.locale).label,
      });
    }
    res.redirect(`/manufacturing/production-orders/${order.id}`);
  } catch (err) {
    if (err.status === 422) {
      req.flash('error', err.message);
      return res.redirect(`/manufacturing/production-orders/${req.params.id}`);
    }
    next(err);
  }
});

router.post('/production-orders/:id(\\d+)/lines/:lineId(\\d+)/close', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    }
    if (!['released', 'in_progress'].includes(order.status)) {
      req.flash('error', req.t('Production lines can only be closed while the order is released or in progress.'));
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }
    const line = await one(
      `SELECT l.*, p.sold_by_weight, p.units_per_pack
         FROM production_order_lines l
         JOIN products p ON p.id = l.product_id
        WHERE l.id = ? AND l.production_order_id = ? LIMIT 1`,
      [req.params.lineId, order.id],
    );
    if (!line) {
      return next(Object.assign(new Error(req.t('Production line not found.')), { status: 404 }));
    }
    if (line.status === 'closed') {
      req.flash('error', req.t('This production line is already closed.'));
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }

    const progressMap = await productionProgress.loadOrderProgress([order.id]);
    const orderProgress = progressMap.get(Number(order.id));
    const lineProgress = orderProgress && orderProgress.lines.find((row) => Number(row.line_id) === Number(line.id));
    const produced = lineProgress ? Number(lineProgress.produced) : 0;
    const unit = lineProgress ? lineProgress.unit : (Number(line.sold_by_weight) === 1 ? 'kg' : 'boxes');

    await query(
      `UPDATE production_order_lines
          SET status = 'closed', closed_at = NOW(), closed_quantity = ?, closed_unit = ?
        WHERE id = ?`,
      [produced, unit, line.id],
    );

    const open = await one(
      "SELECT COUNT(*) AS total FROM production_order_lines WHERE production_order_id = ? AND status = 'open'",
      [order.id],
    );
    if (Number(open.total) === 0) {
      const full = (orderProgress ? orderProgress.lines : []).every((row) => {
        const quantity = Number(row.line_id) === Number(line.id)
          ? produced
          : Number(row.closed_quantity ?? row.produced ?? 0);
        return quantity >= Number(row.planned || 0) - 0.005;
      });
      await query(
        `UPDATE production_orders
            SET status = 'completed', completed_at = NOW(), completion_type = ?
          WHERE id = ?`,
        [full ? 'full' : 'partial', order.id],
      );
      req.flash('success', full
        ? req.t('Production order closed with the planned quantities.')
        : req.t('Production order closed partially with the produced quantities.'));
    } else {
      if (order.status === 'released') {
        await query("UPDATE production_orders SET status = 'in_progress' WHERE id = ?", [order.id]);
      }
      req.flash('success', req.t('Production line closed. The order remains open for the other lines.'));
    }
    return res.redirect(`/manufacturing/production-orders/${order.id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/production-orders/:id(\\d+)/lines/:lineId(\\d+)/reopen', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    }
    if (order.status === 'cancelled') {
      req.flash('error', req.t('Cancelled production orders cannot be reopened.'));
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }
    const line = await one(
      'SELECT id, status FROM production_order_lines WHERE id = ? AND production_order_id = ? LIMIT 1',
      [req.params.lineId, order.id],
    );
    if (!line) {
      return next(Object.assign(new Error(req.t('Production line not found.')), { status: 404 }));
    }
    if (line.status !== 'closed') {
      req.flash('error', req.t('This production line is already open.'));
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }
    await withTransaction(async (conn) => {
      await conn.query(
        `UPDATE production_order_lines
            SET status = 'open', closed_at = NULL, closed_quantity = NULL, closed_unit = NULL
          WHERE id = ?`,
        [line.id],
      );
      if (order.status === 'completed') {
        await conn.query(
          "UPDATE production_orders SET status = 'in_progress', completed_at = NULL, completion_type = NULL WHERE id = ?",
          [order.id],
        );
      }
    });
    req.flash('success', req.t('Production line reopened.'));
    return res.redirect(`/manufacturing/production-orders/${order.id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/production-orders/:id(\\d+)/delete', async (req, res, next) => {
  try {
    const order = await loadProductionOrder(req.params.id);
    if (!order) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Production order') })), { status: 404 }));
    }
    if (!['planned', 'cancelled'].includes(order.status)) {
      req.flash('error', 'Only planned or cancelled production orders can be deleted.');
      return res.redirect(`/manufacturing/production-orders/${order.id}`);
    }
    await getPool().query('DELETE FROM production_orders WHERE id = ?', [order.id]);
    req.flash('success', 'Production order deleted.');
    res.redirect('/manufacturing/production-orders');
  } catch (err) {
    next(err);
  }
});


// ------------------------------------------------------------ production lines
router.get('/production-lines', manageMaterials, async (req, res, next) => {
  try {
    const [lines, thermoformers] = await Promise.all([
      query(
        `SELECT pl.*, m.name AS thermoformer_name, m.full_name AS thermoformer_full_name,
                m.status AS thermoformer_status
           FROM production_lines pl
           LEFT JOIN machines m ON m.id = pl.thermoformer_machine_id
          ORDER BY pl.sort_order, pl.id`,
      ),
      query(
        `SELECT id, name, full_name, serial_number, status
           FROM machines
          WHERE machine_type = 'thermoforming'
          ORDER BY status = 'active' DESC, name`,
      ),
    ]);
    res.render('manufacturing/production-lines/index', {
      title: req.t('Production lines'),
      active: 'manufacturing-production-lines',
      breadcrumbs: [{ label: req.t('Manufacturing') }, { label: req.t('Production lines') }],
      lines,
      thermoformers,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/production-lines', manageMaterials, async (req, res, next) => {
  try {
    const lineIds = arr(req.body.line_id);
    const machineIds = arr(req.body.thermoformer_machine_id);
    const statuses = arr(req.body.line_status);
    const selectedMachines = new Map();
    const errors = [];
    for (let i = 0; i < lineIds.length; i += 1) {
      const lineId = Number.parseInt(lineIds[i], 10);
      if (!lineId) continue;
      const machineId = Number.parseInt(machineIds[i], 10);
      const status = statuses[i] === 'inactive' ? 'inactive' : 'active';
      if (machineId) {
        if (selectedMachines.has(machineId)) {
          errors.push(req.t('The same thermoformer cannot be assigned to both production lines.'));
        } else {
          selectedMachines.set(machineId, lineId);
        }
      }
      const line = await one('SELECT id FROM production_lines WHERE id = ? LIMIT 1', [lineId]);
      if (!line) errors.push(req.t('Production line not found.'));
    }
    const machineList = [...selectedMachines.keys()];
    if (machineList.length) {
      const placeholders = machineList.map(() => '?').join(',');
      const rows = await query(
        `SELECT id FROM machines WHERE id IN (${placeholders}) AND machine_type = 'thermoforming'`,
        machineList,
      );
      if (rows.length !== machineList.length) {
        errors.push(req.t('Select only thermoforming machines for production lines.'));
      }
    }
    if (errors.length) {
      req.flash('error', errors[0]);
      return res.redirect('/manufacturing/production-lines');
    }
    await withTransaction(async (conn) => {
      for (let i = 0; i < lineIds.length; i += 1) {
        const lineId = Number.parseInt(lineIds[i], 10);
        if (!lineId) continue;
        const machineId = Number.parseInt(machineIds[i], 10) || null;
        const status = statuses[i] === 'inactive' ? 'inactive' : 'active';
        await conn.query(
          `UPDATE production_lines
              SET thermoformer_machine_id = ?, status = ?
            WHERE id = ?`,
          [machineId, status, lineId],
        );
      }
    });
    req.flash('success', 'Production lines updated.');
    return res.redirect('/manufacturing/production-lines');
  } catch (err) {
    next(err);
  }
});

// ------------------------------------------------------------ production floor
function floorDate(value) {
  return parseDateInput(value);
}

async function findActiveRunForLine(lineId) {
  return one(
    `SELECT r.*, pl.name AS line_name
       FROM production_line_runs r
       JOIN production_lines pl ON pl.id = r.production_line_id
      WHERE r.production_line_id = ? AND r.status <> 'closed'
      ORDER BY r.id DESC LIMIT 1`,
    [lineId],
  );
}

async function findRunForOrderLine(lineId, orderId) {
  return one(
    `SELECT * FROM production_line_runs
      WHERE production_line_id = ? AND production_order_id = ? AND status <> 'closed'
      ORDER BY id DESC LIMIT 1`,
    [lineId, orderId],
  );
}

async function validateFloorProduct(orderLineId, orderId) {
  return one(
    `SELECT l.*, p.name AS product_name, p.sku, p.unit
       FROM production_order_lines l
       JOIN products p ON p.id = l.product_id
      WHERE l.id = ? AND l.production_order_id = ? LIMIT 1`,
    [orderLineId, orderId],
  );
}

async function validateFloorRawMaterial(orderLine, value, t = (text) => text) {
  const parsed = productionFloor.pair(value);
  if (!parsed) return { error: t('Select a raw material.') };
  const classRow = await one(
    `SELECT mc.*
       FROM bom_items bi
       JOIN material_classes mc ON mc.id = bi.material_class_id
      WHERE bi.bom_id = ? AND mc.id = ? AND mc.status = 'active'
        AND mc.is_bottom_film = 0 AND mc.is_top_film = 0
      LIMIT 1`,
    [orderLine.bom_id, parsed.classId],
  );
  if (!classRow) return { error: t('Select a material class from the selected BOM.') };
  const member = await one(
    `SELECT mcm.*, p.name AS product_name, p.sku, p.unit, p.stock_qty, p.units_per_pack
       FROM material_class_members mcm
       JOIN products p ON p.id = mcm.product_id
      WHERE mcm.class_id = ? AND mcm.product_id = ? AND mcm.status = 'active'
      LIMIT 1`,
    [parsed.classId, parsed.productId],
  );
  if (!member) return { error: t('Select an active member of the material class.') };
  return { classRow, member, parsed };
}

async function validateFloorFilm(side, value, orderLine, t = (text) => text) {
  const parsed = productionFloor.pair(value);
  if (!parsed) {
    return { error: t(side === 'bottom' ? 'Select the bottom film.' : 'Select the top film.') };
  }
  const filmFlag = side === 'bottom' ? 'is_bottom_film' : 'is_top_film';
  const classRow = await one(
    `SELECT mc.*
       FROM bom_items bi
       JOIN material_classes mc ON mc.id = bi.material_class_id
      WHERE bi.bom_id = ? AND mc.id = ? AND mc.status = 'active' AND mc.${filmFlag} = 1
      LIMIT 1`,
    [orderLine.bom_id, parsed.classId],
  );
  if (!classRow) {
    return { error: t(side === 'bottom' ? 'Select a valid bottom film class.' : 'Select a valid top film class.') };
  }
  const member = await one(
    `SELECT mcm.*, p.name AS product_name, p.sku, p.unit, p.stock_qty, p.units_per_pack,
            p.weight_kg, p.track_stock, p.cost_gross_price, p.cost_levy_rate, p.cost_price
       FROM material_class_members mcm
       JOIN products p ON p.id = mcm.product_id
      WHERE mcm.class_id = ? AND mcm.product_id = ? AND mcm.status = 'active'
      LIMIT 1`,
    [parsed.classId, parsed.productId],
  );
  if (!member) {
    return { error: t(side === 'bottom' ? 'Select an active bottom film product.' : 'Select an active top film product.') };
  }
  return { classRow, member, parsed };
}

async function loadFloorRequirement(orderId, materialClassId) {
  if (!materialClassId) return null;
  return one(
    `SELECT id, quantity_required, quantity_consumed
       FROM production_order_requirements
      WHERE production_order_id = ? AND material_class_id = ?
      LIMIT 1`,
    [orderId, materialClassId],
  );
}

function isOverRequirement(requirement, classQuantity) {
  if (!requirement) return false;
  return Number(requirement.quantity_consumed) + Number(classQuantity)
    > Number(requirement.quantity_required) + 0.00005;
}

function floorWeight(value) {
  const weight = Number(value);
  return Number.isFinite(weight) && weight > 0 ? productionFloor.round3(weight) : 0;
}

function filmClassQuantity(materialClass, product, weightKg) {
  const weight = floorWeight(weightKg);
  const unit = String(materialClass && materialClass.unit || '').trim().toLowerCase();
  if (['kg', 'kgs', 'kilogram', 'kilograms'].includes(unit)) return weight;
  const perCoil = Math.max(0, Number(product && product.weight_kg) || 0);
  return perCoil > 0 ? productionFloor.round3(weight / perCoil) : weight;
}

async function floorRedirect(req, orderId) {
  return `/manufacturing/floor?order_id=${orderId}`;
}

router.get('/floor', async (req, res, next) => {
  try {
    const orderId = Number.parseInt(req.query.order_id, 10) || 0;
    const orders = await productionFloor.loadOrderOptions();
    let data = null;
    if (orderId) {
      data = await productionFloor.loadFloorData(orderId);
      if (!data) {
        req.flash('error', 'Production order not found.');
        return res.redirect('/manufacturing/floor');
      }
    }
    res.render('manufacturing/floor/index', {
      title: req.t('Production floor'),
      active: 'manufacturing-floor',
      breadcrumbs: [{ label: req.t('Manufacturing') }, { label: req.t('Production floor') }],
      orders,
      orderId,
      data,
      progressPlaceholder: true,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/floor/lines/:lineId(\\d+)/setup', async (req, res, next) => {
  try {
    const lineId = Number(req.params.lineId);
    const orderId = Number.parseInt(req.body.order_id, 10);
    const line = await one('SELECT * FROM production_lines WHERE id = ? LIMIT 1', [lineId]);
    const order = await one('SELECT * FROM production_orders WHERE id = ? LIMIT 1', [orderId]);
    if (!line || !order) {
      req.flash('error', 'Production line or order not found.');
      return res.redirect('/manufacturing/floor');
    }
    if (!line.thermoformer_machine_id) {
      req.flash('error', 'Assign a fixed thermoformer to this production line before saving setup.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    if (!['released', 'in_progress'].includes(order.status)) {
      req.flash('error', 'Production orders must be released or in progress.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    const active = await findActiveRunForLine(lineId);
    if (active && Number(active.production_order_id) !== orderId) {
      req.flash('error', 'This line is already running another production order. End that run first.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    if (active && active.status !== 'setup') {
      req.flash('error', 'The line setup is locked after the first input. Pause and end the run to change it.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    const orderLine = await validateFloorProduct(Number.parseInt(req.body.production_order_line_id, 10), orderId);
    if (!orderLine) {
      req.flash('error', 'Select a product from the production order.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    const raw = await validateFloorRawMaterial(orderLine, req.body.raw_material, req.t);
    if (raw.error) {
      req.flash('error', raw.error);
      return res.redirect(await floorRedirect(req, orderId));
    }
    const machine1Id = Number.parseInt(req.body.portioning_machine_1_id, 10) || 0;
    const machine2Id = Number.parseInt(req.body.portioning_machine_2_id, 10) || 0;
    if (!machine1Id) {
      req.flash('error', 'Select at least one portioning machine for the line.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    if (machine1Id && machine2Id && machine1Id === machine2Id) {
      req.flash('error', 'The two portioning machines must be different.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    const machineIds = [machine1Id, machine2Id].filter(Boolean);
    const machinePlaceholders = machineIds.map(() => '?').join(',');
    const machineRows = await query(
      `SELECT id FROM machines
        WHERE id IN (${machinePlaceholders}) AND machine_type = 'portioning' AND status = 'active'`,
      machineIds,
    );
    if (machineRows.length !== machineIds.length) {
      req.flash('error', 'Select active portioning machines.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    const conflict = await one(
      `SELECT r.id
         FROM production_line_runs r
        WHERE r.status <> 'closed' AND r.production_line_id <> ?
          AND (r.portioning_machine_1_id IN (${machinePlaceholders})
               OR r.portioning_machine_2_id IN (${machinePlaceholders}))
        LIMIT 1`,
      [lineId, ...machineIds, ...machineIds],
    );
    if (conflict) {
      req.flash('error', 'One of these portioning machines is assigned to the other line.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    const bottom = await validateFloorFilm('bottom', req.body.bottom_film, orderLine, req.t);
    const top = await validateFloorFilm('top', req.body.top_film, orderLine, req.t);
    if (bottom.error || top.error) {
      req.flash('error', bottom.error || top.error);
      return res.redirect(await floorRedirect(req, orderId));
    }
    if (active) {
      const loaded = await one(
        `SELECT id, side FROM production_line_films
          WHERE run_id = ? AND removed_at IS NULL AND loaded_at IS NOT NULL LIMIT 1`,
        [active.id],
      );
      if (loaded) {
        req.flash('error', 'Remove the loaded film coil before changing the film setup.');
        return res.redirect(await floorRedirect(req, orderId));
      }
    }

    await withTransaction(async (conn) => {
      let runId = active ? active.id : null;
      if (runId) {
        await conn.query(
          `UPDATE production_line_runs
              SET production_order_line_id = ?, raw_material_class_id = ?,
                  raw_material_product_id = ?, raw_lot_number = ?, raw_expiry_date = ?,
                  portioning_machine_1_id = ?, portioning_machine_2_id = ?
            WHERE id = ?`,
          [
            orderLine.id,
            raw.parsed.classId,
            raw.parsed.productId,
            String(req.body.raw_lot_number || '').trim().slice(0, 60) || null,
            floorDate(req.body.raw_expiry_date),
            machine1Id,
            machine2Id || null,
            runId,
          ],
        );
      } else {
        const [result] = await conn.query(
          `INSERT INTO production_line_runs
             (production_line_id, production_order_id, production_order_line_id, status,
              raw_material_class_id, raw_material_product_id, raw_lot_number, raw_expiry_date,
              portioning_machine_1_id, portioning_machine_2_id, created_by)
           VALUES (?, ?, ?, 'setup', ?, ?, ?, ?, ?, ?, ?)`,
          [
            lineId,
            orderId,
            orderLine.id,
            raw.parsed.classId,
            raw.parsed.productId,
            String(req.body.raw_lot_number || '').trim().slice(0, 60) || null,
            floorDate(req.body.raw_expiry_date),
            machine1Id,
            machine2Id || null,
            req.session.user.id,
          ],
        );
        runId = result.insertId;
      }
      for (const [side, film] of [['bottom', bottom], ['top', top]]) {
        const [existingRows] = await conn.query(
          `SELECT id FROM production_line_films
            WHERE run_id = ? AND side = ? AND removed_at IS NULL LIMIT 1`,
          [runId, side],
        );
        const existing = existingRows[0] || null;
        const defaultWeight = Number(film.member.weight_kg) > 0
          ? Number(film.member.weight_kg)
          : (Number(film.classRow.coil_quantity) || 0);
        if (existing) {
          await conn.query(
            `UPDATE production_line_films
                SET material_class_id = ?, product_id = ?, coil_quantity = ?, coil_weight_kg = ?,
                    lot_number = ?, expiry_date = ?, returned_quantity = NULL
              WHERE id = ?`,
            [
              film.parsed.classId,
              film.parsed.productId,
              film.classRow.coil_quantity,
              defaultWeight,
              String(req.body[`${side}_lot_number`] || '').trim().slice(0, 60) || null,
              floorDate(req.body[`${side}_expiry_date`]),
              existing.id,
            ],
          );
        } else {
          await conn.query(
            `INSERT INTO production_line_films
               (run_id, side, material_class_id, product_id, coil_quantity, coil_weight_kg,
                lot_number, expiry_date, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              runId,
              side,
              film.parsed.classId,
              film.parsed.productId,
              film.classRow.coil_quantity,
              defaultWeight,
              String(req.body[`${side}_lot_number`] || '').trim().slice(0, 60) || null,
              floorDate(req.body[`${side}_expiry_date`]),
              req.session.user.id,
            ],
          );
        }
      }
    });
    req.flash('success', 'Line setup saved.');
    return res.redirect(await floorRedirect(req, orderId));
  } catch (err) {
    next(err);
  }
});

router.post('/floor/lines/:lineId(\\d+)/input', async (req, res, next) => {
  try {
    const lineId = Number(req.params.lineId);
    const orderId = Number.parseInt(req.body.order_id, 10);
    const run = await findRunForOrderLine(lineId, orderId);
    if (!run) {
      req.flash('error', 'Save the line setup before adding material.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    if (!['setup', 'running'].includes(run.status)) {
      req.flash('error', 'Resume the line before adding material.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    const type = String(req.body.input_type || 'raw_material');
    if (type === 'raw_material') {
      const member = await one(
        `SELECT mcm.*, p.name, p.sku, p.unit, p.stock_qty, p.units_per_pack,
                p.weight_kg, p.track_stock, p.cost_gross_price, p.cost_levy_rate, p.cost_price
           FROM material_class_members mcm
           JOIN products p ON p.id = mcm.product_id
          WHERE mcm.class_id = ? AND mcm.product_id = ? LIMIT 1`,
        [run.raw_material_class_id, run.raw_material_product_id],
      );
      if (!member) {
        req.flash('error', 'The selected raw material is no longer available.');
        return res.redirect(await floorRedirect(req, orderId));
      }
      const mode = ['unit', 'two', 'pack'].includes(String(req.body.quantity_mode))
        ? String(req.body.quantity_mode)
        : 'unit';
      const packUnits = Number(member.units_per_pack) || 0;
      if (mode === 'pack' && packUnits <= 0) {
        req.flash('error', 'This raw material does not have a pack size configured.');
        return res.redirect(await floorRedirect(req, orderId));
      }
      const quantity = mode === 'pack' ? packUnits : (mode === 'two' ? 2 : 1);
      const conversionFactor = Number(member.conversion_factor) || 1;
      const classQuantity = materials.round4(quantity * conversionFactor);
      const lot = String(req.body.lot_number || '').trim().slice(0, 60) || run.raw_lot_number || null;
      const expiry = floorDate(req.body.expiry_date) || run.raw_expiry_date;
      const requirement = await loadFloorRequirement(orderId, run.raw_material_class_id);
      const overRequirement = isOverRequirement(requirement, classQuantity);
      await withTransaction(async (conn) => {
        const [inserted] = await conn.query(
          `INSERT INTO production_line_inputs
             (run_id, production_line_id, input_type, product_id, material_class_id,
              requirement_id, quantity, unit, stock_quantity, pack_units, conversion_factor,
              class_quantity, unit_cost, lot_number, expiry_date, created_by)
           VALUES (?, ?, 'raw_material', ?, ?, ?, ?, ?, 0, ?, ?, ?, 0, ?, ?, ?)`,
          [
            run.id,
            lineId,
            member.product_id,
            run.raw_material_class_id,
            requirement ? requirement.id : null,
            quantity,
            member.unit || 'unit',
            packUnits || null,
            conversionFactor,
            classQuantity,
            lot,
            expiry || null,
            req.session.user.id,
          ],
        );
        const movement = await productionStock.postStockMovement(conn, {
          productId: member.product_id,
          quantity: -quantity,
          movementType: 'production_input',
          referenceType: 'production_line_run',
          referenceId: run.id,
          notes: `Raw material input for run ${run.id}`,
          userId: req.session.user.id,
          t: req.t,
        });
        const unitCost = movement.unitCost || materials.memberUnitCost(member);
        await conn.query(
          `UPDATE production_line_inputs
              SET stock_quantity = ?, unit_cost = ?, stock_posted = ?, stock_movement_id = ?
            WHERE id = ?`,
          [
            movement.movementId ? -quantity : 0,
            unitCost,
            1,
            movement.movementId || null,
            inserted.insertId,
          ],
        );
        await productionStock.recordConsumption(conn, {
          productionOrderId: orderId,
          requirementId: requirement ? requirement.id : null,
          productId: member.product_id,
          stockQuantity: quantity,
          classQuantity,
          conversionFactor,
          unitCost,
        });
        if (lot || expiry) {
          await conn.query(
            'UPDATE production_line_runs SET raw_lot_number = ?, raw_expiry_date = ? WHERE id = ?',
            [lot, expiry || null, run.id],
          );
        }
        await conn.query(
          `UPDATE production_line_runs
              SET status = 'running', started_at = COALESCE(started_at, NOW())
            WHERE id = ?`,
          [run.id],
        );
        await conn.query(
          "UPDATE production_orders SET status = 'in_progress' WHERE id = ? AND status = 'released'",
          [orderId],
        );
      });
      if (overRequirement) {
        req.flash(
          'warning',
          'Raw material recorded. This input exceeds the BOM requirement; completion will not deduct it again.',
        );
      } else {
        req.flash('success', 'Raw material input recorded.');
      }
      return res.redirect(await floorRedirect(req, orderId));
    }

    if (['film_bottom', 'film_top'].includes(type)) {
      const side = type === 'film_bottom' ? 'bottom' : 'top';
      const film = await one(
        `SELECT * FROM production_line_films
          WHERE run_id = ? AND side = ? AND removed_at IS NULL
          ORDER BY id DESC LIMIT 1`,
        [run.id, side],
      );
      if (!film) {
        req.flash(
          'error',
          req.t(side === 'bottom'
            ? 'Select the bottom film in the line setup first.'
            : 'Select the top film in the line setup first.'),
        );
        return res.redirect(await floorRedirect(req, orderId));
      }
      if (film.loaded_at) {
        req.flash(
          'error',
          req.t(side === 'bottom'
            ? 'The bottom film coil is already loaded.'
            : 'The top film coil is already loaded.'),
        );
        return res.redirect(await floorRedirect(req, orderId));
      }
      const product = await one('SELECT * FROM products WHERE id = ? LIMIT 1', [film.product_id]);
      const materialClass = await one('SELECT * FROM material_classes WHERE id = ? LIMIT 1', [film.material_class_id]);
      if (!product || !materialClass) {
        req.flash('error', req.t('The selected film product is no longer available.'));
        return res.redirect(await floorRedirect(req, orderId));
      }
      const unitWeight = floorWeight(product.weight_kg)
        || floorWeight(film.coil_weight_kg)
        || floorWeight(film.coil_quantity);
      const requestedUnits = floorWeight(req.body.coil_units);
      const weightKg = requestedUnits > 0 && unitWeight > 0
        ? floorWeight(requestedUnits * unitWeight)
        : (floorWeight(req.body.coil_weight_kg) || unitWeight);
      if (weightKg <= 0) {
        req.flash('error', req.t('Enter the weight of the film coil in kilograms.'));
        return res.redirect(await floorRedirect(req, orderId));
      }
      const stockUnits = productionStock.filmStockUnits(product, weightKg);
      const classQuantity = filmClassQuantity(materialClass, product, weightKg);
      const requirement = await loadFloorRequirement(orderId, film.material_class_id);
      const overRequirement = isOverRequirement(requirement, classQuantity);
      const lot = String(req.body.lot_number || '').trim().slice(0, 60) || film.lot_number || null;
      const expiry = floorDate(req.body.expiry_date) || film.expiry_date;
      await withTransaction(async (conn) => {
        const [inserted] = await conn.query(
          `INSERT INTO production_line_inputs
             (run_id, production_line_id, input_type, product_id, material_class_id,
              film_id, quantity, unit, stock_quantity, class_quantity, unit_cost,
              lot_number, expiry_date, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'kg', 0, ?, 0, ?, ?, ?)`,
          [
            run.id,
            lineId,
            type,
            film.product_id,
            film.material_class_id,
            film.id,
            weightKg,
            classQuantity,
            lot,
            expiry || null,
            req.session.user.id,
          ],
        );
        const movement = await productionStock.postStockMovement(conn, {
          productId: film.product_id,
          quantity: -stockUnits,
          movementType: 'production_input',
          referenceType: 'production_line_run',
          referenceId: run.id,
          notes: `Film coil loaded for run ${run.id}`,
          userId: req.session.user.id,
          t: req.t,
        });
        const unitCost = movement.unitCost || materials.memberUnitCost(product);
        await conn.query(
          `UPDATE production_line_inputs
              SET stock_quantity = ?, unit_cost = ?, stock_posted = ?, stock_movement_id = ?
            WHERE id = ?`,
          [
            movement.movementId ? -stockUnits : 0,
            unitCost,
            1,
            movement.movementId || null,
            inserted.insertId,
          ],
        );
        await productionStock.recordConsumption(conn, {
          productionOrderId: orderId,
          requirementId: requirement ? requirement.id : null,
          productId: film.product_id,
          stockQuantity: stockUnits,
          classQuantity,
          conversionFactor: 1,
          unitCost,
        });
        await conn.query(
          `UPDATE production_line_films
              SET coil_weight_kg = ?, loaded_at = NOW(), returned_quantity = NULL,
                  lot_number = ?, expiry_date = ?
            WHERE id = ?`,
          [weightKg, lot, expiry || null, film.id],
        );
        await conn.query(
          `UPDATE production_line_runs
              SET status = 'running', started_at = COALESCE(started_at, NOW())
            WHERE id = ?`,
          [run.id],
        );
        await conn.query(
          "UPDATE production_orders SET status = 'in_progress' WHERE id = ? AND status = 'released'",
          [orderId],
        );
      });
      if (overRequirement) {
        req.flash(
          'warning',
          'Film coil loaded. This input exceeds the BOM requirement; completion will not deduct it again.',
        );
      } else {
        req.flash('success', req.t(side === 'bottom' ? 'Bottom film coil loaded.' : 'Top film coil loaded.'));
      }
      return res.redirect(await floorRedirect(req, orderId));
    }

    req.flash('error', 'Unknown input type.');
    return res.redirect(await floorRedirect(req, orderId));
  } catch (err) {
    if (err.status === 422) {
      req.flash('error', err.message);
      return res.redirect(await floorRedirect(req, Number.parseInt(req.body.order_id, 10) || 0));
    }
    next(err);
  }
});

router.post('/floor/lines/:lineId(\\d+)/film-return', async (req, res, next) => {
  try {
    const lineId = Number(req.params.lineId);
    const orderId = Number.parseInt(req.body.order_id, 10);
    const side = req.body.side === 'top' ? 'top' : 'bottom';
    const run = await findRunForOrderLine(lineId, orderId);
    if (!run) return res.redirect(await floorRedirect(req, orderId));
    if (run.status === 'closed') {
      req.flash('error', 'The line run is closed. Film coils can no longer be returned.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    const film = await one(
      `SELECT * FROM production_line_films
        WHERE run_id = ? AND side = ? AND removed_at IS NULL AND loaded_at IS NOT NULL
        ORDER BY id DESC LIMIT 1`,
      [run.id, side],
    );
    if (!film) {
      req.flash('error', 'No loaded film coil was found.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    const product = await one('SELECT * FROM products WHERE id = ? LIMIT 1', [film.product_id]);
    const materialClass = await one('SELECT * FROM material_classes WHERE id = ? LIMIT 1', [film.material_class_id]);
    if (!product || !materialClass) {
      req.flash('error', req.t('The selected film product is no longer available.'));
      return res.redirect(await floorRedirect(req, orderId));
    }
    const unitWeight = floorWeight(product.weight_kg)
      || floorWeight(film.coil_weight_kg)
      || floorWeight(film.coil_quantity);
    const maxWeight = floorWeight(film.coil_weight_kg) || unitWeight;
    const hasCoilUnits = req.body.returned_coils !== undefined
      && String(req.body.returned_coils).trim() !== '';
    const returned = hasCoilUnits
      ? (unitWeight > 0
        ? Math.min(maxWeight, floorWeight(toNumber(req.body.returned_coils, 0) * unitWeight))
        : Math.min(maxWeight, Math.max(toNumber(req.body.returned_coils, 0), 0)))
      : Math.min(Math.max(toNumber(req.body.returned_quantity, 0), 0), maxWeight);
    const stockUnits = productionStock.filmStockUnits(product, returned);
    const classQuantity = filmClassQuantity(materialClass, product, returned);
    const requirement = await loadFloorRequirement(orderId, film.material_class_id);
    const loadedInput = await one(
      `SELECT id, stock_posted FROM production_line_inputs
        WHERE film_id = ? AND input_type IN ('film_bottom', 'film_top')
        ORDER BY id DESC LIMIT 1`,
      [film.id],
    );
    const loadPosted = loadedInput && Number(loadedInput.stock_posted) === 1;
    await withTransaction(async (conn) => {
      const [inserted] = await conn.query(
        `INSERT INTO production_line_inputs
           (run_id, production_line_id, input_type, product_id, material_class_id,
            film_id, quantity, unit, stock_quantity, class_quantity, unit_cost, notes, created_by)
         VALUES (?, ?, 'film_return', ?, ?, ?, ?, 'kg', 0, ?, 0, ?, ?)`,
        [
          run.id,
          lineId,
          film.product_id,
          film.material_class_id,
          film.id,
          returned,
          classQuantity,
          loadPosted
            ? 'Film coil removed from line'
            : 'Film coil removed from line (legacy load, stock was not posted)',
          req.session.user.id,
        ],
      );
      if (loadPosted) {
        const movement = await productionStock.postStockMovement(conn, {
          productId: film.product_id,
          quantity: stockUnits,
          movementType: 'production_return',
          referenceType: 'production_line_run',
          referenceId: run.id,
          notes: `Film return from run ${run.id}`,
          userId: req.session.user.id,
          t: req.t,
        });
        const unitCost = movement.unitCost || materials.memberUnitCost(product);
        await conn.query(
          `UPDATE production_line_inputs
              SET stock_quantity = ?, unit_cost = ?, stock_posted = ?, stock_movement_id = ?
            WHERE id = ?`,
          [
            movement.movementId ? stockUnits : 0,
            unitCost,
            1,
            movement.movementId || null,
            inserted.insertId,
          ],
        );
        await productionStock.recordConsumption(conn, {
          productionOrderId: orderId,
          requirementId: requirement ? requirement.id : null,
          productId: film.product_id,
          stockQuantity: -stockUnits,
          classQuantity: -classQuantity,
          conversionFactor: 1,
          unitCost,
        });
      }
      await conn.query(
        'UPDATE production_line_films SET loaded_at = NULL, removed_at = NULL, returned_quantity = ? WHERE id = ?',
        [returned, film.id],
      );
    });
    req.flash('success', 'Film coil removed. Returned quantity recorded.');
    return res.redirect(await floorRedirect(req, orderId));
  } catch (err) {
    if (err.status === 422) {
      req.flash('error', err.message);
      return res.redirect(await floorRedirect(req, orderId));
    }
    next(err);
  }
});

router.post('/floor/lines/:lineId(\\d+)/undo', async (req, res, next) => {
  try {
    const lineId = Number(req.params.lineId);
    const orderId = Number.parseInt(req.body.order_id, 10);
    const run = await findRunForOrderLine(lineId, orderId);
    if (!run) return res.redirect(await floorRedirect(req, orderId));
    if (run.status === 'closed') {
      req.flash('error', 'The line run is closed. Inputs can no longer be reversed.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    const last = await one(
      `SELECT i.* FROM production_line_inputs i
        WHERE i.run_id = ? AND i.input_type = 'raw_material'
          AND NOT EXISTS (
            SELECT 1 FROM production_line_inputs x WHERE x.reverses_input_id = i.id
          )
        ORDER BY i.id DESC LIMIT 1`,
      [run.id],
    );
    if (!last) {
      req.flash('error', 'There is no raw material input to undo.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    await withTransaction(async (conn) => {
      const [inserted] = await conn.query(
        `INSERT INTO production_line_inputs
           (run_id, production_line_id, input_type, product_id, material_class_id,
            requirement_id, reverses_input_id, quantity, unit, stock_quantity, pack_units,
            conversion_factor, class_quantity, unit_cost, lot_number, expiry_date, notes, created_by)
         VALUES (?, ?, 'adjustment', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          run.id,
          lineId,
          last.product_id,
          last.material_class_id,
          last.requirement_id,
          last.id,
          -Number(last.quantity),
          last.unit,
          last.pack_units,
          last.conversion_factor,
          -Number(last.class_quantity || 0),
          last.unit_cost,
          last.lot_number,
          last.expiry_date,
          'Reversal of line input',
          req.session.user.id,
        ],
      );
      if (Number(last.stock_posted) === 1) {
        const stockDelta = -Number(last.stock_quantity || 0);
        const movement = Math.abs(stockDelta) >= 0.00005
          ? await productionStock.postStockMovement(conn, {
            productId: last.product_id,
            quantity: stockDelta,
            movementType: 'production_return',
            referenceType: 'production_line_run',
            referenceId: run.id,
            notes: `Reversal of line input ${last.id}`,
            userId: req.session.user.id,
            t: req.t,
          })
          : null;
        await productionStock.recordConsumption(conn, {
          productionOrderId: orderId,
          requirementId: last.requirement_id,
          productId: last.product_id,
          stockQuantity: Number(last.stock_quantity || 0),
          classQuantity: -Number(last.class_quantity || 0),
          conversionFactor: last.conversion_factor,
          unitCost: last.unit_cost,
        });
        await conn.query(
          `UPDATE production_line_inputs
              SET stock_quantity = ?, stock_posted = 1, stock_movement_id = ?
            WHERE id = ?`,
          [stockDelta, movement && movement.movementId ? movement.movementId : null, inserted.insertId],
        );
      }
    });
    req.flash('success', 'Last raw material input reversed.');
    return res.redirect(await floorRedirect(req, orderId));
  } catch (err) {
    if (err.status === 422) {
      req.flash('error', err.message);
      return res.redirect(await floorRedirect(req, orderId));
    }
    next(err);
  }
});

router.post('/floor/lines/:lineId(\\d+)/status', async (req, res, next) => {
  try {
    const lineId = Number(req.params.lineId);
    const orderId = Number.parseInt(req.body.order_id, 10);
    const target = String(req.body.target || '');
    const run = await findRunForOrderLine(lineId, orderId);
    if (!run) return res.redirect(await floorRedirect(req, orderId));
    if (target === 'pause' && ['setup', 'running'].includes(run.status)) {
      await getPool().query("UPDATE production_line_runs SET status = 'paused', paused_at = NOW() WHERE id = ?", [run.id]);
    } else if (target === 'resume' && run.status === 'paused') {
      await getPool().query("UPDATE production_line_runs SET status = 'running', paused_at = NULL WHERE id = ?", [run.id]);
    } else if (target === 'end' && run.status !== 'closed') {
      const loaded = await one(
        `SELECT side FROM production_line_films
          WHERE run_id = ? AND removed_at IS NULL AND loaded_at IS NOT NULL
          ORDER BY id DESC LIMIT 1`,
        [run.id],
      );
      if (loaded) {
        req.flash(
          'error',
          req.t(loaded.side === 'bottom'
            ? 'Remove and return the loaded bottom film coil before ending the run.'
            : 'Remove and return the loaded top film coil before ending the run.'),
        );
        return res.redirect(await floorRedirect(req, orderId));
      }
      await getPool().query("UPDATE production_line_runs SET status = 'closed', ended_at = NOW() WHERE id = ?", [run.id]);
    } else {
      req.flash('error', 'That line status change is not allowed.');
      return res.redirect(await floorRedirect(req, orderId));
    }
    req.flash('success', 'Line status updated.');
    return res.redirect(await floorRedirect(req, orderId));
  } catch (err) {
    next(err);
  }
});

// ------------------------------------------------------------------ machines
router.get('/machines', async (req, res, next) => {
  try {
    const search = String(req.query.q || '').trim();
    const status = ['active', 'inactive'].includes(String(req.query.status || ''))
      ? String(req.query.status)
      : '';
    const type = MACHINE_TYPES.some((item) => item.value === req.query.type)
      ? String(req.query.type)
      : '';
    const where = [];
    const params = [];
    if (search) {
      where.push('(name LIKE ? OR full_name LIKE ? OR serial_number LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (status) {
      where.push('status = ?');
      params.push(status);
    }
    if (type) {
      where.push('machine_type = ?');
      params.push(type);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = await query(
      `SELECT * FROM machines ${whereSql}
        ORDER BY status = 'active' DESC, name ASC`,
      params,
    );
    const counts = await one(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(status = 'active'), 0) AS active,
              COALESCE(SUM(status = 'inactive'), 0) AS inactive
         FROM machines`,
    );

    res.render('manufacturing/machines/index', {
      title: req.t('Machines'),
      active: 'manufacturing-machines',
      breadcrumbs: [{ label: req.t('Manufacturing') }, { label: req.t('Machines') }],
      rows,
      search,
      statusFilter: status,
      typeFilter: type,
      counts: {
        total: Number(counts.total || 0),
        active: Number(counts.active || 0),
        inactive: Number(counts.inactive || 0),
      },
      machineTypes: MACHINE_TYPES.map((item) => ({ value: item.value, label: req.t(item.label) })),
      machineTypeLabel: (value) => machineTypeLabel(value, req.t),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/machines/new', manageMaterials, (req, res) => {
  renderMachineForm(req, res, { row: machineDefaults(), mode: 'create' });
});

router.post('/machines', manageMaterials, async (req, res, next) => {
  try {
    const values = machineFormValues(req.body);
    const errors = await validateMachine(values, req.t);
    if (Object.keys(errors).length) {
      return renderMachineForm(req, res, { row: values, errors, mode: 'create', status: 422 });
    }
    const [result] = await getPool().query(
      `INSERT INTO machines (name, full_name, serial_number, machine_type, status)
       VALUES (?, ?, ?, ?, ?)`,
      [values.name, values.full_name, values.serial_number, values.machine_type, values.status],
    );
    req.flash('success', 'Machine created.');
    return res.redirect(`/manufacturing/machines/${result.insertId}/edit`);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'A machine with this short name already exists.');
      return res.redirect('/manufacturing/machines/new');
    }
    next(err);
  }
});

router.get('/machines/:id(\\d+)/edit', manageMaterials, async (req, res, next) => {
  try {
    const row = await one('SELECT * FROM machines WHERE id = ? LIMIT 1', [req.params.id]);
    if (!row) return next(Object.assign(new Error(req.t('Machine not found.')), { status: 404 }));
    return renderMachineForm(req, res, { row, mode: 'edit' });
  } catch (err) {
    next(err);
  }
});

router.post('/machines/:id(\\d+)', manageMaterials, async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM machines WHERE id = ? LIMIT 1', [req.params.id]);
    if (!existing) return next(Object.assign(new Error(req.t('Machine not found.')), { status: 404 }));
    const values = machineFormValues(req.body);
    const errors = await validateMachine(values, req.t, existing.id);
    if (Object.keys(errors).length) {
      return renderMachineForm(req, res, {
        row: { ...existing, ...values },
        errors,
        mode: 'edit',
        status: 422,
      });
    }
    await getPool().query(
      `UPDATE machines
          SET name = ?, full_name = ?, serial_number = ?, machine_type = ?, status = ?
        WHERE id = ?`,
      [values.name, values.full_name, values.serial_number, values.machine_type, values.status, existing.id],
    );
    req.flash('success', 'Machine updated.');
    return res.redirect('/manufacturing/machines');
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'A machine with this short name already exists.');
      return res.redirect(`/manufacturing/machines/${req.params.id}/edit`);
    }
    next(err);
  }
});

router.post('/machines/:id(\\d+)/status', manageMaterials, async (req, res, next) => {
  try {
    const row = await one('SELECT * FROM machines WHERE id = ? LIMIT 1', [req.params.id]);
    if (!row) return next(Object.assign(new Error(req.t('Machine not found.')), { status: 404 }));
    const status = row.status === 'active' ? 'inactive' : 'active';
    await getPool().query('UPDATE machines SET status = ? WHERE id = ?', [status, row.id]);
    req.flash('success', 'Machine marked as {status}.', {
      status: status === 'active' ? req.t('Active') : req.t('Inactive'),
    });
    return res.redirect('/manufacturing/machines');
  } catch (err) {
    next(err);
  }
});

// ------------------------------------------------------------- scale records
router.get('/scale-records', async (req, res, next) => {
  try {
    const filters = scaleRecordFilters(req.query);
    const { where, params, lot, product, label, range, duplicates, unmatched } = filters;
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [statsRow, uniqueRow] = await Promise.all([
      one(
        `${SCALE_STATS_SELECT}
          ${whereSql}`,
        params,
      ),
      loadScaleUniqueStats(whereSql, params),
    ]);

    const total = Number(statsRow.items || 0);
    const inRange = Number(statsRow.in_range || 0);
    const outOfRange = Number(statsRow.out_of_range || 0);
    const unknownRange = Number(statsRow.unknown_range || 0);
    const stats = {
      items: Number(uniqueRow && uniqueRow.items) || 0,
      totalRealWeight: Number(uniqueRow && uniqueRow.total_real_weight) || 0,
      totalPrintedWeight: Number(uniqueRow && uniqueRow.total_printed_weight) || 0,
      totalPrintedPrice: Number(uniqueRow && uniqueRow.total_printed_price) || 0,
      averageWeight: Number(uniqueRow && uniqueRow.average_weight) || 0,
      minWeight: Number(uniqueRow && uniqueRow.min_weight) || 0,
      maxWeight: Number(uniqueRow && uniqueRow.max_weight) || 0,
      labels: Number(statsRow.labels || 0),
      boxes: Number(statsRow.boxes || 0),
      pallets: Number(statsRow.pallets || 0),
      inRange,
      outOfRange,
      unknownRange,
      duplicates: Number(statsRow.duplicates || 0),
      unmatched: Number(statsRow.unmatched || 0),
      inRangePct: total ? (inRange / total) * 100 : 0,
      outOfRangePct: total ? (outOfRange / total) * 100 : 0,
      unknownPct: total ? (unknownRange / total) * 100 : 0,
    };

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const perPage = 50;
    const pag = pagination(total, page, perPage);
    const [rows, syncState, ingestState, monitorState, syncSummary] = await Promise.all([
      query(
        `SELECT sr.*, p.name AS product_name, p.sku AS product_sku, p.unit AS product_unit,
                p.old_id AS product_old_id
           FROM scale_records sr
           LEFT JOIN products p ON p.id = sr.product_id
           ${whereSql}
          ORDER BY sr.duplicate_label DESC, sr.weighed_at DESC, sr.id DESC
          LIMIT ? OFFSET ?`,
        [...params, perPage, (pag.page - 1) * perPage],
      ),
      one('SELECT * FROM scale_sync_state WHERE id = 1'),
      one('SELECT * FROM scale_ingest_state WHERE id = 1'),
      one('SELECT * FROM scale_monitor_state WHERE id = 1'),
      one(`SELECT COUNT(*) AS total,
                  COALESCE(SUM(duplicate_label = 1), 0) AS duplicates,
                  COALESCE(SUM(product_id IS NULL), 0) AS unmatched
             FROM scale_records`),
    ]);

    res.render('manufacturing/scale-records/index', {
      title: req.t('Scale records'),
      active: 'manufacturing-scale-records',
      breadcrumbs: [{ label: req.t('Manufacturing') }, { label: req.t('Scale records') }],
      rows,
      pagination: pag,
      stats,
      syncState,
      ingestState,
      monitorState,
      syncSummary,
      scaleConfig: {
        enabled: config.scale.enabled,
        ingestEnabled: config.scale.ingestEnabled,
        database: config.scale.database,
        table: config.scale.table,
        startAt: config.scale.startAt,
      },
      canManageScale: Boolean(req.session.user && ['admin', 'manager'].includes(req.session.user.role)),
      autoPostStock: String((res.locals.settings || {}).scale_auto_post_stock) === '1',
      lot,
      productFilter: product,
      labelFilter: label,
      rangeFilter: range,
      duplicatesFilter: duplicates,
      unmatchedFilter: unmatched,
      fromValue: dateTimeInputValue(req.query.from, false),
      toValue: dateTimeInputValue(req.query.to, true),
      hasFilters: Boolean(lot || product || label || range || duplicates || unmatched || req.query.from || req.query.to),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/scale-records/sync', manageMaterials, async (req, res, next) => {
  try {
    const result = config.scale.ingestEnabled
      ? await runScaleIngest({ trigger: 'manual', maxBatches: config.scale.ingestMaxBatches })
      : await runScaleSync({ trigger: 'manual', maxBatches: config.scale.maxBatches });
    if (result.error) {
      req.flash('error', req.t('Scale sync failed: {message}', { message: result.error }));
    } else if (result.skipped) {
      req.flash('info', req.t('Scale sync is already running.'));
    } else {
      req.flash('success', req.t('Scale sync completed: {count} rows processed.', { count: result.rows }));
      if (result.stockPosted) {
        req.flash('info', req.t('{count} scale records posted to stock.', { count: result.stockPosted }));
      }
    }
    res.redirect('/manufacturing/scale-records');
  } catch (err) {
    next(err);
  }
});

router.post('/scale-records/stock-setting', manageMaterials, async (req, res, next) => {
  try {
    const enabled = String(req.body.scale_auto_post_stock || '0') === '1';
    if (enabled) {
      const since = await scalar('SELECT NOW()');
      await updateSettings({ scale_auto_post_stock: '1', scale_auto_post_since: since });
    } else {
      await updateSettings({ scale_auto_post_stock: '0', scale_auto_post_since: '' });
    }
    req.flash(
      'success',
      enabled
        ? req.t('Automatic stock update enabled.')
        : req.t('Automatic stock update disabled.'),
    );
    res.redirect('/manufacturing/scale-records');
  } catch (err) {
    next(err);
  }
});

router.post('/scale-records/:id(\\d+)/post-stock', manageMaterials, async (req, res, next) => {
  try {
    const result = await postScaleRecordStock(req.params.id, { userId: req.session.user.id });
    if (result.posted) {
      req.flash('success', req.t('Stock updated: {qty} {unit} of {product}.', {
        qty: Math.round(Number(result.quantity) * 1000) / 1000,
        unit: result.product.unit || '',
        product: result.product.name,
      }));
    } else {
      const messages = {
        'already-posted': 'This scale record was already posted to stock.',
        'unmatched': 'This scale record is not linked to a product.',
        'out-of-range': 'Out-of-range records are not posted to stock.',
        'range-unknown': 'This record has no weighing range, so it is not posted to stock.',
        'duplicate-label': 'Another scale record with the same label was already posted to stock.',
        'not-tracked': 'The linked product does not track stock.',
        'zero-weight': 'This scale record has no weight to post.',
        'not-found': 'Scale record not found.',
      };
      req.flash(result.reason === 'already-posted' ? 'info' : 'error', req.t(messages[result.reason] || 'This record could not be posted to stock.'));
    }
    return res.redirect(`/manufacturing/scale-records/${req.params.id}`);
  } catch (err) {
    next(err);
  }
});

router.get('/scale-records/:id(\\d+)', async (req, res, next) => {
  try {
    const row = await one(
      `SELECT sr.*, p.name AS product_name, p.sku AS product_sku, p.unit AS product_unit,
              p.old_id AS product_old_id
         FROM scale_records sr
         LEFT JOIN products p ON p.id = sr.product_id
        WHERE sr.id = ? LIMIT 1`,
      [req.params.id],
    );
    if (!row) {
      return next(Object.assign(new Error(req.t('Scale record not found.')), { status: 404 }));
    }
    const hasLabel = row.label_id && row.label_id !== '0';
    const duplicates = hasLabel
      ? await query(
        `SELECT sr.id, sr.legacy_id, sr.weighed_at, sr.product_id, sr.label_id, sr.box_id, sr.pallet_id,
                sr.in_range, sr.real_weight, sr.printed_price, sr.stock_posted_at, sr.stock_quantity,
                p.name AS product_name, p.sku AS product_sku
           FROM scale_records sr
           LEFT JOIN products p ON p.id = sr.product_id
          WHERE sr.label_id = ?
          ORDER BY sr.weighed_at ASC, sr.id ASC`,
        [row.label_id],
      )
      : [];
    res.render('manufacturing/scale-records/show', {
      title: req.t('Scale record {id}', { id: row.legacy_id || row.id }),
      active: 'manufacturing-scale-records',
      breadcrumbs: [
        { label: req.t('Manufacturing') },
        { label: req.t('Scale records'), href: '/manufacturing/scale-records' },
        { label: `#${row.legacy_id || row.id}` },
      ],
      row,
      duplicates,
      canManageScale: Boolean(req.session.user && ['admin', 'manager'].includes(req.session.user.role)),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
