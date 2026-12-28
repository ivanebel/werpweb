'use strict';

/**
 * Creates the database (if needed) and applies schema.sql.
 * Usage: npm run db:migrate
 */
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const config = require('../config');
const { baseOptions } = require('./index');
const { createSshTunnel } = require('./tunnel');

function assertSafeIdentifier(name) {
  if (!/^[A-Za-z0-9_]+$/.test(name)) {
    throw new Error(`Unsafe database name: ${name}`);
  }
}

async function columnExists(conn, dbName, table, column) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
    [dbName, table, column],
  );
  return rows.length > 0;
}

async function addColumn(conn, dbName, table, column, definition) {
  if (await columnExists(conn, dbName, table, column)) return false;
  await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  console.log(`[migrate] added column ${table}.${column}`);
  return true;
}

async function makeNullable(conn, dbName, table, column, definition) {
  const [rows] = await conn.query(
    `SELECT IS_NULLABLE FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
    [dbName, table, column],
  );
  if (!rows.length || rows[0].IS_NULLABLE === 'YES') return false;
  await conn.query(`ALTER TABLE \`${table}\` MODIFY COLUMN \`${column}\` ${definition}`);
  console.log(`[migrate] made ${table}.${column} nullable`);
  return true;
}

async function ensureDecimalScale(conn, dbName, table, column, definition, scale) {
  const [rows] = await conn.query(
    `SELECT NUMERIC_SCALE FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
    [dbName, table, column],
  );
  if (!rows.length) return false;
  const current = Number(rows[0].NUMERIC_SCALE ?? rows[0].numeric_scale);
  if (!Number.isFinite(current) || current >= scale) return false;
  await conn.query(`ALTER TABLE \`${table}\` MODIFY COLUMN \`${column}\` ${definition}`);
  console.log(`[migrate] expanded ${table}.${column} to ${scale} decimals`);
  return true;
}

async function indexExists(conn, dbName, table, indexName) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
    [dbName, table, indexName],
  );
  return rows.length > 0;
}

async function renameColumn(conn, dbName, table, from, to, definition) {
  const [fromRows] = await conn.query(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
    [dbName, table, from],
  );
  const [toRows] = await conn.query(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
    [dbName, table, to],
  );
  if (!fromRows.length || toRows.length) return false;
  await conn.query(`ALTER TABLE \`${table}\` CHANGE COLUMN \`${from}\` \`${to}\` ${definition}`);
  console.log(`[migrate] renamed column ${table}.${from} to ${table}.${to}`);
  return true;
}

async function ensureVarcharLength(conn, dbName, table, column, definition, minLength) {
  const [rows] = await conn.query(
    `SELECT CHARACTER_MAXIMUM_LENGTH AS length
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
    [dbName, table, column],
  );
  if (!rows.length) return false;
  const current = Number(rows[0].length ?? rows[0].CHARACTER_MAXIMUM_LENGTH);
  if (Number.isFinite(current) && current >= minLength) return false;
  await conn.query(`ALTER TABLE \`${table}\` MODIFY COLUMN \`${column}\` ${definition}`);
  console.log(`[migrate] expanded ${table}.${column} to ${minLength}`);
  return true;
}

async function addIndex(conn, dbName, table, indexName, definition) {
  if (await indexExists(conn, dbName, table, indexName)) return false;
  await conn.query(`ALTER TABLE \`${table}\` ADD ${definition}`);
  console.log(`[migrate] added index ${table}.${indexName}`);
  return true;
}

async function constraintExists(conn, dbName, table, constraintName) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? LIMIT 1`,
    [dbName, table, constraintName],
  );
  return rows.length > 0;
}

async function addConstraint(conn, dbName, table, constraintName, definition) {
  if (await constraintExists(conn, dbName, table, constraintName)) return false;
  await conn.query(`ALTER TABLE \`${table}\` ADD CONSTRAINT \`${constraintName}\` ${definition}`);
  console.log(`[migrate] added constraint ${table}.${constraintName}`);
  return true;
}

async function ensureEnumValue(conn, dbName, table, column, value, definition) {
  const [rows] = await conn.query(
    `SELECT COLUMN_TYPE AS column_type
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?
      LIMIT 1`,
    [dbName, table, column],
  );
  if (!rows.length) return false;
  const columnType = String(rows[0].column_type || rows[0].COLUMN_TYPE || '');
  if (columnType.includes(`'${value}'`)) return false;
  await conn.query(`ALTER TABLE \`${table}\` MODIFY COLUMN \`${column}\` ${definition}`);
  console.log(`[migrate] added ${table}.${column} value ${value}`);
  return true;
}

/**
 * Adds the columns/tables introduced after the initial release to databases
 * that already exist. schema.sql handles fresh installs; these ALTERs keep
 * upgrades idempotent because MySQL does not support ADD COLUMN IF NOT EXISTS.
 */
async function upgradeSchema(conn, dbName) {
  await addColumn(conn, dbName, 'suppliers', 'default_vat_rate', 'DECIMAL(5,2) NOT NULL DEFAULT 0 AFTER payment_terms');
  await addColumn(conn, dbName, 'suppliers', 'default_levy_rate', 'DECIMAL(5,2) NOT NULL DEFAULT 0 AFTER default_vat_rate');
  await addColumn(conn, dbName, 'customers', 'vat_situation', "ENUM('RI','RM','EX') NOT NULL DEFAULT 'RI' AFTER tax_id");
  await addColumn(conn, dbName, 'suppliers', 'vat_situation', "ENUM('RI','RM','EX') NOT NULL DEFAULT 'RI' AFTER tax_id");
  await addColumn(conn, dbName, 'customers', 'tax_id_type', "ENUM('CUIT','CUIL','DNI') NOT NULL DEFAULT 'CUIT' AFTER tax_id");
  await addColumn(conn, dbName, 'suppliers', 'tax_id_type', "ENUM('CUIT','CUIL','DNI') NOT NULL DEFAULT 'CUIT' AFTER tax_id");
  await addColumn(conn, dbName, 'customers', 'agent_customer_id', 'VARCHAR(64) NULL AFTER customer_no');
  await addIndex(conn, dbName, 'customers', 'uq_customers_agent', 'UNIQUE KEY `uq_customers_agent` (`agent_customer_id`)');

  // ------------------------------------------------------------- employees
  await addColumn(conn, dbName, 'employees', 'dni', 'VARCHAR(20) NULL AFTER last_name');
  await addColumn(conn, dbName, 'employees', 'cuil', 'VARCHAR(20) NULL AFTER dni');
  await addColumn(conn, dbName, 'employees', 'birth_date', 'DATE NULL AFTER cuil');
  await addColumn(conn, dbName, 'employees', 'worker_type', "ENUM('employee','contractor') NOT NULL DEFAULT 'employee' AFTER employment_type");
  await addColumn(conn, dbName, 'employees', 'contract_end_date', 'DATE NULL AFTER end_date');
  await addColumn(conn, dbName, 'employees', 'emergency_contact_name', 'VARCHAR(150) NULL AFTER address');
  await addColumn(conn, dbName, 'employees', 'emergency_contact_phone', 'VARCHAR(40) NULL AFTER emergency_contact_name');
  await addColumn(conn, dbName, 'employees', 'emergency_contact_relationship', 'VARCHAR(80) NULL AFTER emergency_contact_phone');
  await addIndex(conn, dbName, 'employees', 'uq_employees_dni', 'UNIQUE KEY `uq_employees_dni` (`dni`)');
  await addIndex(conn, dbName, 'employees', 'uq_employees_cuil', 'UNIQUE KEY `uq_employees_cuil` (`cuil`)');
  await addIndex(conn, dbName, 'employees', 'idx_employees_worker_type', 'KEY `idx_employees_worker_type` (`worker_type`)');

  const [customerVatColumns] = await conn.query(
    `SELECT COLUMN_TYPE AS column_type
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'customers' AND COLUMN_NAME = 'vat_situation'
      LIMIT 1`,
    [dbName],
  );
  if (customerVatColumns.length && !String(customerVatColumns[0].column_type).includes("'CF'")) {
    await conn.query(
      "ALTER TABLE customers MODIFY COLUMN vat_situation ENUM('RI','RM','CF','EX') NOT NULL DEFAULT 'RI'",
    );
    console.log('[migrate] added customers.vat_situation CF');
  }

  await addColumn(conn, dbName, 'products', 'brand_id', 'INT UNSIGNED NULL AFTER category_id');
  await addColumn(conn, dbName, 'products', 'supplier_id', 'INT UNSIGNED NULL AFTER brand_id');
  await addColumn(conn, dbName, 'products', 'old_id', 'INT UNSIGNED NULL AFTER sku');
  await addColumn(conn, dbName, 'products', 'ean13', 'VARCHAR(13) NULL AFTER supplier_id');
  await addColumn(conn, dbName, 'products', 'dun14', 'VARCHAR(14) NULL AFTER ean13');
  await addColumn(conn, dbName, 'products', 'plu', 'INT UNSIGNED NULL AFTER dun14');
  await addColumn(conn, dbName, 'products', 'units_per_pack', 'INT UNSIGNED NULL AFTER plu');
  await addColumn(conn, dbName, 'products', 'packs_per_pallet', 'INT UNSIGNED NULL AFTER units_per_pack');
  await addColumn(conn, dbName, 'products', 'sold_by_weight', 'TINYINT(1) NOT NULL DEFAULT 0 AFTER packs_per_pallet');
  await addColumn(conn, dbName, 'products', 'weight_kg', 'DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER sold_by_weight');
  await addColumn(conn, dbName, 'products', 'warehouse_rack', 'VARCHAR(4) NULL AFTER reorder_level');
  const addedCostGross = await addColumn(conn, dbName, 'products', 'cost_gross_price', 'DECIMAL(14,2) NOT NULL DEFAULT 0 AFTER unit');
  await addColumn(conn, dbName, 'products', 'cost_vat_rate', 'DECIMAL(5,2) NOT NULL DEFAULT 0 AFTER cost_gross_price');
  await addColumn(conn, dbName, 'products', 'cost_levy_rate', 'DECIMAL(5,2) NOT NULL DEFAULT 0 AFTER cost_vat_rate');
  const addedSaleGross = await addColumn(conn, dbName, 'products', 'sale_gross_price', 'DECIMAL(14,2) NOT NULL DEFAULT 0 AFTER cost_price');
  await addColumn(conn, dbName, 'products', 'sale_vat_rate', 'DECIMAL(5,2) NOT NULL DEFAULT 0 AFTER sale_gross_price');

  // Every product must have a pack size of at least one so order entry can
  // safely multiply quantities when the user selects packs.
  await conn.query('UPDATE products SET units_per_pack = 1 WHERE units_per_pack IS NULL OR units_per_pack = 0');
  const [packColumns] = await conn.query(
    `SELECT IS_NULLABLE, COLUMN_DEFAULT
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'products' AND COLUMN_NAME = 'units_per_pack'
      LIMIT 1`,
    [dbName],
  );
  if (
    packColumns.length
    && (packColumns[0].IS_NULLABLE === 'YES' || Number(packColumns[0].COLUMN_DEFAULT) !== 1)
  ) {
    await conn.query('ALTER TABLE products MODIFY COLUMN units_per_pack INT UNSIGNED NOT NULL DEFAULT 1');
    console.log('[migrate] set products.units_per_pack default to 1');
  }

  const [productTypeColumns] = await conn.query(
    `SELECT COLUMN_TYPE AS column_type
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'products' AND COLUMN_NAME = 'type'
      LIMIT 1`,
    [dbName],
  );
  if (
    productTypeColumns.length
    && !String(productTypeColumns[0].column_type || productTypeColumns[0].COLUMN_TYPE).includes("'for_sale'")
  ) {
    await conn.query(
      "ALTER TABLE products MODIFY COLUMN type ENUM('finished_good','for_sale','raw_material','consumable','service') NOT NULL DEFAULT 'finished_good'",
    );
    console.log('[migrate] added product type for_sale');
  }

  // Existing products stored their final price in cost_price/sale_price. Make
  // those the gross amount once, so the first edit does not reset the price.
  if (addedCostGross) {
    await conn.query('UPDATE products SET cost_gross_price = cost_price WHERE cost_price <> 0');
  }
  if (addedSaleGross) {
    await conn.query('UPDATE products SET sale_gross_price = sale_price WHERE sale_price <> 0');
  }

  await addIndex(conn, dbName, 'products', 'uq_products_ean13', 'UNIQUE KEY `uq_products_ean13` (`ean13`)');
  await addIndex(conn, dbName, 'products', 'uq_products_dun14', 'UNIQUE KEY `uq_products_dun14` (`dun14`)');
  await addIndex(conn, dbName, 'products', 'uq_products_plu', 'UNIQUE KEY `uq_products_plu` (`plu`)');
  await addIndex(conn, dbName, 'products', 'idx_products_brand', 'KEY `idx_products_brand` (`brand_id`)');
  await addIndex(conn, dbName, 'products', 'idx_products_supplier', 'KEY `idx_products_supplier` (`supplier_id`)');
  await addIndex(conn, dbName, 'products', 'idx_products_old_id', 'KEY `idx_products_old_id` (`old_id`)');
  await addConstraint(conn, dbName, 'products', 'fk_products_brand',
    'FOREIGN KEY (`brand_id`) REFERENCES `brands` (`id`) ON DELETE SET NULL');
  await addConstraint(conn, dbName, 'products', 'fk_products_supplier',
    'FOREIGN KEY (`supplier_id`) REFERENCES `suppliers` (`id`) ON DELETE SET NULL');

  // ------------------------------------------------ customer warehouses/orders
  await addColumn(conn, dbName, 'sales_orders', 'customer_order_no', 'VARCHAR(60) NULL AFTER customer_id');
  await addColumn(conn, dbName, 'sales_orders', 'customer_warehouse_id', 'INT UNSIGNED NULL AFTER customer_order_no');
  await addColumn(conn, dbName, 'sales_orders', 'docking_station', 'VARCHAR(60) NULL AFTER expected_date');
  await addColumn(conn, dbName, 'sales_orders', 'reception_at', 'DATETIME NULL AFTER docking_station');
  await addIndex(conn, dbName, 'sales_orders', 'idx_sales_orders_warehouse', 'KEY `idx_sales_orders_warehouse` (`customer_warehouse_id`)');
  await addConstraint(conn, dbName, 'sales_orders', 'fk_sales_orders_warehouse',
    'FOREIGN KEY (`customer_warehouse_id`) REFERENCES `customer_warehouses` (`id`) ON DELETE RESTRICT');

  // Existing customers received their goods somewhere. Give every customer a
  // default warehouse and attach orders that predate this feature, so older
  // records remain printable and every order has a destination.
  await conn.query(
    `INSERT INTO customer_warehouses
       (customer_id, code, name, contact_name, email, phone,
        address_line1, address_line2, city, state, postal_code, country)
     SELECT c.id, 'MAIN', 'Main warehouse', c.contact_name, c.email, c.phone,
            c.address_line1, c.address_line2, c.city, c.state, c.postal_code, c.country
       FROM customers c
       LEFT JOIN customer_warehouses w ON w.customer_id = c.id
      WHERE w.id IS NULL`,
  );
  await conn.query(
    `UPDATE sales_orders so
        SET so.customer_warehouse_id = (
          SELECT MIN(w.id) FROM customer_warehouses w WHERE w.customer_id = so.customer_id
        )
      WHERE so.customer_warehouse_id IS NULL`,
  );

  // ------------------------------------------------- production batch details
  await addColumn(conn, dbName, 'production_orders', 'lot_number', 'VARCHAR(60) NULL AFTER product_id');
  await addColumn(conn, dbName, 'production_orders', 'expiry_date', 'DATE NULL AFTER lot_number');
  await addIndex(conn, dbName, 'production_orders', 'idx_production_orders_expiry', 'KEY `idx_production_orders_expiry` (`expiry_date`)');

  // ---------------------------------------------------- multi-BOM production
  await makeNullable(conn, dbName, 'production_orders', 'bom_id', 'INT UNSIGNED NULL');
  await makeNullable(conn, dbName, 'production_orders', 'product_id', 'INT UNSIGNED NULL');
  await makeNullable(conn, dbName, 'production_orders', 'quantity', 'DECIMAL(14,3) NULL');
  await addColumn(conn, dbName, 'production_order_materials', 'source_count', 'INT UNSIGNED NOT NULL DEFAULT 1 AFTER quantity_consumed');
  await addColumn(conn, dbName, 'production_orders', 'completion_type', "ENUM('full','partial') NULL AFTER completed_at");
  await addColumn(conn, dbName, 'production_order_lines', 'status', "ENUM('open','closed') NOT NULL DEFAULT 'open' AFTER notes");
  await addColumn(conn, dbName, 'production_order_lines', 'closed_at', 'DATETIME NULL AFTER status');
  await addColumn(conn, dbName, 'production_order_lines', 'closed_quantity', 'DECIMAL(14,3) NULL AFTER closed_at');
  await addColumn(conn, dbName, 'production_order_lines', 'closed_unit', "ENUM('kg','boxes') NULL AFTER closed_quantity");
  await conn.query(
    `INSERT INTO production_order_lines
       (production_order_id, bom_id, product_id, quantity, lot_number, expiry_date, notes, sort_order)
     SELECT po.id, po.bom_id, po.product_id, po.quantity, po.lot_number, po.expiry_date, NULL, 0
       FROM production_orders po
      WHERE po.bom_id IS NOT NULL
        AND po.product_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM production_order_lines l WHERE l.production_order_id = po.id
        )`,
  );

  // ------------------------------------------------- packing slips and CAI
  await makeNullable(conn, dbName, 'deliveries', 'customer_id', 'INT UNSIGNED NULL');
  await addColumn(conn, dbName, 'deliveries', 'supplier_id', 'INT UNSIGNED NULL AFTER customer_id');
  await addIndex(conn, dbName, 'deliveries', 'idx_deliveries_supplier', 'KEY `idx_deliveries_supplier` (`supplier_id`)');
  await addConstraint(conn, dbName, 'deliveries', 'fk_deliveries_supplier',
    'FOREIGN KEY (`supplier_id`) REFERENCES `suppliers` (`id`) ON DELETE RESTRICT');
  await makeNullable(conn, dbName, 'delivery_items', 'product_id', 'INT UNSIGNED NULL');
  await addColumn(conn, dbName, 'delivery_items', 'description', 'VARCHAR(255) NULL AFTER product_id');
  await addColumn(conn, dbName, 'delivery_items', 'unit', 'VARCHAR(20) NULL AFTER description');
  await addColumn(conn, dbName, 'deliveries', 'packing_slip_no', 'VARCHAR(14) NULL AFTER delivery_no');
  await addColumn(conn, dbName, 'deliveries', 'cai_authorization_id', 'INT UNSIGNED NULL AFTER packing_slip_no');
  await addColumn(conn, dbName, 'deliveries', 'cai_number', 'VARCHAR(60) NULL AFTER cai_authorization_id');
  await addColumn(conn, dbName, 'deliveries', 'cot', 'VARCHAR(80) NULL AFTER cai_number');
  await addColumn(conn, dbName, 'cai_authorizations', 'expiry_date', 'DATE NULL AFTER status');
  await addIndex(conn, dbName, 'deliveries', 'uq_deliveries_packing_slip', 'UNIQUE KEY `uq_deliveries_packing_slip` (`packing_slip_no`)');
  await addIndex(conn, dbName, 'deliveries', 'idx_deliveries_cai', 'KEY `idx_deliveries_cai` (`cai_authorization_id`)');
  await addConstraint(conn, dbName, 'deliveries', 'fk_deliveries_cai',
    'FOREIGN KEY (`cai_authorization_id`) REFERENCES `cai_authorizations` (`id`) ON DELETE SET NULL');
  await addColumn(conn, dbName, 'deliveries', 'carrier_id', 'INT UNSIGNED NULL AFTER carrier');
  await addColumn(conn, dbName, 'deliveries', 'carrier_driver_name', 'VARCHAR(120) NULL AFTER carrier_id');
  await addColumn(conn, dbName, 'deliveries', 'carrier_driver_id', 'VARCHAR(40) NULL AFTER carrier_driver_name');
  await addColumn(conn, dbName, 'deliveries', 'carrier_license_plate', 'VARCHAR(20) NULL AFTER carrier_driver_id');
  await addIndex(conn, dbName, 'deliveries', 'idx_deliveries_carrier', 'KEY `idx_deliveries_carrier` (`carrier_id`)');
  await addConstraint(conn, dbName, 'deliveries', 'fk_deliveries_carrier',
    'FOREIGN KEY (`carrier_id`) REFERENCES `carriers` (`id`) ON DELETE SET NULL');

  // --------------------------------------------------- packing slip breakdown
  await addColumn(conn, dbName, 'delivery_items', 'slip_pallets', 'DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER quantity');
  await addColumn(conn, dbName, 'delivery_items', 'slip_boxes', 'DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER slip_pallets');
  const addedSlipUnits = await addColumn(conn, dbName, 'delivery_items', 'slip_units', 'DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER slip_boxes');
  await addColumn(conn, dbName, 'delivery_items', 'slip_weight_kg', 'DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER slip_units');
  if (addedSlipUnits) {
    await conn.query(
      `UPDATE delivery_items di
         JOIN products p ON p.id = di.product_id
          SET di.slip_units = di.quantity,
              di.slip_boxes = CASE
                WHEN p.units_per_pack > 0 THEN ROUND(di.quantity / p.units_per_pack, 3)
                ELSE 0
              END,
              di.slip_pallets = CASE
                WHEN p.units_per_pack > 0 AND p.packs_per_pallet > 0
                  THEN ROUND(di.quantity / p.units_per_pack / p.packs_per_pallet, 3)
                ELSE 0
              END,
              di.slip_weight_kg = ROUND(di.quantity * COALESCE(p.weight_kg, 0), 3)`,
    );
    console.log('[migrate] backfilled packing slip quantities');
  }

  // ------------------------------------------------- attendance clock import
  await addColumn(conn, dbName, 'employees', 'clock_id', 'VARCHAR(40) NULL AFTER employee_no');
  await addIndex(conn, dbName, 'employees', 'uq_employees_clock_id', 'UNIQUE KEY `uq_employees_clock_id` (`clock_id`)');
  await makeNullable(conn, dbName, 'attendance_records', 'clock_in', 'DATETIME NULL');
  await addColumn(conn, dbName, 'attendance_records', 'source', "ENUM('manual','import') NOT NULL DEFAULT 'manual' AFTER punctuality");
  await addColumn(conn, dbName, 'attendance_records', 'punch_count', 'INT UNSIGNED NOT NULL DEFAULT 0 AFTER source');

  // Existing attendance records predate the punch table. Copy their clock-in
  // and clock-out values so every record has the same representation.
  await conn.query(
    `INSERT INTO attendance_punches (attendance_record_id, punch_at, source)
     SELECT r.id, r.clock_in, 'manual'
       FROM attendance_records r
      WHERE r.clock_in IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM attendance_punches p
           WHERE p.attendance_record_id = r.id AND p.punch_at = r.clock_in
        )`,
  );
  await conn.query(
    `INSERT INTO attendance_punches (attendance_record_id, punch_at, source)
     SELECT r.id, r.clock_out, 'manual'
       FROM attendance_records r
      WHERE r.clock_out IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM attendance_punches p
           WHERE p.attendance_record_id = r.id AND p.punch_at = r.clock_out
        )`,
  );
  await conn.query(
    `UPDATE attendance_records r
        SET r.punch_count = (
          SELECT COUNT(*) FROM attendance_punches p WHERE p.attendance_record_id = r.id
        )
      WHERE r.punch_count = 0`,
  );

  // ------------------------------------------------- attendance QR portal
  await addColumn(conn, dbName, 'attendance_punches', 'site_id', 'INT UNSIGNED NULL AFTER source');
  await addColumn(conn, dbName, 'attendance_punches', 'latitude', 'DECIMAL(10,7) NULL AFTER site_id');
  await addColumn(conn, dbName, 'attendance_punches', 'longitude', 'DECIMAL(10,7) NULL AFTER latitude');
  await addColumn(conn, dbName, 'attendance_punches', 'accuracy_m', 'INT UNSIGNED NULL AFTER longitude');
  await addColumn(conn, dbName, 'attendance_punches', 'distance_m', 'INT UNSIGNED NULL AFTER accuracy_m');
  await addColumn(conn, dbName, 'attendance_punches', 'location_status', "ENUM('ok','outside','denied','unavailable','no_geofence') NULL AFTER distance_m");
  await addColumn(conn, dbName, 'attendance_punches', 'ip_address', 'VARCHAR(45) NULL AFTER location_status');
  await addColumn(conn, dbName, 'attendance_punches', 'user_agent', 'VARCHAR(255) NULL AFTER ip_address');
  await addIndex(conn, dbName, 'attendance_punches', 'idx_attendance_punches_site', 'KEY `idx_attendance_punches_site` (`site_id`, `punch_at`)');

  const [punchSourceColumns] = await conn.query(
    `SELECT COLUMN_TYPE AS column_type
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'attendance_punches' AND COLUMN_NAME = 'source'
      LIMIT 1`,
    [dbName],
  );
  if (punchSourceColumns.length && !String(punchSourceColumns[0].column_type || punchSourceColumns[0].COLUMN_TYPE).includes("'web'")) {
    await conn.query("ALTER TABLE attendance_punches MODIFY COLUMN source ENUM('manual','import','web') NOT NULL DEFAULT 'manual'");
    console.log('[migrate] added web attendance punch source');
  }

  const [recordSourceColumns] = await conn.query(
    `SELECT COLUMN_TYPE AS column_type
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'attendance_records' AND COLUMN_NAME = 'source'
      LIMIT 1`,
    [dbName],
  );
  if (recordSourceColumns.length && !String(recordSourceColumns[0].column_type || recordSourceColumns[0].COLUMN_TYPE).includes("'mixed'")) {
    await conn.query("ALTER TABLE attendance_records MODIFY COLUMN source ENUM('manual','import','web','mixed') NOT NULL DEFAULT 'manual'");
    console.log('[migrate] added web attendance record source');
  }

  // --------------------------------------------------------- ARCA invoicing
  await addColumn(conn, dbName, 'sales_invoices', 'document_type_code', 'SMALLINT UNSIGNED NULL AFTER invoice_no');
  await addColumn(conn, dbName, 'sales_invoices', 'cae', 'VARCHAR(14) NULL AFTER document_type_code');
  await addColumn(conn, dbName, 'sales_invoices', 'cae_expiry_date', 'DATE NULL AFTER cae');
  await addColumn(conn, dbName, 'sales_invoices', 'cbu', 'VARCHAR(22) NULL AFTER cae_expiry_date');
  await addColumn(conn, dbName, 'sales_invoices', 'transfer_option', "ENUM('ADC','SCA') NULL AFTER cbu");
  await addColumn(conn, dbName, 'sales_invoices', 'payment_expiry_date', 'DATE NULL AFTER transfer_option');
  await addIndex(conn, dbName, 'sales_invoices', 'idx_sales_invoices_fiscal_type', 'KEY `idx_sales_invoices_fiscal_type` (`document_type_code`)');
  await addConstraint(conn, dbName, 'sales_invoices', 'fk_sales_invoices_fiscal_type',
    'FOREIGN KEY (`document_type_code`) REFERENCES `fiscal_document_types` (`code`) ON DELETE SET NULL');

  await addColumn(conn, dbName, 'purchase_invoices', 'document_type_code', 'SMALLINT UNSIGNED NULL AFTER bill_no');
  await addColumn(conn, dbName, 'purchase_invoices', 'packing_slip_no', 'VARCHAR(30) NULL AFTER document_type_code');
  await addColumn(conn, dbName, 'purchase_invoices', 'stock_skipped', 'TINYINT(1) NOT NULL DEFAULT 0 AFTER stock_posted');
  await addColumn(conn, dbName, 'purchase_invoices', 'levy_total', 'DECIMAL(14,2) NOT NULL DEFAULT 0 AFTER tax_total');
  await addColumn(conn, dbName, 'tax_levies', 'tax_type', "ENUM('iibb','vat','income','municipal','other') NOT NULL DEFAULT 'other' AFTER levy_type");
  await ensureEnumValue(
    conn,
    dbName,
    'tax_levies',
    'tax_type',
    'social_security',
    "ENUM('iibb','vat','income','municipal','social_security','other') NOT NULL DEFAULT 'other'",
  );
  await addColumn(conn, dbName, 'tax_levies', 'jurisdiction_id', 'INT UNSIGNED NULL AFTER tax_type');
  await addIndex(conn, dbName, 'tax_levies', 'idx_tax_levies_tax_type', 'KEY `idx_tax_levies_tax_type` (`tax_type`)');
  await addIndex(conn, dbName, 'tax_levies', 'idx_tax_levies_jurisdiction', 'KEY `idx_tax_levies_jurisdiction` (`jurisdiction_id`)');
  await addColumn(conn, dbName, 'purchase_invoice_levies', 'tax_type', "ENUM('iibb','vat','income','municipal','other') NOT NULL DEFAULT 'other' AFTER name");
  await ensureEnumValue(
    conn,
    dbName,
    'purchase_invoice_levies',
    'tax_type',
    'social_security',
    "ENUM('iibb','vat','income','municipal','social_security','other') NOT NULL DEFAULT 'other'",
  );
  await addColumn(conn, dbName, 'purchase_invoice_levies', 'jurisdiction_id', 'INT UNSIGNED NULL AFTER tax_type');
  await addColumn(conn, dbName, 'purchase_invoice_levies', 'jurisdiction_code', 'VARCHAR(20) NULL AFTER jurisdiction_id');
  await addColumn(conn, dbName, 'purchase_invoice_levies', 'jurisdiction_name', 'VARCHAR(120) NULL AFTER jurisdiction_code');
  for (const table of ['sales_order_items', 'purchase_order_items', 'sales_invoice_items', 'purchase_invoice_items']) {
    await addColumn(conn, dbName, table, 'weight_per_unit', 'DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER quantity');
    await addColumn(conn, dbName, table, 'total_weight', 'DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER weight_per_unit');
  }
  await conn.query(
    `UPDATE purchase_invoice_levies l
       JOIN tax_levies tl ON tl.id = l.levy_id
       LEFT JOIN tax_jurisdictions j ON j.id = tl.jurisdiction_id
        SET l.tax_type = tl.tax_type,
            l.jurisdiction_id = tl.jurisdiction_id,
            l.jurisdiction_code = j.code,
            l.jurisdiction_name = j.name
      WHERE NOT (l.tax_type <=> tl.tax_type)
         OR NOT (l.jurisdiction_id <=> tl.jurisdiction_id)
         OR NOT (l.jurisdiction_code <=> j.code)
         OR NOT (l.jurisdiction_name <=> j.name)`,
  );
  await addIndex(conn, dbName, 'purchase_invoices', 'idx_purchase_invoices_fiscal_type', 'KEY `idx_purchase_invoices_fiscal_type` (`document_type_code`)');
  await addConstraint(conn, dbName, 'purchase_invoices', 'fk_purchase_invoices_fiscal_type',
    'FOREIGN KEY (`document_type_code`) REFERENCES `fiscal_document_types` (`code`) ON DELETE SET NULL');

  const { FISCAL_DOCUMENT_TYPES } = require('../lib/fiscalDocumentTypes');
  if (FISCAL_DOCUMENT_TYPES.length) {
    await conn.query(
      'INSERT IGNORE INTO fiscal_document_types (code, name, active) VALUES ?',
      [FISCAL_DOCUMENT_TYPES.map((type) => [type.code, type.name, type.active ? 1 : 0])],
    );
  }

  // --------------------------------------------------------------- VAT rates
  if (await indexExists(conn, dbName, 'vat_rates', 'uq_vat_rates_rate')) {
    await conn.query('ALTER TABLE vat_rates DROP INDEX uq_vat_rates_rate');
    console.log('[migrate] dropped unique vat_rates.rate (multiple VAT treatments share 0%)');
  }
  await addIndex(conn, dbName, 'vat_rates', 'idx_vat_rates_rate', 'KEY `idx_vat_rates_rate` (`rate`)');
  const {
    VAT_RATES,
    DEFAULT_VAT_CODE,
    DEFAULT_VAT_RATE,
  } = require('../lib/vatRates');
  await conn.query(
    'INSERT IGNORE INTO vat_rates (code, rate, name, active, is_default) VALUES ?',
    [VAT_RATES.map((vat) => [vat.code, vat.rate, vat.name, vat.active ? 1 : 0, vat.code === DEFAULT_VAT_CODE ? 1 : 0])],
  );

  const vatItemTables = [
    'sales_order_items',
    'purchase_order_items',
    'sales_invoice_items',
    'purchase_invoice_items',
    'pos_sale_items',
  ];
  for (const table of vatItemTables) {
    await addColumn(conn, dbName, table, 'vat_code', 'CHAR(4) NULL AFTER tax_rate');
    await addIndex(conn, dbName, table, `idx_${table}_vat_code`, `KEY \`idx_${table}_vat_code\` (\`vat_code\`)`);
    await addConstraint(
      conn,
      dbName,
      table,
      `fk_${table}_vat_code`,
      'FOREIGN KEY (`vat_code`) REFERENCES `vat_rates` (`code`) ON DELETE SET NULL',
    );
    await conn.query(
      `UPDATE \`${table}\`
          SET vat_code = CASE ROUND(tax_rate, 2)
            WHEN 0 THEN '0003'
            WHEN 10.5 THEN '0004'
            WHEN 21 THEN '0005'
            WHEN 27 THEN '0006'
            ELSE NULL
          END
        WHERE vat_code IS NULL
          AND ROUND(tax_rate, 2) IN (0, 10.5, 21, 27)`,
    );
  }

  // New documents should always default to 21% unless the company already
  // selected another standard ARCA rate.
  await conn.query(
    `UPDATE settings
        SET svalue = CASE
          WHEN svalue REGEXP '^[0-9]+([.][0-9]+)?$' THEN
            CASE ROUND(CAST(svalue AS DECIMAL(5,2)), 2)
              WHEN 0 THEN '0.00'
              WHEN 10.5 THEN '10.50'
              WHEN 21 THEN '21.00'
              WHEN 27 THEN '27.00'
              ELSE ?
            END
          ELSE ?
        END
      WHERE skey = 'default_tax_rate'
        AND svalue IS NOT NULL
        AND svalue <> ''`,
    [DEFAULT_VAT_RATE.toFixed(2), DEFAULT_VAT_RATE.toFixed(2)],
  );

  // --------------------------------------------- purchase invoice concepts
  await addColumn(conn, dbName, 'purchase_invoices', 'concept_id', 'INT UNSIGNED NULL AFTER document_type_code');
  await addIndex(conn, dbName, 'purchase_invoices', 'idx_purchase_invoices_concept', 'KEY `idx_purchase_invoices_concept` (`concept_id`)');
  await addConstraint(conn, dbName, 'purchase_invoices', 'fk_purchase_invoices_concept',
    'FOREIGN KEY (`concept_id`) REFERENCES `purchase_concepts` (`id`) ON DELETE SET NULL');
  const { PURCHASE_CONCEPTS } = require('../lib/purchaseConcepts');
  if (PURCHASE_CONCEPTS.length) {
    await conn.query(
      'INSERT IGNORE INTO purchase_concepts (code, name) VALUES ?',
      [PURCHASE_CONCEPTS.map((concept) => [concept.code, concept.name])],
    );
  }

  // ------------------------------------------------------- pallet slips
  await addColumn(conn, dbName, 'delivery_items', 'lot_number', 'VARCHAR(60) NULL AFTER slip_weight_kg');
  await addColumn(conn, dbName, 'delivery_items', 'expiry_date', 'DATE NULL AFTER lot_number');

  // ------------------------------------------------- management finance
  const [driverColumns] = await conn.query(
    `SELECT COLUMN_TYPE AS column_type
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'cost_items' AND COLUMN_NAME = 'driver_type'
      LIMIT 1`,
    [dbName],
  );
  if (driverColumns.length && !String(driverColumns[0].column_type || driverColumns[0].COLUMN_TYPE).includes("'invoice'")) {
    await conn.query(
      "ALTER TABLE cost_items MODIFY COLUMN driver_type ENUM('unit','revenue_percent','material_percent','invoice','pallet','labor_hour') NULL",
    );
  }

  // --------------------------------------------- sales simulator purchasing
  await addColumn(conn, dbName, 'products', 'lead_time_days', 'INT UNSIGNED NOT NULL DEFAULT 0 AFTER packs_per_pallet');
  await addColumn(conn, dbName, 'products', 'min_order_qty', 'DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER lead_time_days');
  await addColumn(conn, dbName, 'products', 'order_multiple', 'DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER min_order_qty');

  // --------------------------------------------------------------- cash flow
  await conn.query('INSERT IGNORE INTO cash_flow_settings (id) VALUES (1)');

  // ------------------------------------------------------------------- taxes
  const addedSalesShare = await addColumn(conn, dbName, 'tax_jurisdictions', 'sales_share', 'DECIMAL(5,2) NOT NULL DEFAULT 0 AFTER name');
  await addColumn(conn, dbName, 'payment_adjustments', 'tax_type', "ENUM('none','iibb','income','other') NOT NULL DEFAULT 'none' AFTER kind");
  await ensureEnumValue(
    conn,
    dbName,
    'payment_adjustments',
    'tax_type',
    'vat',
    "ENUM('none','iibb','vat','income','municipal','social_security','other') NOT NULL DEFAULT 'none'",
  );
  await ensureEnumValue(
    conn,
    dbName,
    'payment_adjustments',
    'tax_type',
    'social_security',
    "ENUM('none','iibb','vat','income','municipal','social_security','other') NOT NULL DEFAULT 'none'",
  );
  await addColumn(conn, dbName, 'payment_adjustments', 'jurisdiction_id', 'INT UNSIGNED NULL AFTER tax_type');
  await addIndex(conn, dbName, 'payment_adjustments', 'idx_payment_adjustments_jurisdiction', 'KEY `idx_payment_adjustments_jurisdiction` (`jurisdiction_id`)');
  await addConstraint(
    conn,
    dbName,
    'payment_adjustments',
    'fk_payment_adjustments_jurisdiction',
    'FOREIGN KEY (`jurisdiction_id`) REFERENCES `tax_jurisdictions` (`id`) ON DELETE SET NULL',
  );
  await addColumn(conn, dbName, 'payment_adjustments', 'tax_levy_id', 'INT UNSIGNED NULL AFTER jurisdiction_id');
  await addColumn(conn, dbName, 'payment_adjustments', 'percentage', 'DECIMAL(7,4) NOT NULL DEFAULT 0 AFTER amount');
  await addColumn(conn, dbName, 'payment_adjustments', 'certificate_number', 'VARCHAR(60) NULL AFTER reference');
  await addColumn(conn, dbName, 'purchase_invoice_levies', 'certificate_number', 'VARCHAR(60) NULL AFTER amount');
  await addColumn(conn, dbName, 'purchase_invoice_perceptions', 'certificate_number', 'VARCHAR(60) NULL AFTER reference');
  await addIndex(conn, dbName, 'payment_adjustments', 'idx_payment_adjustments_tax_levy', 'KEY `idx_payment_adjustments_tax_levy` (`tax_levy_id`)');
  await addConstraint(
    conn,
    dbName,
    'payment_adjustments',
    'fk_payment_adjustments_tax_levy',
    'FOREIGN KEY (`tax_levy_id`) REFERENCES `tax_levies` (`id`) ON DELETE SET NULL',
  );
  await addColumn(conn, dbName, 'tax_settings', 'include_pos_sales', 'TINYINT(1) NOT NULL DEFAULT 1 AFTER default_jurisdiction_id');
  await conn.query('INSERT IGNORE INTO tax_settings (id) VALUES (1)');
  const [taxJurisdictionCount] = await conn.query('SELECT COUNT(*) AS count FROM tax_jurisdictions');
  if (Number(taxJurisdictionCount[0].count) === 0) {
    await conn.query(
      "INSERT INTO tax_jurisdictions (code, name, sales_share, iibb_rate, municipal_rate, status) VALUES ('MAIN', 'Main jurisdiction', 100, 0, 0, 'active')",
    );
  }
  await conn.query(
    `UPDATE tax_settings
        SET default_jurisdiction_id = (
          SELECT id FROM tax_jurisdictions WHERE status = 'active' ORDER BY id LIMIT 1
        )
      WHERE id = 1 AND default_jurisdiction_id IS NULL`,
  );
  if (addedSalesShare) {
    await conn.query(
      `UPDATE tax_jurisdictions
          SET sales_share = 100
        WHERE id = (SELECT default_jurisdiction_id FROM tax_settings WHERE id = 1 LIMIT 1)`,
    );
  }

  // ------------------------------------------------------- material classes
  await addColumn(conn, dbName, 'bom_items', 'material_class_id', 'INT UNSIGNED NULL AFTER component_id');
  await makeNullable(conn, dbName, 'bom_items', 'component_id', 'INT UNSIGNED NULL');
  await addIndex(conn, dbName, 'bom_items', 'uq_bom_material_class', 'UNIQUE KEY `uq_bom_material_class` (`bom_id`, `material_class_id`)');
  await addIndex(conn, dbName, 'bom_items', 'idx_bom_items_class', 'KEY `idx_bom_items_class` (`material_class_id`)');
  await addConstraint(
    conn,
    dbName,
    'bom_items',
    'fk_bom_items_class',
    'FOREIGN KEY (`material_class_id`) REFERENCES `material_classes` (`id`) ON DELETE RESTRICT',
  );
  await addConstraint(
    conn,
    dbName,
    'bom_items',
    'chk_bom_items_source',
    'CHECK ((`component_id` IS NULL) <> (`material_class_id` IS NULL))',
  );

  await addColumn(conn, dbName, 'material_classes', 'is_bottom_film', 'TINYINT(1) NOT NULL DEFAULT 0 AFTER status');
  await addColumn(conn, dbName, 'material_classes', 'is_top_film', 'TINYINT(1) NOT NULL DEFAULT 0 AFTER is_bottom_film');
  await addColumn(conn, dbName, 'material_classes', 'coil_quantity', 'DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER is_top_film');
  await conn.query(
    `INSERT IGNORE INTO production_lines (code, name, status, sort_order)
     VALUES ('LINE-1', 'Line 1', 'active', 1), ('LINE-2', 'Line 2', 'active', 2)`,
  );
  await addColumn(conn, dbName, 'production_line_films', 'coil_weight_kg', 'DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER coil_quantity');
  await conn.query(
    `UPDATE production_line_films f
       JOIN products p ON p.id = f.product_id
        SET f.coil_weight_kg = CASE
          WHEN p.weight_kg > 0 THEN p.weight_kg
          ELSE f.coil_quantity
        END
      WHERE f.coil_weight_kg = 0`,
  );
  await addColumn(conn, dbName, 'production_line_inputs', 'stock_quantity', 'DECIMAL(14,3) NOT NULL DEFAULT 0 AFTER unit');
  await addColumn(conn, dbName, 'production_line_inputs', 'unit_cost', 'DECIMAL(14,2) NOT NULL DEFAULT 0 AFTER class_quantity');

  const [movementColumns] = await conn.query(
    `SELECT COLUMN_TYPE AS column_type
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'stock_movements' AND COLUMN_NAME = 'movement_type'
      LIMIT 1`,
    [dbName],
  );
  if (movementColumns.length && !String(movementColumns[0].column_type || movementColumns[0].COLUMN_TYPE).includes("'production_input'")) {
    await conn.query(
      "ALTER TABLE stock_movements MODIFY COLUMN movement_type ENUM('purchase_in','sale_out','production_in','production_out','production_input','production_return','adjustment') NOT NULL",
    );
    console.log('[migrate] added production line stock movement types');
  }

  await addColumn(conn, dbName, 'production_order_materials', 'requirement_id', 'INT UNSIGNED NULL AFTER production_order_id');
  await addColumn(conn, dbName, 'production_order_materials', 'material_class_id', 'INT UNSIGNED NULL AFTER requirement_id');
  await addColumn(conn, dbName, 'production_order_materials', 'priority', 'INT NOT NULL DEFAULT 0 AFTER source_count');
  await addColumn(conn, dbName, 'production_order_materials', 'conversion_factor', 'DECIMAL(18,6) NOT NULL DEFAULT 1 AFTER priority');
  await addColumn(conn, dbName, 'production_order_materials', 'unit_cost', 'DECIMAL(14,2) NOT NULL DEFAULT 0 AFTER conversion_factor');
  await addColumn(conn, dbName, 'production_order_materials', 'is_substitute', 'TINYINT(1) NOT NULL DEFAULT 0 AFTER unit_cost');
  await addIndex(conn, dbName, 'production_order_materials', 'idx_pom_requirement', 'KEY `idx_pom_requirement` (`requirement_id`)');
  await addIndex(conn, dbName, 'production_order_materials', 'idx_pom_class', 'KEY `idx_pom_class` (`material_class_id`)');
  await addConstraint(
    conn,
    dbName,
    'production_order_materials',
    'fk_pom_requirement',
    'FOREIGN KEY (`requirement_id`) REFERENCES `production_order_requirements` (`id`) ON DELETE CASCADE',
  );
  await addConstraint(
    conn,
    dbName,
    'production_order_materials',
    'fk_pom_class',
    'FOREIGN KEY (`material_class_id`) REFERENCES `material_classes` (`id`) ON DELETE SET NULL',
  );

  // Backfill requirements for production orders created before the allocation
  // model. Existing fixed-component material rows become one requirement and
  // allocation each.
  const [legacyMaterials] = await conn.query(
    `SELECT m.id, m.production_order_id, m.component_id, m.quantity_required,
            m.quantity_consumed, m.source_count, p.unit,
            COALESCE(
              NULLIF(p.cost_gross_price, 0) + (p.cost_gross_price * p.cost_levy_rate / 100),
              p.cost_price,
              0
            ) AS unit_cost
       FROM production_order_materials m
       JOIN products p ON p.id = m.component_id
      WHERE m.requirement_id IS NULL
      ORDER BY m.production_order_id, m.id`,
  );
  for (const material of legacyMaterials) {
    const [existing] = await conn.query(
      `SELECT id FROM production_order_requirements
        WHERE production_order_id = ? AND component_id = ?
        LIMIT 1`,
      [material.production_order_id, material.component_id],
    );
    let requirementId = existing.length ? existing[0].id : null;
    if (!requirementId) {
      const [inserted] = await conn.query(
        `INSERT INTO production_order_requirements
           (production_order_id, component_id, unit, quantity_required,
            quantity_allocated, quantity_consumed, shortage_qty, source_count, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0)`,
        [
          material.production_order_id,
          material.component_id,
          material.unit || 'unit',
          material.quantity_required,
          material.quantity_required,
          material.quantity_consumed,
          material.source_count || 1,
        ],
      );
      requirementId = inserted.insertId;
    }
    await conn.query(
      `UPDATE production_order_materials
          SET requirement_id = ?, unit_cost = ?, priority = 0, is_substitute = 0
        WHERE id = ?`,
      [requirementId, material.unit_cost, material.id],
    );
  }

  // Backfill the multi-sales-order reference table for production orders that
  // used the legacy single sales_order_id column.
  await conn.query(
    `INSERT IGNORE INTO production_order_sales_orders (production_order_id, sales_order_id, sort_order)
     SELECT id, sales_order_id, 0
       FROM production_orders
      WHERE sales_order_id IS NOT NULL`,
  );

  // Add the negotiated state to checks and their audit history.
  const [checkStatusColumns] = await conn.query(
    `SELECT COLUMN_TYPE AS column_type
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'checks' AND COLUMN_NAME = 'status'
      LIMIT 1`,
    [dbName],
  );
  if (checkStatusColumns.length && !String(checkStatusColumns[0].column_type || checkStatusColumns[0].COLUMN_TYPE).includes("'negotiated'")) {
    await conn.query(
      "ALTER TABLE checks MODIFY COLUMN status ENUM('available','deposited','endorsed','negotiated','paid','rejected','expired') NOT NULL DEFAULT 'available'",
    );
    await conn.query(
      "ALTER TABLE check_history MODIFY COLUMN event ENUM('created','updated','deposited','endorsed','negotiated','paid','rejected','expired','reopened','linked','unlinked') NOT NULL",
    );
    await conn.query(
      "ALTER TABLE check_history MODIFY COLUMN from_status ENUM('available','deposited','endorsed','negotiated','paid','rejected','expired') NULL",
    );
    await conn.query(
      "ALTER TABLE check_history MODIFY COLUMN to_status ENUM('available','deposited','endorsed','negotiated','paid','rejected','expired') NULL",
    );
    console.log('[migrate] added negotiated check status');
  }

  // ------------------------------------------------------------- scale records
  await renameColumn(conn, dbName, 'scale_records', 'created_at', 'imported_at', 'TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP');
  await addColumn(conn, dbName, 'scale_records', 'created_at', 'DATETIME NULL AFTER expiry_date');
  await addColumn(conn, dbName, 'scale_records', 'legacy_id', 'INT UNSIGNED NULL AFTER id');
  await addColumn(conn, dbName, 'scale_records', 'source_key', 'VARCHAR(160) NULL AFTER legacy_id');
  await addColumn(conn, dbName, 'scale_records', 'legacy_product_id', 'INT UNSIGNED NULL AFTER product_id');
  await addColumn(conn, dbName, 'scale_records', 'legacy_status', 'CHAR(1) NULL AFTER in_range');
  await addColumn(conn, dbName, 'scale_records', 'duplicate_label', 'TINYINT(1) NOT NULL DEFAULT 0 AFTER pallet_id');
  await addColumn(conn, dbName, 'scale_records', 'stock_posted_at', 'DATETIME NULL AFTER duplicate_label');
  await addColumn(conn, dbName, 'scale_records', 'stock_quantity', 'DECIMAL(14,4) NULL AFTER stock_posted_at');
  await addColumn(conn, dbName, 'scale_records', 'stock_movement_id', 'INT UNSIGNED NULL AFTER stock_quantity');
  await addColumn(conn, dbName, 'scale_records', 'stock_posted_by', 'INT UNSIGNED NULL AFTER stock_movement_id');
  await makeNullable(conn, dbName, 'scale_records', 'weighed_at', 'DATETIME NULL');
  await makeNullable(conn, dbName, 'scale_records', 'in_range', 'TINYINT(1) NULL');
  await ensureDecimalScale(conn, dbName, 'scale_records', 'real_weight', 'DECIMAL(14,4) NOT NULL DEFAULT 0', 4);
  await ensureVarcharLength(conn, dbName, 'scale_records', 'lot_number', 'VARCHAR(100) NULL', 100);
  await addIndex(conn, dbName, 'scale_records', 'uq_scale_records_legacy', 'UNIQUE KEY `uq_scale_records_legacy` (`legacy_id`)');
  await addIndex(conn, dbName, 'scale_records', 'uq_scale_records_source_key', 'UNIQUE KEY `uq_scale_records_source_key` (`source_key`)');
  await addIndex(conn, dbName, 'scale_records', 'idx_scale_records_legacy_product', 'KEY `idx_scale_records_legacy_product` (`legacy_product_id`)');
  await addIndex(conn, dbName, 'scale_records', 'idx_scale_records_duplicate', 'KEY `idx_scale_records_duplicate` (`duplicate_label`, `weighed_at`)');
  await addIndex(conn, dbName, 'scale_records', 'idx_scale_records_stock', 'KEY `idx_scale_records_stock` (`stock_posted_at`, `weighed_at`)');
  await addIndex(conn, dbName, 'scale_records', 'idx_scale_records_product_lot', 'KEY `idx_scale_records_product_lot` (`product_id`, `lot_number`)');
  await conn.query('INSERT IGNORE INTO scale_sync_state (id) VALUES (1)');
  await conn.query('INSERT IGNORE INTO scale_ingest_state (id) VALUES (1)');
  await conn.query('INSERT IGNORE INTO scale_monitor_state (id) VALUES (1)');

  // ------------------------------------------------------------------- POS
  await addColumn(conn, dbName, 'pos_locations', 'legacy_pos_number', 'INT UNSIGNED NULL AFTER name');
  await addIndex(conn, dbName, 'pos_locations', 'uq_pos_locations_legacy', 'UNIQUE KEY `uq_pos_locations_legacy` (`legacy_pos_number`)');
  await addColumn(conn, dbName, 'pos_sales', 'legacy_id', 'INT UNSIGNED NULL AFTER id');
  await addColumn(conn, dbName, 'pos_sales', 'agent_sale_id', 'VARCHAR(64) NULL AFTER legacy_id');
  await addIndex(conn, dbName, 'pos_sales', 'uq_pos_sales_agent', 'UNIQUE KEY `uq_pos_sales_agent` (`agent_sale_id`)');
  await addColumn(conn, dbName, 'pos_sales', 'agent_cash_session_id', 'VARCHAR(64) NULL AFTER agent_sale_id');
  await addIndex(conn, dbName, 'pos_sales', 'idx_pos_sales_agent_cash', 'KEY `idx_pos_sales_agent_cash` (`agent_cash_session_id`)');
  await addColumn(conn, dbName, 'pos_agent_cash_sessions', 'location_code', 'VARCHAR(20) NULL AFTER station_id');
  await addColumn(conn, dbName, 'pos_import_runs', 'run_type', "ENUM('manual','scheduled') NOT NULL DEFAULT 'manual' AFTER status");
  await addColumn(conn, dbName, 'pos_sales', 'ticket_id', 'INT UNSIGNED NULL AFTER ticket_number');
  await addColumn(conn, dbName, 'pos_sales', 'legacy_customer_id', 'INT UNSIGNED NULL AFTER customer_name');
  await addColumn(conn, dbName, 'pos_sales', 'imported_at', 'TIMESTAMP NULL AFTER created_by');
  await addIndex(conn, dbName, 'pos_sales', 'uq_pos_sales_legacy', 'UNIQUE KEY `uq_pos_sales_legacy` (`legacy_id`)');
  await addIndex(conn, dbName, 'pos_sales', 'idx_pos_sales_customer', 'KEY `idx_pos_sales_customer` (`legacy_customer_id`)');
  await addIndex(conn, dbName, 'pos_sales', 'idx_pos_sales_ticket_id', 'KEY `idx_pos_sales_ticket_id` (`ticket_id`)');
  const [saleDateColumns] = await conn.query(
    `SELECT DATA_TYPE AS data_type
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'pos_sales' AND COLUMN_NAME = 'sale_date'
      LIMIT 1`,
    [dbName],
  );
  if (saleDateColumns.length && String(saleDateColumns[0].data_type || saleDateColumns[0].DATA_TYPE).toLowerCase() !== 'datetime') {
    await conn.query('ALTER TABLE pos_sales MODIFY COLUMN sale_date DATETIME NOT NULL');
    console.log('[migrate] changed pos_sales.sale_date to DATETIME');
  }
  await addColumn(conn, dbName, 'pos_sale_items', 'legacy_id', 'INT UNSIGNED NULL AFTER id');
  await addColumn(conn, dbName, 'pos_sale_items', 'legacy_product_id', 'INT UNSIGNED NULL AFTER product_id');
  await makeNullable(conn, dbName, 'pos_sale_items', 'product_id', 'INT UNSIGNED NULL');
  await addIndex(conn, dbName, 'pos_sale_items', 'uq_pos_sale_items_legacy', 'UNIQUE KEY `uq_pos_sale_items_legacy` (`legacy_id`)');
  await addIndex(conn, dbName, 'pos_sale_items', 'idx_pos_sale_items_legacy_product', 'KEY `idx_pos_sale_items_legacy_product` (`legacy_product_id`)');
  await conn.query(
    `INSERT IGNORE INTO internal_supplies (code, name, unit, sort_order)
     VALUES
       ('BOLSA', 'Bolsas', 'un', 10),
       ('CINTA', 'Cinta adhesiva', 'un', 20),
       ('ROLLO_FISCAL', 'Rollo de papel para impresora fiscal', 'un', 30)`,
  );

  // Production component quantities keep four decimals through BOM definition,
  // production requirements, floor consumption and stock.
  const quantityColumns = [
    ['bom_items', 'quantity', 'DECIMAL(14,4) NOT NULL DEFAULT 1'],
    ['production_order_requirements', 'quantity_required', 'DECIMAL(14,4) NOT NULL DEFAULT 0'],
    ['production_order_requirements', 'quantity_allocated', 'DECIMAL(14,4) NOT NULL DEFAULT 0'],
    ['production_order_requirements', 'quantity_consumed', 'DECIMAL(14,4) NOT NULL DEFAULT 0'],
    ['production_order_requirements', 'shortage_qty', 'DECIMAL(14,4) NOT NULL DEFAULT 0'],
    ['production_order_materials', 'quantity_required', 'DECIMAL(14,4) NOT NULL DEFAULT 0'],
    ['production_order_materials', 'quantity_consumed', 'DECIMAL(14,4) NOT NULL DEFAULT 0'],
    ['production_line_inputs', 'quantity', 'DECIMAL(14,4) NOT NULL DEFAULT 0'],
    ['production_line_inputs', 'stock_quantity', 'DECIMAL(14,4) NOT NULL DEFAULT 0'],
    ['production_line_inputs', 'class_quantity', 'DECIMAL(14,4) NULL'],
    ['products', 'stock_qty', 'DECIMAL(14,4) NOT NULL DEFAULT 0'],
    ['stock_movements', 'quantity', 'DECIMAL(14,4) NOT NULL DEFAULT 0'],
  ];
  for (const [table, column, definition] of quantityColumns) {
    await ensureDecimalScale(conn, dbName, table, column, definition, 4);
  }

  // --------------------------------------------------------------- ARBA COT
  await addColumn(conn, dbName, 'products', 'cot_nomenclature_code', 'VARCHAR(6) NULL AFTER plu');
  await addColumn(conn, dbName, 'carriers', 'tax_id', 'VARCHAR(20) NULL AFTER license_plate');
  await addColumn(conn, dbName, 'deliveries', 'cot_departure_date', 'DATE NULL AFTER carrier_license_plate');
  await addColumn(conn, dbName, 'deliveries', 'cot_departure_time', 'CHAR(4) NULL AFTER cot_departure_date');
  const cotAddressColumns = [
    ['customers', 'cot_name', 'VARCHAR(50) NULL AFTER vat_situation'],
    ['customers', 'cot_destination_gtin', 'VARCHAR(20) NULL AFTER cot_name'],
    ['customers', 'cot_street', 'VARCHAR(100) NULL AFTER cot_destination_gtin'],
    ['customers', 'cot_street_number', 'VARCHAR(10) NULL AFTER cot_street'],
    ['customers', 'cot_address_complement', 'VARCHAR(5) NULL AFTER cot_street_number'],
    ['customers', 'cot_floor', 'VARCHAR(3) NULL AFTER cot_address_complement'],
    ['customers', 'cot_apartment', 'VARCHAR(4) NULL AFTER cot_floor'],
    ['customers', 'cot_neighborhood', 'VARCHAR(30) NULL AFTER cot_apartment'],
    ['customers', 'cot_postal_code', 'VARCHAR(10) NULL AFTER cot_neighborhood'],
    ['customers', 'cot_city', 'VARCHAR(100) NULL AFTER cot_postal_code'],
    ['customers', 'cot_province_code', 'CHAR(1) NULL AFTER cot_city'],
    ['customer_warehouses', 'cot_destination_gtin', 'VARCHAR(20) NULL AFTER country'],
    ['customer_warehouses', 'cot_street', 'VARCHAR(100) NULL AFTER cot_destination_gtin'],
    ['customer_warehouses', 'cot_street_number', 'VARCHAR(10) NULL AFTER cot_street'],
    ['customer_warehouses', 'cot_address_complement', 'VARCHAR(5) NULL AFTER cot_street_number'],
    ['customer_warehouses', 'cot_floor', 'VARCHAR(3) NULL AFTER cot_address_complement'],
    ['customer_warehouses', 'cot_apartment', 'VARCHAR(4) NULL AFTER cot_floor'],
    ['customer_warehouses', 'cot_neighborhood', 'VARCHAR(30) NULL AFTER cot_apartment'],
    ['customer_warehouses', 'cot_postal_code', 'VARCHAR(10) NULL AFTER cot_neighborhood'],
    ['customer_warehouses', 'cot_city', 'VARCHAR(100) NULL AFTER cot_postal_code'],
    ['customer_warehouses', 'cot_province_code', 'CHAR(1) NULL AFTER cot_city'],
  ];
  for (const [table, column, definition] of cotAddressColumns) {
    await addColumn(conn, dbName, table, column, definition);
  }
  await addColumn(conn, dbName, 'cot_batches', 'sent_at', 'DATETIME NULL AFTER error_message');
  await conn.query('INSERT IGNORE INTO cot_settings (id) VALUES (1)');

  // Sales orders that were partially delivered can be finalized manually.
  await ensureEnumValue(
    conn,
    dbName,
    'sales_orders',
    'status',
    'finalized',
    "ENUM('draft','confirmed','partially_delivered','delivered','cancelled','finalized') NOT NULL DEFAULT 'draft'",
  );

  // ------------------------------------------------------------ VAT books
  await addColumn(
    conn,
    dbName,
    'purchase_invoices',
    'currency_code',
    "CHAR(3) NOT NULL DEFAULT 'ARS' AFTER total",
  );
  await addColumn(
    conn,
    dbName,
    'purchase_invoices',
    'exchange_rate',
    'DECIMAL(14,6) NOT NULL DEFAULT 1.000000 AFTER currency_code',
  );
  await addColumn(
    conn,
    dbName,
    'pos_locations',
    'fiscal_point_of_sale',
    'INT UNSIGNED NULL AFTER legacy_pos_number',
  );
  await addColumn(conn, dbName, 'pos_sales', 'customer_doc_type', 'VARCHAR(10) NULL AFTER customer_name');
  await addColumn(conn, dbName, 'pos_sales', 'customer_doc_number', 'VARCHAR(60) NULL AFTER customer_doc_type');
  await addColumn(conn, dbName, 'pos_sales', 'customer_vat_situation', 'VARCHAR(10) NULL AFTER customer_doc_number');
  await addColumn(
    conn,
    dbName,
    'payment_adjustments',
    'withholding_date',
    'DATE NULL AFTER reference',
  );
}

async function main() {
  const dbName = config.db.database;
  assertSafeIdentifier(dbName);

  let tunnel = null;
  let host = config.db.host;
  let port = config.db.port;

  if (config.db.ssh.enabled) {
    tunnel = await createSshTunnel({
      host: config.db.ssh.host,
      port: config.db.ssh.port,
      user: config.db.ssh.user,
      password: config.db.ssh.password,
      privateKey: config.db.ssh.privateKey,
      passphrase: config.db.ssh.passphrase,
      remoteHost: config.db.ssh.remoteHost,
      remotePort: config.db.ssh.remotePort,
    });
    host = tunnel.host;
    port = tunnel.port;
  }

  let conn;
  try {
    conn = await mysql.createConnection(
      baseOptions({ host, port, database: undefined, multipleStatements: true }),
    );

    console.log(`[migrate] connected to MySQL at ${host}:${port}`);
    await conn.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    await conn.query(`USE \`${dbName}\``);

    const schemaPath = path.join(__dirname, 'schema.sql');
    const sql = fs.readFileSync(schemaPath, 'utf8');
    await conn.query(sql);
    console.log(`[migrate] schema applied to "${dbName}"`);

    await upgradeSchema(conn, dbName);

    const [tables] = await conn.query('SHOW TABLES');
    console.log(`[migrate] ${tables.length} tables ready`);
  } finally {
    if (conn) await conn.end().catch(() => {});
    if (tunnel) await tunnel.close();
  }
}

main().catch((err) => {
  console.error('[migrate] failed:', err.message);
  process.exitCode = 1;
});
