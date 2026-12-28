-- ---------------------------------------------------------------------------
-- WerpWeb ERP – schema (MySQL 8+)
-- All tables are created with IF NOT EXISTS so the migration is repeatable.
-- ---------------------------------------------------------------------------

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS users (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name          VARCHAR(120) NOT NULL,
  email         VARCHAR(190) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role          ENUM('admin','manager','staff') NOT NULL DEFAULT 'staff',
  is_active     TINYINT(1) NOT NULL DEFAULT 1,
  last_login_at DATETIME NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS settings (
  skey       VARCHAR(80) NOT NULL,
  svalue     TEXT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (skey)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS customers (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  customer_no    VARCHAR(30) NOT NULL,
  agent_customer_id VARCHAR(64) NULL,
  company_name   VARCHAR(180) NOT NULL,
  contact_name   VARCHAR(150) NULL,
  email          VARCHAR(190) NULL,
  phone          VARCHAR(40) NULL,
  website        VARCHAR(190) NULL,
  address_line1  VARCHAR(190) NULL,
  address_line2  VARCHAR(190) NULL,
  city           VARCHAR(100) NULL,
  state          VARCHAR(100) NULL,
  postal_code    VARCHAR(20) NULL,
  country        VARCHAR(100) NULL,
  tax_id         VARCHAR(60) NULL,
  tax_id_type    ENUM('CUIT','CUIL','DNI') NOT NULL DEFAULT 'CUIT',
  vat_situation  ENUM('RI','RM','CF','EX') NOT NULL DEFAULT 'RI',
  cot_name       VARCHAR(50) NULL,
  cot_destination_gtin VARCHAR(20) NULL,
  cot_street     VARCHAR(100) NULL,
  cot_street_number VARCHAR(10) NULL,
  cot_address_complement VARCHAR(5) NULL,
  cot_floor      VARCHAR(3) NULL,
  cot_apartment  VARCHAR(4) NULL,
  cot_neighborhood VARCHAR(30) NULL,
  cot_postal_code VARCHAR(10) NULL,
  cot_city       VARCHAR(100) NULL,
  cot_province_code CHAR(1) NULL,
  payment_terms  VARCHAR(60) NOT NULL DEFAULT 'Net 30',
  credit_limit   DECIMAL(14,2) NOT NULL DEFAULT 0,
  status         ENUM('active','inactive') NOT NULL DEFAULT 'active',
  notes          TEXT NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_customers_no (customer_no),
  UNIQUE KEY uq_customers_agent (agent_customer_id),
  KEY idx_customers_name (company_name),
  KEY idx_customers_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS customer_warehouses (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  customer_id    INT UNSIGNED NOT NULL,
  code           VARCHAR(30) NULL,
  name           VARCHAR(180) NOT NULL,
  contact_name   VARCHAR(150) NULL,
  email          VARCHAR(190) NULL,
  phone          VARCHAR(40) NULL,
  address_line1  VARCHAR(190) NULL,
  address_line2  VARCHAR(190) NULL,
  city           VARCHAR(100) NULL,
  state          VARCHAR(100) NULL,
  postal_code    VARCHAR(20) NULL,
  country        VARCHAR(100) NULL,
  cot_destination_gtin VARCHAR(20) NULL,
  cot_street     VARCHAR(100) NULL,
  cot_street_number VARCHAR(10) NULL,
  cot_address_complement VARCHAR(5) NULL,
  cot_floor      VARCHAR(3) NULL,
  cot_apartment  VARCHAR(4) NULL,
  cot_neighborhood VARCHAR(30) NULL,
  cot_postal_code VARCHAR(10) NULL,
  cot_city       VARCHAR(100) NULL,
  cot_province_code CHAR(1) NULL,
  status         ENUM('active','inactive') NOT NULL DEFAULT 'active',
  notes          TEXT NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_customer_warehouse_code (customer_id, code),
  KEY idx_customer_warehouses_customer (customer_id),
  KEY idx_customer_warehouses_status (status),
  CONSTRAINT fk_customer_warehouses_customer FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS suppliers (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  supplier_no    VARCHAR(30) NOT NULL,
  company_name   VARCHAR(180) NOT NULL,
  contact_name   VARCHAR(150) NULL,
  email          VARCHAR(190) NULL,
  phone          VARCHAR(40) NULL,
  website        VARCHAR(190) NULL,
  address_line1  VARCHAR(190) NULL,
  address_line2  VARCHAR(190) NULL,
  city           VARCHAR(100) NULL,
  state          VARCHAR(100) NULL,
  postal_code    VARCHAR(20) NULL,
  country        VARCHAR(100) NULL,
  tax_id         VARCHAR(60) NULL,
  tax_id_type    ENUM('CUIT','CUIL','DNI') NOT NULL DEFAULT 'CUIT',
  vat_situation  ENUM('RI','RM','EX') NOT NULL DEFAULT 'RI',
  payment_terms  VARCHAR(60) NOT NULL DEFAULT 'Net 30',
  default_vat_rate   DECIMAL(5,2) NOT NULL DEFAULT 0,
  default_levy_rate  DECIMAL(5,2) NOT NULL DEFAULT 0,
  status         ENUM('active','inactive') NOT NULL DEFAULT 'active',
  notes          TEXT NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_suppliers_no (supplier_no),
  KEY idx_suppliers_name (company_name),
  KEY idx_suppliers_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fiscal_document_types (
  code       SMALLINT UNSIGNED NOT NULL,
  name       VARCHAR(255) NOT NULL,
  active     TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vat_rates (
  code       CHAR(4) NOT NULL,
  rate       DECIMAL(5,2) NOT NULL,
  name       VARCHAR(60) NOT NULL,
  active     TINYINT(1) NOT NULL DEFAULT 1,
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (code),
  KEY idx_vat_rates_rate (rate)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employees (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_no     VARCHAR(30) NOT NULL,
  clock_id        VARCHAR(40) NULL,
  first_name      VARCHAR(100) NOT NULL,
  last_name       VARCHAR(100) NOT NULL,
  dni             VARCHAR(20) NULL,
  cuil            VARCHAR(20) NULL,
  birth_date      DATE NULL,
  email           VARCHAR(190) NULL,
  phone           VARCHAR(40) NULL,
  job_title       VARCHAR(120) NULL,
  department      VARCHAR(120) NULL,
  employment_type ENUM('full_time','part_time','contract','intern') NOT NULL DEFAULT 'full_time',
  worker_type     ENUM('employee','contractor') NOT NULL DEFAULT 'employee',
  hire_date       DATE NULL,
  end_date        DATE NULL,
  contract_end_date DATE NULL,
  salary          DECIMAL(12,2) NOT NULL DEFAULT 0,
  address         VARCHAR(255) NULL,
  emergency_contact_name VARCHAR(150) NULL,
  emergency_contact_phone VARCHAR(40) NULL,
  emergency_contact_relationship VARCHAR(80) NULL,
  status          ENUM('active','on_leave','inactive') NOT NULL DEFAULT 'active',
  notes           TEXT NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_employees_no (employee_no),
  UNIQUE KEY uq_employees_clock_id (clock_id),
  UNIQUE KEY uq_employees_dni (dni),
  UNIQUE KEY uq_employees_cuil (cuil),
  KEY idx_employees_name (last_name, first_name),
  KEY idx_employees_worker_type (worker_type),
  KEY idx_employees_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employee_vacations (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id INT UNSIGNED NOT NULL,
  start_date  DATE NOT NULL,
  end_date    DATE NOT NULL,
  notes       VARCHAR(500) NULL,
  created_by  INT UNSIGNED NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_employee_vacations_employee (employee_id),
  KEY idx_employee_vacations_dates (start_date, end_date),
  CONSTRAINT fk_employee_vacations_employee FOREIGN KEY (employee_id)
    REFERENCES employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_employee_vacations_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS contractor_payrolls (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  payroll_no   VARCHAR(30) NOT NULL,
  payroll_date DATE NOT NULL,
  notes        VARCHAR(500) NULL,
  total_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  created_by   INT UNSIGNED NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_contractor_payrolls_no (payroll_no),
  KEY idx_contractor_payrolls_date (payroll_date),
  CONSTRAINT fk_contractor_payrolls_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS contractor_payroll_items (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  payroll_id  INT UNSIGNED NOT NULL,
  employee_id INT UNSIGNED NOT NULL,
  amount      DECIMAL(14,2) NOT NULL DEFAULT 0,
  concept     VARCHAR(255) NOT NULL,
  sort_order  INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_contractor_payroll_items_employee (payroll_id, employee_id),
  KEY idx_contractor_payroll_items_payroll (payroll_id),
  KEY idx_contractor_payroll_items_employee (employee_id),
  CONSTRAINT fk_contractor_payroll_items_payroll FOREIGN KEY (payroll_id)
    REFERENCES contractor_payrolls (id) ON DELETE CASCADE,
  CONSTRAINT fk_contractor_payroll_items_employee FOREIGN KEY (employee_id)
    REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employee_additional_payments (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_no   VARCHAR(30) NOT NULL,
  payment_date DATE NOT NULL,
  notes        VARCHAR(500) NULL,
  total_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  created_by   INT UNSIGNED NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_employee_additional_payments_no (payment_no),
  KEY idx_employee_additional_payments_date (payment_date),
  CONSTRAINT fk_employee_additional_payments_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employee_additional_payment_items (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_id  INT UNSIGNED NOT NULL,
  employee_id INT UNSIGNED NOT NULL,
  amount      DECIMAL(14,2) NOT NULL DEFAULT 0,
  concept     VARCHAR(255) NOT NULL,
  sort_order  INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_employee_additional_payment_items_employee (payment_id, employee_id),
  KEY idx_employee_additional_payment_items_payment (payment_id),
  KEY idx_employee_additional_payment_items_employee (employee_id),
  CONSTRAINT fk_employee_additional_payment_items_payment FOREIGN KEY (payment_id)
    REFERENCES employee_additional_payments (id) ON DELETE CASCADE,
  CONSTRAINT fk_employee_additional_payment_items_employee FOREIGN KEY (employee_id)
    REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employee_payroll_receipts (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  receipt_no        VARCHAR(60) NULL,
  employee_id       INT UNSIGNED NOT NULL,
  receipt_type      ENUM('salary','aguinaldo','vacation','other') NOT NULL DEFAULT 'salary',
  period_year       SMALLINT UNSIGNED NOT NULL,
  period_month      TINYINT UNSIGNED NOT NULL,
  receipt_date      DATE NOT NULL,
  due_date          DATE NULL,
  gross_amount      DECIMAL(14,2) NOT NULL DEFAULT 0,
  deductions_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  extras_amount     DECIMAL(14,2) NOT NULL DEFAULT 0,
  net_amount        DECIMAL(14,2) NOT NULL DEFAULT 0,
  notes             VARCHAR(500) NULL,
  created_by        INT UNSIGNED NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_employee_payroll_receipts_employee (employee_id),
  KEY idx_employee_payroll_receipts_period (period_year, period_month),
  KEY idx_employee_payroll_receipts_date (receipt_date),
  KEY idx_employee_payroll_receipts_type (receipt_type),
  CONSTRAINT fk_employee_payroll_receipts_employee FOREIGN KEY (employee_id)
    REFERENCES employees (id) ON DELETE RESTRICT,
  CONSTRAINT fk_employee_payroll_receipts_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employee_payroll_payments (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  receipt_id   INT UNSIGNED NOT NULL,
  payment_date DATE NOT NULL,
  amount       DECIMAL(14,2) NOT NULL DEFAULT 0,
  method       ENUM('cash','bank_transfer','check','other') NOT NULL DEFAULT 'bank_transfer',
  reference    VARCHAR(120) NULL,
  notes        VARCHAR(255) NULL,
  created_by   INT UNSIGNED NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_employee_payroll_payments_receipt (receipt_id),
  KEY idx_employee_payroll_payments_date (payment_date),
  CONSTRAINT fk_employee_payroll_payments_receipt FOREIGN KEY (receipt_id)
    REFERENCES employee_payroll_receipts (id) ON DELETE CASCADE,
  CONSTRAINT fk_employee_payroll_payments_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS shifts (
  id                       INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name                     VARCHAR(120) NOT NULL,
  start_time               TIME NOT NULL,
  end_time                 TIME NOT NULL,
  work_days                SET('mon','tue','wed','thu','fri','sat','sun') NOT NULL,
  grace_minutes            INT UNSIGNED NOT NULL DEFAULT 10,
  early_leave_grace_minutes INT UNSIGNED NOT NULL DEFAULT 10,
  status                   ENUM('active','inactive') NOT NULL DEFAULT 'active',
  notes                    VARCHAR(500) NULL,
  created_at               TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at               TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_shifts_name (name),
  KEY idx_shifts_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employee_shift_assignments (
  id                              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id                     INT UNSIGNED NOT NULL,
  shift_id                        INT UNSIGNED NOT NULL,
  effective_from                  DATE NOT NULL,
  effective_to                    DATE NULL,
  grace_minutes_override          INT UNSIGNED NULL,
  early_leave_grace_minutes_override INT UNSIGNED NULL,
  notes                           VARCHAR(500) NULL,
  created_at                      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at                      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_esa_employee_start (employee_id, effective_from),
  KEY idx_esa_employee (employee_id, effective_from),
  KEY idx_esa_shift (shift_id),
  CONSTRAINT fk_esa_employee FOREIGN KEY (employee_id)
    REFERENCES employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_esa_shift FOREIGN KEY (shift_id)
    REFERENCES shifts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS attendance_records (
  id                         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id                INT UNSIGNED NOT NULL,
  work_date                  DATE NOT NULL,
  clock_in                   DATETIME NULL,
  clock_out                  DATETIME NULL,
  shift_id                   INT UNSIGNED NULL,
  shift_name                 VARCHAR(120) NULL,
  scheduled_start            TIME NULL,
  scheduled_end              TIME NULL,
  expected_minutes           INT UNSIGNED NOT NULL DEFAULT 0,
  worked_minutes             INT UNSIGNED NULL,
  late_minutes               INT UNSIGNED NOT NULL DEFAULT 0,
  early_leave_minutes        INT UNSIGNED NOT NULL DEFAULT 0,
  overtime_minutes           INT UNSIGNED NOT NULL DEFAULT 0,
  grace_minutes              INT UNSIGNED NOT NULL DEFAULT 0,
  early_leave_grace_minutes  INT UNSIGNED NOT NULL DEFAULT 0,
  punctuality                ENUM('on_time','late','early_leave','late_early','incomplete','day_off','unscheduled') NOT NULL DEFAULT 'unscheduled',
  source                     ENUM('manual','import','web','mixed') NOT NULL DEFAULT 'manual',
  punch_count                INT UNSIGNED NOT NULL DEFAULT 0,
  notes                      VARCHAR(500) NULL,
  created_by                 INT UNSIGNED NULL,
  created_at                 TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at                 TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_attendance_employee_date (employee_id, work_date),
  KEY idx_attendance_date (work_date),
  KEY idx_attendance_shift (shift_id),
  CONSTRAINT fk_attendance_employee FOREIGN KEY (employee_id)
    REFERENCES employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_attendance_shift FOREIGN KEY (shift_id)
    REFERENCES shifts (id) ON DELETE SET NULL,
  CONSTRAINT fk_attendance_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS attendance_punches (
  id                    INT UNSIGNED NOT NULL AUTO_INCREMENT,
  attendance_record_id  INT UNSIGNED NOT NULL,
  punch_at              DATETIME NOT NULL,
  source                ENUM('manual','import','web') NOT NULL DEFAULT 'manual',
  site_id               INT UNSIGNED NULL,
  latitude              DECIMAL(10,7) NULL,
  longitude             DECIMAL(10,7) NULL,
  accuracy_m            INT UNSIGNED NULL,
  distance_m            INT UNSIGNED NULL,
  location_status       ENUM('ok','outside','denied','unavailable','no_geofence') NULL,
  ip_address            VARCHAR(45) NULL,
  user_agent            VARCHAR(255) NULL,
  created_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_attendance_punches_record (attendance_record_id, punch_at),
  KEY idx_attendance_punches_site (site_id, punch_at),
  CONSTRAINT fk_attendance_punches_record FOREIGN KEY (attendance_record_id)
    REFERENCES attendance_records (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS product_categories (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name        VARCHAR(120) NOT NULL,
  description VARCHAR(255) NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_categories_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS brands (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name        VARCHAR(120) NOT NULL,
  description VARCHAR(255) NULL,
  website     VARCHAR(190) NULL,
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_brands_name (name),
  KEY idx_brands_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS products (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  sku           VARCHAR(50) NOT NULL,
  old_id        INT UNSIGNED NULL,
  name          VARCHAR(180) NOT NULL,
  category_id   INT UNSIGNED NULL,
  brand_id      INT UNSIGNED NULL,
  supplier_id   INT UNSIGNED NULL,
  ean13         VARCHAR(13) NULL,
  dun14         VARCHAR(14) NULL,
  plu           INT UNSIGNED NULL,
  cot_nomenclature_code VARCHAR(6) NULL,
  units_per_pack   INT UNSIGNED NOT NULL DEFAULT 1,
  packs_per_pallet INT UNSIGNED NULL,
  lead_time_days   INT UNSIGNED NOT NULL DEFAULT 0,
  min_order_qty    DECIMAL(14,3) NOT NULL DEFAULT 0,
  order_multiple   DECIMAL(14,3) NOT NULL DEFAULT 0,
  sold_by_weight   TINYINT(1) NOT NULL DEFAULT 0,
  weight_kg        DECIMAL(14,3) NOT NULL DEFAULT 0,
  type          ENUM('finished_good','for_sale','raw_material','consumable','service') NOT NULL DEFAULT 'finished_good',
  unit          VARCHAR(20) NOT NULL DEFAULT 'pcs',
  cost_gross_price DECIMAL(14,2) NOT NULL DEFAULT 0,
  cost_vat_rate    DECIMAL(5,2) NOT NULL DEFAULT 0,
  cost_levy_rate   DECIMAL(5,2) NOT NULL DEFAULT 0,
  cost_price    DECIMAL(14,2) NOT NULL DEFAULT 0,
  sale_gross_price DECIMAL(14,2) NOT NULL DEFAULT 0,
  sale_vat_rate    DECIMAL(5,2) NOT NULL DEFAULT 0,
  sale_price    DECIMAL(14,2) NOT NULL DEFAULT 0,
  stock_qty     DECIMAL(14,4) NOT NULL DEFAULT 0,
  reorder_level DECIMAL(14,3) NOT NULL DEFAULT 0,
  warehouse_rack VARCHAR(4) NULL,
  is_sellable   TINYINT(1) NOT NULL DEFAULT 1,
  is_purchasable TINYINT(1) NOT NULL DEFAULT 1,
  is_manufactured TINYINT(1) NOT NULL DEFAULT 0,
  track_stock   TINYINT(1) NOT NULL DEFAULT 1,
  status        ENUM('active','inactive') NOT NULL DEFAULT 'active',
  description   TEXT NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_products_sku (sku),
  UNIQUE KEY uq_products_ean13 (ean13),
  UNIQUE KEY uq_products_dun14 (dun14),
  UNIQUE KEY uq_products_plu (plu),
  KEY idx_products_name (name),
  KEY idx_products_old_id (old_id),
  KEY idx_products_type (type),
  KEY idx_products_category (category_id),
  KEY idx_products_brand (brand_id),
  KEY idx_products_supplier (supplier_id),
  CONSTRAINT fk_products_category FOREIGN KEY (category_id)
    REFERENCES product_categories (id) ON DELETE SET NULL,
  CONSTRAINT fk_products_brand FOREIGN KEY (brand_id)
    REFERENCES brands (id) ON DELETE SET NULL,
  CONSTRAINT fk_products_supplier FOREIGN KEY (supplier_id)
    REFERENCES suppliers (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS product_plu_codes (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id  INT UNSIGNED NOT NULL,
  plu         INT UNSIGNED NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_plu_codes_plu (plu),
  KEY idx_product_plu_codes_product (product_id),
  CONSTRAINT fk_product_plu_codes_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS customer_product_codes (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  customer_id INT UNSIGNED NOT NULL,
  product_id  INT UNSIGNED NOT NULL,
  code        VARCHAR(80) NOT NULL,
  description VARCHAR(255) NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_customer_product_code (customer_id, product_id),
  KEY idx_customer_product_codes_code (code),
  CONSTRAINT fk_cpc_customer FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE CASCADE,
  CONSTRAINT fk_cpc_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Material classes: a BOM requirement can point to a functional material
-- class instead of a single product. Class members are interchangeable
-- products with a priority and a conversion factor to the class unit.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS material_classes (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code        VARCHAR(30) NOT NULL,
  name        VARCHAR(150) NOT NULL,
  unit        VARCHAR(20) NOT NULL DEFAULT 'unit',
  allow_mix   TINYINT(1) NOT NULL DEFAULT 1,
  cost_method ENUM('priority','average','lowest','highest') NOT NULL DEFAULT 'priority',
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  is_bottom_film TINYINT(1) NOT NULL DEFAULT 0,
  is_top_film    TINYINT(1) NOT NULL DEFAULT 0,
  coil_quantity  DECIMAL(14,3) NOT NULL DEFAULT 0,
  notes       VARCHAR(500) NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_material_classes_code (code),
  UNIQUE KEY uq_material_classes_name (name),
  KEY idx_material_classes_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS material_class_members (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  class_id          INT UNSIGNED NOT NULL,
  product_id        INT UNSIGNED NOT NULL,
  priority          INT NOT NULL DEFAULT 100,
  conversion_factor DECIMAL(18,6) NOT NULL DEFAULT 1,
  status            ENUM('active','inactive') NOT NULL DEFAULT 'active',
  notes             VARCHAR(255) NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_material_class_member (class_id, product_id),
  KEY idx_material_class_members_priority (class_id, priority),
  KEY idx_material_class_members_product (product_id),
  CONSTRAINT fk_material_class_members_class FOREIGN KEY (class_id)
    REFERENCES material_classes (id) ON DELETE CASCADE,
  CONSTRAINT fk_material_class_members_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS machines (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name          VARCHAR(80) NOT NULL,
  full_name     VARCHAR(255) NOT NULL,
  serial_number VARCHAR(120) NULL,
  machine_type  ENUM('portioning','thermoforming','weighing_labeling','other') NOT NULL DEFAULT 'other',
  status        ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_machines_name (name),
  KEY idx_machines_type (machine_type),
  KEY idx_machines_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS production_lines (
  id                        INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code                      VARCHAR(30) NOT NULL,
  name                      VARCHAR(80) NOT NULL,
  thermoformer_machine_id   INT UNSIGNED NULL,
  status                    ENUM('active','inactive') NOT NULL DEFAULT 'active',
  sort_order                INT NOT NULL DEFAULT 0,
  created_at                TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at                TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_production_lines_code (code),
  UNIQUE KEY uq_production_lines_name (name),
  KEY idx_production_lines_thermoformer (thermoformer_machine_id),
  KEY idx_production_lines_status (status),
  CONSTRAINT fk_production_lines_thermoformer FOREIGN KEY (thermoformer_machine_id)
    REFERENCES machines (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS boms (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id INT UNSIGNED NOT NULL,
  name       VARCHAR(180) NOT NULL,
  version    VARCHAR(20) NOT NULL DEFAULT 'v1',
  output_qty DECIMAL(14,3) NOT NULL DEFAULT 1,
  status     ENUM('draft','active','archived') NOT NULL DEFAULT 'draft',
  notes      TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_boms_product_version (product_id, version),
  KEY idx_boms_status (status),
  CONSTRAINT fk_boms_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bom_items (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  bom_id            INT UNSIGNED NOT NULL,
  component_id      INT UNSIGNED NULL,
  material_class_id INT UNSIGNED NULL,
  quantity          DECIMAL(14,4) NOT NULL DEFAULT 1,
  scrap_percent     DECIMAL(5,2) NOT NULL DEFAULT 0,
  sort_order        INT NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bom_component (bom_id, component_id),
  UNIQUE KEY uq_bom_material_class (bom_id, material_class_id),
  KEY idx_bom_items_class (material_class_id),
  CONSTRAINT fk_bom_items_bom FOREIGN KEY (bom_id)
    REFERENCES boms (id) ON DELETE CASCADE,
  CONSTRAINT fk_bom_items_component FOREIGN KEY (component_id)
    REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT fk_bom_items_class FOREIGN KEY (material_class_id)
    REFERENCES material_classes (id) ON DELETE RESTRICT,
  CONSTRAINT chk_bom_items_source CHECK (
    (component_id IS NULL) <> (material_class_id IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sales_orders (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_no       VARCHAR(30) NOT NULL,
  customer_id    INT UNSIGNED NOT NULL,
  customer_order_no VARCHAR(60) NULL,
  customer_warehouse_id INT UNSIGNED NULL,
  order_date     DATE NOT NULL,
  expected_date  DATE NULL,
  docking_station VARCHAR(60) NULL,
  reception_at   DATETIME NULL,
  status         ENUM('draft','confirmed','partially_delivered','delivered','cancelled','finalized') NOT NULL DEFAULT 'draft',
  subtotal       DECIMAL(14,2) NOT NULL DEFAULT 0,
  discount_total DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_total      DECIMAL(14,2) NOT NULL DEFAULT 0,
  total          DECIMAL(14,2) NOT NULL DEFAULT 0,
  notes          TEXT NULL,
  created_by     INT UNSIGNED NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sales_orders_no (order_no),
  KEY idx_sales_orders_customer (customer_id),
  KEY idx_sales_orders_warehouse (customer_warehouse_id),
  KEY idx_sales_orders_status (status),
  KEY idx_sales_orders_date (order_date),
  CONSTRAINT fk_sales_orders_customer FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE RESTRICT,
  CONSTRAINT fk_sales_orders_warehouse FOREIGN KEY (customer_warehouse_id)
    REFERENCES customer_warehouses (id) ON DELETE RESTRICT,
  CONSTRAINT fk_sales_orders_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sales_order_items (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id    INT UNSIGNED NOT NULL,
  product_id  INT UNSIGNED NOT NULL,
  description VARCHAR(255) NULL,
  quantity    DECIMAL(14,3) NOT NULL DEFAULT 0,
  weight_per_unit DECIMAL(14,3) NOT NULL DEFAULT 0,
  total_weight    DECIMAL(14,3) NOT NULL DEFAULT 0,
  delivered_qty DECIMAL(14,3) NOT NULL DEFAULT 0,
  unit_price  DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_rate    DECIMAL(5,2) NOT NULL DEFAULT 0,
  vat_code    CHAR(4) NULL,
  line_total  DECIMAL(14,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_sales_order_items_order (order_id),
  KEY idx_sales_order_items_vat_code (vat_code),
  CONSTRAINT fk_soi_order FOREIGN KEY (order_id)
    REFERENCES sales_orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_soi_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT fk_soi_vat_code FOREIGN KEY (vat_code)
    REFERENCES vat_rates (code) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_orders (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_no       VARCHAR(30) NOT NULL,
  supplier_id    INT UNSIGNED NOT NULL,
  order_date     DATE NOT NULL,
  expected_date  DATE NULL,
  status         ENUM('draft','confirmed','partially_received','received','cancelled') NOT NULL DEFAULT 'draft',
  subtotal       DECIMAL(14,2) NOT NULL DEFAULT 0,
  discount_total DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_total      DECIMAL(14,2) NOT NULL DEFAULT 0,
  total          DECIMAL(14,2) NOT NULL DEFAULT 0,
  notes          TEXT NULL,
  created_by     INT UNSIGNED NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_purchase_orders_no (order_no),
  KEY idx_purchase_orders_supplier (supplier_id),
  KEY idx_purchase_orders_status (status),
  KEY idx_purchase_orders_date (order_date),
  CONSTRAINT fk_purchase_orders_supplier FOREIGN KEY (supplier_id)
    REFERENCES suppliers (id) ON DELETE RESTRICT,
  CONSTRAINT fk_purchase_orders_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id     INT UNSIGNED NOT NULL,
  product_id   INT UNSIGNED NOT NULL,
  description  VARCHAR(255) NULL,
  quantity     DECIMAL(14,3) NOT NULL DEFAULT 0,
  weight_per_unit DECIMAL(14,3) NOT NULL DEFAULT 0,
  total_weight    DECIMAL(14,3) NOT NULL DEFAULT 0,
  received_qty DECIMAL(14,3) NOT NULL DEFAULT 0,
  unit_price   DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_rate     DECIMAL(5,2) NOT NULL DEFAULT 0,
  vat_code     CHAR(4) NULL,
  line_total   DECIMAL(14,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_purchase_order_items_order (order_id),
  KEY idx_purchase_order_items_vat_code (vat_code),
  CONSTRAINT fk_poi_order FOREIGN KEY (order_id)
    REFERENCES purchase_orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_poi_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT fk_poi_vat_code FOREIGN KEY (vat_code)
    REFERENCES vat_rates (code) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS carriers (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  company_name  VARCHAR(120) NOT NULL,
  driver_name   VARCHAR(120) NULL,
  driver_id     VARCHAR(40) NULL,
  license_plate VARCHAR(20) NULL,
  tax_id        VARCHAR(20) NULL,
  phone         VARCHAR(40) NULL,
  email         VARCHAR(180) NULL,
  status        ENUM('active','inactive') NOT NULL DEFAULT 'active',
  notes         VARCHAR(500) NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_carriers_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Government-issued CAI authorizations for packing slips. Each authorization
-- covers a contiguous numeric range for one five-digit series/prefix.
CREATE TABLE IF NOT EXISTS cai_authorizations (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  cai_number  VARCHAR(60) NOT NULL,
  prefix      CHAR(5) NOT NULL,
  range_start INT UNSIGNED NOT NULL,
  range_end   INT UNSIGNED NOT NULL,
  next_number INT UNSIGNED NOT NULL,
  status      ENUM('active','exhausted','cancelled') NOT NULL DEFAULT 'active',
  expiry_date DATE NULL,
  notes       VARCHAR(500) NULL,
  created_by  INT UNSIGNED NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cai_authorizations_number (cai_number),
  KEY idx_cai_authorizations_status (status, created_at),
  KEY idx_cai_authorizations_range (prefix, range_start, range_end),
  CONSTRAINT fk_cai_authorizations_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS deliveries (
  id                    INT UNSIGNED NOT NULL AUTO_INCREMENT,
  delivery_no           VARCHAR(30) NOT NULL,
  packing_slip_no       VARCHAR(14) NULL,
  cai_authorization_id  INT UNSIGNED NULL,
  cai_number            VARCHAR(60) NULL,
  cot                   VARCHAR(80) NULL,
  sales_order_id        INT UNSIGNED NULL,
  customer_id           INT UNSIGNED NULL,
  supplier_id           INT UNSIGNED NULL,
  delivery_date         DATE NOT NULL,
  carrier               VARCHAR(120) NULL,
  carrier_id            INT UNSIGNED NULL,
  carrier_driver_name   VARCHAR(120) NULL,
  carrier_driver_id     VARCHAR(40) NULL,
  carrier_license_plate VARCHAR(20) NULL,
  cot_departure_date    DATE NULL,
  cot_departure_time    CHAR(4) NULL,
  tracking_number       VARCHAR(120) NULL,
  status                ENUM('pending','shipped','delivered','cancelled') NOT NULL DEFAULT 'pending',
  stock_posted          TINYINT(1) NOT NULL DEFAULT 0,
  notes                 TEXT NULL,
  created_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_deliveries_no (delivery_no),
  UNIQUE KEY uq_deliveries_packing_slip (packing_slip_no),
  KEY idx_deliveries_order (sales_order_id),
  KEY idx_deliveries_customer (customer_id),
  KEY idx_deliveries_supplier (supplier_id),
  KEY idx_deliveries_status (status),
  KEY idx_deliveries_cai (cai_authorization_id),
  KEY idx_deliveries_carrier (carrier_id),
  CONSTRAINT fk_deliveries_order FOREIGN KEY (sales_order_id)
    REFERENCES sales_orders (id) ON DELETE SET NULL,
  CONSTRAINT fk_deliveries_customer FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE RESTRICT,
  CONSTRAINT fk_deliveries_supplier FOREIGN KEY (supplier_id)
    REFERENCES suppliers (id) ON DELETE RESTRICT,
  CONSTRAINT fk_deliveries_cai FOREIGN KEY (cai_authorization_id)
    REFERENCES cai_authorizations (id) ON DELETE SET NULL,
  CONSTRAINT fk_deliveries_carrier FOREIGN KEY (carrier_id)
    REFERENCES carriers (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delivery_items (
  id                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  delivery_id         INT UNSIGNED NOT NULL,
  sales_order_item_id INT UNSIGNED NULL,
  product_id          INT UNSIGNED NULL,
  description         VARCHAR(255) NULL,
  unit                VARCHAR(20) NULL,
  quantity            DECIMAL(14,3) NOT NULL DEFAULT 0,
  slip_pallets        DECIMAL(14,3) NOT NULL DEFAULT 0,
  slip_boxes          DECIMAL(14,3) NOT NULL DEFAULT 0,
  slip_units          DECIMAL(14,3) NOT NULL DEFAULT 0,
  slip_weight_kg      DECIMAL(14,3) NOT NULL DEFAULT 0,
  lot_number          VARCHAR(60) NULL,
  expiry_date         DATE NULL,
  PRIMARY KEY (id),
  KEY idx_delivery_items_delivery (delivery_id),
  CONSTRAINT fk_di_delivery FOREIGN KEY (delivery_id)
    REFERENCES deliveries (id) ON DELETE CASCADE,
  CONSTRAINT fk_di_so_item FOREIGN KEY (sales_order_item_id)
    REFERENCES sales_order_items (id) ON DELETE SET NULL,
  CONSTRAINT fk_di_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pallet_vouchers (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  voucher_no   VARCHAR(30) NOT NULL,
  delivery_id  INT UNSIGNED NULL,
  customer_id  INT UNSIGNED NOT NULL,
  warehouse_id INT UNSIGNED NULL,
  voucher_date DATE NOT NULL,
  pallet_qty   INT UNSIGNED NOT NULL DEFAULT 0,
  notes        VARCHAR(500) NULL,
  created_by   INT UNSIGNED NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pallet_vouchers_no (voucher_no),
  UNIQUE KEY uq_pallet_vouchers_delivery (delivery_id),
  KEY idx_pallet_vouchers_customer_warehouse (customer_id, warehouse_id),
  KEY idx_pallet_vouchers_date (voucher_date),
  CONSTRAINT fk_pallet_vouchers_delivery FOREIGN KEY (delivery_id)
    REFERENCES deliveries (id) ON DELETE SET NULL,
  CONSTRAINT fk_pallet_vouchers_customer FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pallet_vouchers_warehouse FOREIGN KEY (warehouse_id)
    REFERENCES customer_warehouses (id) ON DELETE SET NULL,
  CONSTRAINT fk_pallet_vouchers_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pallet_voucher_returns (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  voucher_id  INT UNSIGNED NOT NULL,
  return_date DATE NOT NULL,
  quantity    INT UNSIGNED NOT NULL DEFAULT 0,
  notes       VARCHAR(500) NULL,
  created_by  INT UNSIGNED NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_pallet_voucher_returns_voucher (voucher_id),
  CONSTRAINT fk_pallet_voucher_returns_voucher FOREIGN KEY (voucher_id)
    REFERENCES pallet_vouchers (id) ON DELETE CASCADE,
  CONSTRAINT fk_pallet_voucher_returns_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sales_invoices (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_no     VARCHAR(30) NOT NULL,
  document_type_code SMALLINT UNSIGNED NULL,
  cae            VARCHAR(14) NULL,
  cae_expiry_date DATE NULL,
  cbu            VARCHAR(22) NULL,
  transfer_option ENUM('ADC','SCA') NULL,
  payment_expiry_date DATE NULL,
  sales_order_id INT UNSIGNED NULL,
  customer_id    INT UNSIGNED NOT NULL,
  invoice_date   DATE NOT NULL,
  due_date       DATE NULL,
  status         ENUM('draft','sent','paid','overdue','cancelled') NOT NULL DEFAULT 'draft',
  subtotal       DECIMAL(14,2) NOT NULL DEFAULT 0,
  discount_total DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_total      DECIMAL(14,2) NOT NULL DEFAULT 0,
  total          DECIMAL(14,2) NOT NULL DEFAULT 0,
  amount_paid    DECIMAL(14,2) NOT NULL DEFAULT 0,
  notes          TEXT NULL,
  created_by     INT UNSIGNED NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sales_invoices_no (invoice_no),
  KEY idx_sales_invoices_order (sales_order_id),
  KEY idx_sales_invoices_customer (customer_id),
  KEY idx_sales_invoices_status (status),
  KEY idx_sales_invoices_date (invoice_date),
  KEY idx_sales_invoices_fiscal_type (document_type_code),
  CONSTRAINT fk_sales_invoices_order FOREIGN KEY (sales_order_id)
    REFERENCES sales_orders (id) ON DELETE SET NULL,
  CONSTRAINT fk_sales_invoices_customer FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE RESTRICT,
  CONSTRAINT fk_sales_invoices_fiscal_type FOREIGN KEY (document_type_code)
    REFERENCES fiscal_document_types (code) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sales_invoice_deliveries (
  invoice_id  INT UNSIGNED NOT NULL,
  delivery_id INT UNSIGNED NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (invoice_id, delivery_id),
  KEY idx_sales_invoice_deliveries_delivery (delivery_id),
  CONSTRAINT fk_sales_invoice_deliveries_invoice FOREIGN KEY (invoice_id)
    REFERENCES sales_invoices (id) ON DELETE CASCADE,
  CONSTRAINT fk_sales_invoice_deliveries_delivery FOREIGN KEY (delivery_id)
    REFERENCES deliveries (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sales_invoice_relations (
  note_id     INT UNSIGNED NOT NULL,
  invoice_id  INT UNSIGNED NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (note_id, invoice_id),
  KEY idx_sales_invoice_relations_invoice (invoice_id),
  CONSTRAINT fk_sales_invoice_relations_note FOREIGN KEY (note_id)
    REFERENCES sales_invoices (id) ON DELETE CASCADE,
  CONSTRAINT fk_sales_invoice_relations_invoice FOREIGN KEY (invoice_id)
    REFERENCES sales_invoices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sales_invoice_imports (
  id                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_id          INT UNSIGNED NULL,
  source              ENUM('pdf_qr','manual_qr') NOT NULL DEFAULT 'manual_qr',
  issuer_cuit         VARCHAR(20) NULL,
  receiver_doc_type   SMALLINT UNSIGNED NULL,
  receiver_doc_number VARCHAR(20) NULL,
  currency            CHAR(3) NULL,
  exchange_rate       DECIMAL(14,6) NULL,
  raw_payload         JSON NULL,
  qr_url              TEXT NULL,
  warnings            JSON NULL,
  pdf_filename        VARCHAR(255) NULL,
  pdf_sha256          CHAR(64) NULL,
  imported_by         INT UNSIGNED NULL,
  created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_sales_invoice_imports_invoice (invoice_id),
  KEY idx_sales_invoice_imports_created (created_at),
  CONSTRAINT fk_sales_invoice_imports_invoice FOREIGN KEY (invoice_id)
    REFERENCES sales_invoices (id) ON DELETE SET NULL,
  CONSTRAINT fk_sales_invoice_imports_user FOREIGN KEY (imported_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sales_invoice_items (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_id  INT UNSIGNED NOT NULL,
  product_id  INT UNSIGNED NOT NULL,
  description VARCHAR(255) NULL,
  quantity    DECIMAL(14,3) NOT NULL DEFAULT 0,
  weight_per_unit DECIMAL(14,3) NOT NULL DEFAULT 0,
  total_weight    DECIMAL(14,3) NOT NULL DEFAULT 0,
  unit_price  DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_rate    DECIMAL(5,2) NOT NULL DEFAULT 0,
  vat_code    CHAR(4) NULL,
  line_total  DECIMAL(14,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_sii_invoice (invoice_id),
  KEY idx_sii_vat_code (vat_code),
  CONSTRAINT fk_sii_invoice FOREIGN KEY (invoice_id)
    REFERENCES sales_invoices (id) ON DELETE CASCADE,
  CONSTRAINT fk_sii_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT fk_sii_vat_code FOREIGN KEY (vat_code)
    REFERENCES vat_rates (code) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS arca_tokens (
  environment ENUM('homologation','production') NOT NULL,
  service     VARCHAR(20) NOT NULL,
  cuit        VARCHAR(20) NOT NULL,
  certificate_fingerprint CHAR(64) NOT NULL,
  token       TEXT NOT NULL,
  sign        TEXT NOT NULL,
  expires_at  DATETIME NOT NULL,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (environment, service)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS arca_invoice_requests (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_id    INT UNSIGNED NOT NULL,
  environment   VARCHAR(20) NOT NULL,
  point_of_sale INT UNSIGNED NULL,
  cbte_type     INT UNSIGNED NULL,
  cbte_number   INT UNSIGNED NULL,
  status        ENUM('success','rejected','error') NOT NULL DEFAULT 'error',
  result        CHAR(1) NULL,
  cae           VARCHAR(14) NULL,
  cae_expiry_date DATE NULL,
  request_xml   LONGTEXT NULL,
  response_xml  LONGTEXT NULL,
  error_text    TEXT NULL,
  created_by    INT UNSIGNED NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_arca_invoice_requests_invoice (invoice_id, id),
  CONSTRAINT fk_arca_invoice_requests_invoice FOREIGN KEY (invoice_id)
    REFERENCES sales_invoices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tax_levies (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code               VARCHAR(20) NOT NULL,
  name               VARCHAR(150) NOT NULL,
  levy_type          ENUM('levy','withholding') NOT NULL DEFAULT 'levy',
  tax_type           ENUM('iibb','vat','income','municipal','social_security','other') NOT NULL DEFAULT 'other',
  jurisdiction_id    INT UNSIGNED NULL,
  default_percentage DECIMAL(7,4) NOT NULL DEFAULT 0,
  notes              VARCHAR(500) NULL,
  expiry_date        DATE NULL,
  status             ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tax_levies_code (code),
  KEY idx_tax_levies_type (levy_type),
  KEY idx_tax_levies_tax_type (tax_type),
  KEY idx_tax_levies_jurisdiction (jurisdiction_id),
  KEY idx_tax_levies_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS withholdings (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code        VARCHAR(30) NOT NULL,
  name        VARCHAR(150) NOT NULL,
  type        ENUM('tax','commercial','administrative','other') NOT NULL DEFAULT 'other',
  notes       VARCHAR(500) NULL,
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_withholdings_code (code),
  KEY idx_withholdings_type (type),
  KEY idx_withholdings_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS customer_withholdings (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  customer_id    INT UNSIGNED NOT NULL,
  withholding_id INT UNSIGNED NOT NULL,
  percentage     DECIMAL(7,4) NOT NULL DEFAULT 0,
  status         ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_customer_withholding (customer_id, withholding_id),
  KEY idx_customer_withholdings_customer (customer_id),
  KEY idx_customer_withholdings_withholding (withholding_id),
  CONSTRAINT fk_customer_withholdings_customer FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE CASCADE,
  CONSTRAINT fk_customer_withholdings_withholding FOREIGN KEY (withholding_id)
    REFERENCES withholdings (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS customer_tax_withholdings (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  customer_id    INT UNSIGNED NOT NULL,
  tax_levy_id    INT UNSIGNED NOT NULL,
  percentage     DECIMAL(7,4) NOT NULL DEFAULT 0,
  status         ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_customer_tax_withholding (customer_id, tax_levy_id),
  KEY idx_customer_tax_withholdings_customer (customer_id),
  KEY idx_customer_tax_withholdings_levy (tax_levy_id),
  CONSTRAINT fk_customer_tax_withholdings_customer FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE CASCADE,
  CONSTRAINT fk_customer_tax_withholdings_levy FOREIGN KEY (tax_levy_id)
    REFERENCES tax_levies (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS supplier_tax_levies (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  supplier_id    INT UNSIGNED NOT NULL,
  tax_levy_id    INT UNSIGNED NOT NULL,
  percentage     DECIMAL(7,4) NOT NULL DEFAULT 0,
  status         ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_supplier_tax_levy (supplier_id, tax_levy_id),
  KEY idx_supplier_tax_levies_supplier (supplier_id),
  KEY idx_supplier_tax_levies_levy (tax_levy_id),
  CONSTRAINT fk_supplier_tax_levies_supplier FOREIGN KEY (supplier_id)
    REFERENCES suppliers (id) ON DELETE CASCADE,
  CONSTRAINT fk_supplier_tax_levies_levy FOREIGN KEY (tax_levy_id)
    REFERENCES tax_levies (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_concepts (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code        VARCHAR(10) NOT NULL,
  name        VARCHAR(150) NOT NULL,
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_purchase_concepts_code (code),
  KEY idx_purchase_concepts_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_invoices (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  bill_no           VARCHAR(30) NOT NULL,
  document_type_code SMALLINT UNSIGNED NULL,
  concept_id        INT UNSIGNED NULL,
  packing_slip_no   VARCHAR(30) NULL,
  purchase_order_id INT UNSIGNED NULL,
  supplier_id       INT UNSIGNED NOT NULL,
  invoice_date      DATE NOT NULL,
  due_date          DATE NULL,
  status            ENUM('draft','received','paid','overdue','cancelled') NOT NULL DEFAULT 'draft',
  subtotal          DECIMAL(14,2) NOT NULL DEFAULT 0,
  discount_total    DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_total         DECIMAL(14,2) NOT NULL DEFAULT 0,
  levy_total        DECIMAL(14,2) NOT NULL DEFAULT 0,
  total             DECIMAL(14,2) NOT NULL DEFAULT 0,
  currency_code     CHAR(3) NOT NULL DEFAULT 'ARS',
  exchange_rate     DECIMAL(14,6) NOT NULL DEFAULT 1.000000,
  amount_paid       DECIMAL(14,2) NOT NULL DEFAULT 0,
  stock_posted      TINYINT(1) NOT NULL DEFAULT 0,
  stock_skipped     TINYINT(1) NOT NULL DEFAULT 0,
  notes             TEXT NULL,
  created_by        INT UNSIGNED NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_purchase_invoices_no (bill_no),
  KEY idx_purchase_invoices_order (purchase_order_id),
  KEY idx_purchase_invoices_supplier (supplier_id),
  KEY idx_purchase_invoices_status (status),
  KEY idx_purchase_invoices_date (invoice_date),
  KEY idx_purchase_invoices_fiscal_type (document_type_code),
  KEY idx_purchase_invoices_concept (concept_id),
  CONSTRAINT fk_purchase_invoices_order FOREIGN KEY (purchase_order_id)
    REFERENCES purchase_orders (id) ON DELETE SET NULL,
  CONSTRAINT fk_purchase_invoices_supplier FOREIGN KEY (supplier_id)
    REFERENCES suppliers (id) ON DELETE RESTRICT,
  CONSTRAINT fk_purchase_invoices_fiscal_type FOREIGN KEY (document_type_code)
    REFERENCES fiscal_document_types (code) ON DELETE SET NULL,
  CONSTRAINT fk_purchase_invoices_concept FOREIGN KEY (concept_id)
    REFERENCES purchase_concepts (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_invoice_relations (
  note_id     INT UNSIGNED NOT NULL,
  invoice_id  INT UNSIGNED NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (note_id, invoice_id),
  KEY idx_purchase_invoice_relations_invoice (invoice_id),
  CONSTRAINT fk_purchase_invoice_relations_note FOREIGN KEY (note_id)
    REFERENCES purchase_invoices (id) ON DELETE CASCADE,
  CONSTRAINT fk_purchase_invoice_relations_invoice FOREIGN KEY (invoice_id)
    REFERENCES purchase_invoices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_invoice_items (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_id  INT UNSIGNED NOT NULL,
  product_id  INT UNSIGNED NOT NULL,
  description VARCHAR(255) NULL,
  quantity    DECIMAL(14,3) NOT NULL DEFAULT 0,
  weight_per_unit DECIMAL(14,3) NOT NULL DEFAULT 0,
  total_weight    DECIMAL(14,3) NOT NULL DEFAULT 0,
  unit_price  DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_rate    DECIMAL(5,2) NOT NULL DEFAULT 0,
  vat_code    CHAR(4) NULL,
  line_total  DECIMAL(14,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_pii_invoice (invoice_id),
  KEY idx_pii_vat_code (vat_code),
  CONSTRAINT fk_pii_invoice FOREIGN KEY (invoice_id)
    REFERENCES purchase_invoices (id) ON DELETE CASCADE,
  CONSTRAINT fk_pii_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pii_vat_code FOREIGN KEY (vat_code)
    REFERENCES vat_rates (code) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_invoice_levies (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_id  INT UNSIGNED NOT NULL,
  levy_id     INT UNSIGNED NOT NULL,
  code        VARCHAR(20) NOT NULL,
  name        VARCHAR(150) NOT NULL,
  tax_type    ENUM('iibb','vat','income','municipal','social_security','other') NOT NULL DEFAULT 'other',
  jurisdiction_id   INT UNSIGNED NULL,
  jurisdiction_code VARCHAR(20) NULL,
  jurisdiction_name VARCHAR(120) NULL,
  percentage  DECIMAL(7,4) NOT NULL DEFAULT 0,
  base_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  amount      DECIMAL(14,2) NOT NULL DEFAULT 0,
  certificate_number VARCHAR(60) NULL,
  sort_order  INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_purchase_invoice_levies_invoice (invoice_id),
  KEY idx_purchase_invoice_levies_levy (levy_id),
  CONSTRAINT fk_purchase_invoice_levies_invoice FOREIGN KEY (invoice_id)
    REFERENCES purchase_invoices (id) ON DELETE CASCADE,
  CONSTRAINT fk_purchase_invoice_levies_levy FOREIGN KEY (levy_id)
    REFERENCES tax_levies (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Tax reporting configuration. The default jurisdiction supplies the IIBB and
-- municipal rates applied to gross sales; all jurisdictions can receive
-- perceptions and withholdings.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tax_jurisdictions (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code           VARCHAR(20) NOT NULL,
  name           VARCHAR(120) NOT NULL,
  sales_share    DECIMAL(5,2) NOT NULL DEFAULT 0,
  iibb_rate      DECIMAL(5,2) NOT NULL DEFAULT 0,
  municipal_rate DECIMAL(5,2) NOT NULL DEFAULT 0,
  status         ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tax_jurisdictions_code (code),
  UNIQUE KEY uq_tax_jurisdictions_name (name),
  KEY idx_tax_jurisdictions_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Convenio Multilateral coefficients are agreed once per fiscal year. The
-- coefficient assigns a share of the total IIBB tax base (net sales without
-- VAT) to each jurisdiction. tax_jurisdictions.sales_share is the fallback
-- used when no coefficient has been stored for the report year.
CREATE TABLE IF NOT EXISTS tax_jurisdiction_coefficients (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  jurisdiction_id INT UNSIGNED NOT NULL,
  fiscal_year     SMALLINT UNSIGNED NOT NULL,
  coefficient     DECIMAL(5,2) NOT NULL DEFAULT 0,
  notes           VARCHAR(255) NULL,
  created_by      INT UNSIGNED NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tax_coefficient_jurisdiction_year (jurisdiction_id, fiscal_year),
  KEY idx_tax_coefficients_year (fiscal_year),
  CONSTRAINT fk_tax_coefficients_jurisdiction FOREIGN KEY (jurisdiction_id)
    REFERENCES tax_jurisdictions (id) ON DELETE CASCADE,
  CONSTRAINT fk_tax_coefficients_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Telegram bot: account links, one-time linking codes, polling state and an
-- audit trail of commands. The bot is read-only and only exposes production
-- information to linked active users.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS telegram_links (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id          INT UNSIGNED NOT NULL,
  telegram_user_id BIGINT NOT NULL,
  chat_id          BIGINT NOT NULL,
  username         VARCHAR(64) NULL,
  first_name       VARCHAR(120) NULL,
  last_name        VARCHAR(120) NULL,
  linked_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at     DATETIME NULL,
  revoked_at       DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_telegram_links_telegram_user (telegram_user_id),
  KEY idx_telegram_links_user (user_id),
  KEY idx_telegram_links_revoked (revoked_at),
  CONSTRAINT fk_telegram_links_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS telegram_link_codes (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id    INT UNSIGNED NOT NULL,
  code       CHAR(8) NOT NULL,
  expires_at DATETIME NOT NULL,
  used_at    DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_telegram_link_codes_code (code),
  KEY idx_telegram_link_codes_user (user_id),
  KEY idx_telegram_link_codes_expiry (expires_at),
  CONSTRAINT fk_telegram_link_codes_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS telegram_bot_state (
  id             TINYINT UNSIGNED NOT NULL DEFAULT 1,
  last_update_id BIGINT NOT NULL DEFAULT 0,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS telegram_audit_log (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  direction        ENUM('in','out') NOT NULL DEFAULT 'in',
  user_id          INT UNSIGNED NULL,
  telegram_user_id BIGINT NULL,
  chat_id          BIGINT NULL,
  command          VARCHAR(120) NULL,
  success          TINYINT(1) NOT NULL DEFAULT 1,
  response         VARCHAR(500) NULL,
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_telegram_audit_created (created_at),
  KEY idx_telegram_audit_user (user_id),
  CONSTRAINT fk_telegram_audit_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS telegram_notification_preferences (
  user_id         INT UNSIGNED NOT NULL,
  task_reminders  TINYINT(1) NOT NULL DEFAULT 1,
  daily_summary   TINYINT(1) NOT NULL DEFAULT 1,
  weekly_summary  TINYINT(1) NOT NULL DEFAULT 1,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id),
  CONSTRAINT fk_telegram_notification_preferences_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Tracks the last calendar day each scheduled notification was sent so the
-- scheduler stays idempotent across restarts and repeated ticks.
CREATE TABLE IF NOT EXISTS telegram_notification_state (
  notification_key VARCHAR(60) NOT NULL,
  last_sent_on     DATE NULL,
  last_sent_at     DATETIME NULL,
  updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (notification_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tax_settings (
  id                      TINYINT UNSIGNED NOT NULL DEFAULT 1,
  default_jurisdiction_id INT UNSIGNED NULL,
  include_pos_sales       TINYINT(1) NOT NULL DEFAULT 1,
  updated_by              INT UNSIGNED NULL,
  updated_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  CONSTRAINT fk_tax_settings_jurisdiction FOREIGN KEY (default_jurisdiction_id)
    REFERENCES tax_jurisdictions (id) ON DELETE SET NULL,
  CONSTRAINT fk_tax_settings_updated_by FOREIGN KEY (updated_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_invoice_perceptions (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_id      INT UNSIGNED NOT NULL,
  jurisdiction_id INT UNSIGNED NOT NULL,
  amount          DECIMAL(14,2) NOT NULL DEFAULT 0,
  reference       VARCHAR(120) NULL,
  certificate_number VARCHAR(60) NULL,
  notes           VARCHAR(255) NULL,
  created_by      INT UNSIGNED NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_purchase_invoice_perceptions_invoice (invoice_id),
  KEY idx_purchase_invoice_perceptions_jurisdiction (jurisdiction_id),
  CONSTRAINT fk_purchase_invoice_perceptions_invoice FOREIGN KEY (invoice_id)
    REFERENCES purchase_invoices (id) ON DELETE CASCADE,
  CONSTRAINT fk_purchase_invoice_perceptions_jurisdiction FOREIGN KEY (jurisdiction_id)
    REFERENCES tax_jurisdictions (id) ON DELETE RESTRICT,
  CONSTRAINT fk_purchase_invoice_perceptions_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payments (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_no        VARCHAR(30) NOT NULL,
  direction         ENUM('customer','supplier') NOT NULL,
  customer_id       INT UNSIGNED NULL,
  supplier_id       INT UNSIGNED NULL,
  payment_date      DATE NOT NULL,
  reference         VARCHAR(120) NULL,
  method_total      DECIMAL(14,2) NOT NULL DEFAULT 0,
  credit_total      DECIMAL(14,2) NOT NULL DEFAULT 0,
  debit_total       DECIMAL(14,2) NOT NULL DEFAULT 0,
  withholding_total DECIMAL(14,2) NOT NULL DEFAULT 0,
  total_amount      DECIMAL(14,2) NOT NULL DEFAULT 0,
  applied_amount    DECIMAL(14,2) NOT NULL DEFAULT 0,
  unapplied_amount  DECIMAL(14,2) NOT NULL DEFAULT 0,
  notes             TEXT NULL,
  created_by        INT UNSIGNED NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_payments_no (payment_no),
  KEY idx_payments_direction (direction),
  KEY idx_payments_customer (customer_id),
  KEY idx_payments_supplier (supplier_id),
  KEY idx_payments_date (payment_date),
  KEY idx_payments_created_by (created_by),
  CONSTRAINT chk_payments_party CHECK (
    (direction = 'customer' AND customer_id IS NOT NULL AND supplier_id IS NULL) OR
    (direction = 'supplier' AND supplier_id IS NOT NULL AND customer_id IS NULL)
  ),
  CONSTRAINT fk_payments_customer FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE RESTRICT,
  CONSTRAINT fk_payments_supplier FOREIGN KEY (supplier_id)
    REFERENCES suppliers (id) ON DELETE RESTRICT,
  CONSTRAINT fk_payments_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_allocations (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_id   INT UNSIGNED NOT NULL,
  invoice_type ENUM('sales','purchase') NOT NULL,
  invoice_id   INT UNSIGNED NOT NULL,
  invoice_no   VARCHAR(30) NOT NULL,
  amount       DECIMAL(14,2) NOT NULL DEFAULT 0,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_payment_allocation (payment_id, invoice_type, invoice_id),
  KEY idx_payment_allocations_payment (payment_id),
  KEY idx_payment_allocations_invoice (invoice_type, invoice_id),
  CONSTRAINT fk_payment_allocations_payment FOREIGN KEY (payment_id)
    REFERENCES payments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_methods (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_id INT UNSIGNED NOT NULL,
  method     ENUM('cash','bank_transfer','own_check','endorsed_check','other') NOT NULL,
  amount     DECIMAL(14,2) NOT NULL DEFAULT 0,
  reference  VARCHAR(120) NULL,
  bank_name  VARCHAR(120) NULL,
  check_date DATE NULL,
  notes      VARCHAR(255) NULL,
  sort_order INT NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_payment_methods_payment (payment_id),
  CONSTRAINT fk_payment_methods_payment FOREIGN KEY (payment_id)
    REFERENCES payments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_adjustments (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_id      INT UNSIGNED NOT NULL,
  kind            ENUM('credit_note','debit_note','withholding') NOT NULL,
  tax_type        ENUM('none','iibb','vat','income','municipal','social_security','other') NOT NULL DEFAULT 'none',
  jurisdiction_id INT UNSIGNED NULL,
  tax_levy_id     INT UNSIGNED NULL,
  amount          DECIMAL(14,2) NOT NULL DEFAULT 0,
  percentage      DECIMAL(7,4) NOT NULL DEFAULT 0,
  reference       VARCHAR(120) NULL,
  withholding_date DATE NULL,
  certificate_number VARCHAR(60) NULL,
  notes           VARCHAR(255) NULL,
  sort_order      INT NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_payment_adjustments_payment (payment_id),
  KEY idx_payment_adjustments_jurisdiction (jurisdiction_id),
  KEY idx_payment_adjustments_tax_levy (tax_levy_id),
  CONSTRAINT fk_payment_adjustments_payment FOREIGN KEY (payment_id)
    REFERENCES payments (id) ON DELETE CASCADE,
  CONSTRAINT fk_payment_adjustments_jurisdiction FOREIGN KEY (jurisdiction_id)
    REFERENCES tax_jurisdictions (id) ON DELETE SET NULL,
  CONSTRAINT fk_payment_adjustments_tax_levy FOREIGN KEY (tax_levy_id)
    REFERENCES tax_levies (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Checks received from customers or issued/endorsed to suppliers.
-- A check keeps its own lifecycle and audit trail, independently of the
-- payment that brought it in or the payment where it was endorsed.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS checks (
  id                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  check_no            VARCHAR(30) NOT NULL,
  check_number        VARCHAR(60) NULL,
  bank_name           VARCHAR(120) NULL,
  drawer_name         VARCHAR(150) NULL,
  amount              DECIMAL(14,2) NOT NULL DEFAULT 0,
  entry_type          ENUM('received','issued') NOT NULL DEFAULT 'received',
  status              ENUM('available','deposited','endorsed','negotiated','paid','rejected','expired') NOT NULL DEFAULT 'available',
  customer_id         INT UNSIGNED NULL,
  supplier_id         INT UNSIGNED NULL,
  issue_date          DATE NULL,
  due_date            DATE NULL,
  received_date       DATE NULL,
  deposited_bank      VARCHAR(120) NULL,
  deposited_date      DATE NULL,
  endorsed_date       DATE NULL,
  settled_date        DATE NULL,
  received_payment_id INT UNSIGNED NULL,
  issued_payment_id   INT UNSIGNED NULL,
  source              ENUM('manual','payment') NOT NULL DEFAULT 'manual',
  notes               TEXT NULL,
  created_by          INT UNSIGNED NULL,
  created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_checks_no (check_no),
  KEY idx_checks_status (status),
  KEY idx_checks_entry_type (entry_type),
  KEY idx_checks_customer (customer_id),
  KEY idx_checks_supplier (supplier_id),
  KEY idx_checks_dates (issue_date, due_date),
  KEY idx_checks_received_payment (received_payment_id),
  KEY idx_checks_issued_payment (issued_payment_id),
  KEY idx_checks_created_by (created_by),
  CONSTRAINT fk_checks_customer FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE SET NULL,
  CONSTRAINT fk_checks_supplier FOREIGN KEY (supplier_id)
    REFERENCES suppliers (id) ON DELETE SET NULL,
  CONSTRAINT fk_checks_received_payment FOREIGN KEY (received_payment_id)
    REFERENCES payments (id) ON DELETE SET NULL,
  CONSTRAINT fk_checks_issued_payment FOREIGN KEY (issued_payment_id)
    REFERENCES payments (id) ON DELETE SET NULL,
  CONSTRAINT fk_checks_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS check_history (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  check_id    INT UNSIGNED NOT NULL,
  event       ENUM('created','updated','deposited','endorsed','negotiated','paid','rejected','expired','reopened','linked','unlinked') NOT NULL,
  from_status ENUM('available','deposited','endorsed','negotiated','paid','rejected','expired') NULL,
  to_status   ENUM('available','deposited','endorsed','negotiated','paid','rejected','expired') NULL,
  event_date  DATE NOT NULL,
  notes       VARCHAR(500) NULL,
  user_id     INT UNSIGNED NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_check_history_check (check_id, created_at),
  KEY idx_check_history_date (event_date),
  CONSTRAINT fk_check_history_check FOREIGN KEY (check_id)
    REFERENCES checks (id) ON DELETE CASCADE,
  CONSTRAINT fk_check_history_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Bank accounts for our own company and for customers/suppliers. The owner is
-- polymorphic because one table stores all three kinds of account.
CREATE TABLE IF NOT EXISTS bank_accounts (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_type     ENUM('company','customer','supplier') NOT NULL,
  owner_id       INT UNSIGNED NULL,
  bank_name      VARCHAR(120) NOT NULL,
  account_number VARCHAR(60) NULL,
  cbu            VARCHAR(22) NULL,
  alias          VARCHAR(60) NULL,
  notes          VARCHAR(500) NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bank_accounts_cbu (cbu),
  UNIQUE KEY uq_bank_accounts_alias (alias),
  KEY idx_bank_accounts_owner (owner_type, owner_id),
  KEY idx_bank_accounts_bank (bank_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Management finance: cost structure and profitability analysis.
-- These tables are a management-accounting layer, not a statutory ledger.
-- All analytical amounts are stored net of recoverable VAT.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS cost_centers (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name        VARCHAR(120) NOT NULL,
  code        VARCHAR(30) NULL,
  description VARCHAR(255) NULL,
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cost_centers_name (name),
  KEY idx_cost_centers_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cost_categories (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name        VARCHAR(120) NOT NULL,
  description VARCHAR(255) NULL,
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cost_categories_name (name),
  KEY idx_cost_categories_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cost_items (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name              VARCHAR(180) NOT NULL,
  category_id       INT UNSIGNED NULL,
  cost_center_id    INT UNSIGNED NULL,
  behavior          ENUM('fixed','variable','semi_variable','stepped') NOT NULL DEFAULT 'fixed',
  amount            DECIMAL(14,2) NOT NULL DEFAULT 0,
  frequency         ENUM('monthly','quarterly','annual','one_off') NOT NULL DEFAULT 'monthly',
  driver_type       ENUM('unit','revenue_percent','material_percent','invoice','pallet','labor_hour') NULL,
  driver_rate       DECIMAL(14,4) NOT NULL DEFAULT 0,
  scope_type        ENUM('company','product','category') NOT NULL DEFAULT 'company',
  scope_product_id  INT UNSIGNED NULL,
  scope_category_id INT UNSIGNED NULL,
  amount_basis      ENUM('net','gross') NOT NULL DEFAULT 'net',
  vat_rate          DECIMAL(5,2) NOT NULL DEFAULT 0,
  vat_recoverable   TINYINT(1) NOT NULL DEFAULT 1,
  is_non_cash       TINYINT(1) NOT NULL DEFAULT 0,
  payment_days      INT NOT NULL DEFAULT 0,
  payment_day       TINYINT UNSIGNED NULL,
  effective_from    DATE NOT NULL,
  effective_to      DATE NULL,
  supplier_id       INT UNSIGNED NULL,
  notes             TEXT NULL,
  status            ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_by        INT UNSIGNED NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_cost_items_category (category_id),
  KEY idx_cost_items_center (cost_center_id),
  KEY idx_cost_items_behavior (behavior),
  KEY idx_cost_items_status (status),
  KEY idx_cost_items_effective (effective_from, effective_to),
  KEY idx_cost_items_scope_product (scope_product_id),
  KEY idx_cost_items_scope_category (scope_category_id),
  CONSTRAINT fk_cost_items_category FOREIGN KEY (category_id)
    REFERENCES cost_categories (id) ON DELETE SET NULL,
  CONSTRAINT fk_cost_items_center FOREIGN KEY (cost_center_id)
    REFERENCES cost_centers (id) ON DELETE SET NULL,
  CONSTRAINT fk_cost_items_scope_product FOREIGN KEY (scope_product_id)
    REFERENCES products (id) ON DELETE SET NULL,
  CONSTRAINT fk_cost_items_scope_category FOREIGN KEY (scope_category_id)
    REFERENCES product_categories (id) ON DELETE SET NULL,
  CONSTRAINT fk_cost_items_supplier FOREIGN KEY (supplier_id)
    REFERENCES suppliers (id) ON DELETE SET NULL,
  CONSTRAINT fk_cost_items_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cost_actuals (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  cost_item_id INT UNSIGNED NOT NULL,
  period       CHAR(7) NOT NULL,
  amount       DECIMAL(14,2) NOT NULL DEFAULT 0,
  source       ENUM('manual','import','invoice') NOT NULL DEFAULT 'manual',
  notes        VARCHAR(500) NULL,
  created_by   INT UNSIGNED NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cost_actuals_item_period (cost_item_id, period),
  KEY idx_cost_actuals_period (period),
  CONSTRAINT fk_cost_actuals_item FOREIGN KEY (cost_item_id)
    REFERENCES cost_items (id) ON DELETE CASCADE,
  CONSTRAINT fk_cost_actuals_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS planning_scenarios (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name           VARCHAR(180) NOT NULL,
  description    VARCHAR(500) NULL,
  start_period   CHAR(7) NOT NULL,
  horizon_months TINYINT UNSIGNED NOT NULL DEFAULT 6,
  status         ENUM('draft','active','locked','archived') NOT NULL DEFAULT 'draft',
  assumptions    JSON NULL,
  created_by     INT UNSIGNED NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_planning_scenarios_status (status),
  KEY idx_planning_scenarios_start (start_period),
  CONSTRAINT fk_planning_scenarios_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scenario_sales_lines (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  scenario_id  INT UNSIGNED NOT NULL,
  product_id   INT UNSIGNED NOT NULL,
  customer_id  INT UNSIGNED NULL,
  period       CHAR(7) NOT NULL,
  quantity     DECIMAL(14,3) NOT NULL DEFAULT 0,
  unit_price   DECIMAL(14,2) NOT NULL DEFAULT 0,
  discount_pct DECIMAL(5,2) NOT NULL DEFAULT 0,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_scenario_sales_lines_scenario (scenario_id, period),
  KEY idx_scenario_sales_lines_product (product_id),
  KEY idx_scenario_sales_lines_customer (customer_id),
  CONSTRAINT fk_scenario_sales_lines_scenario FOREIGN KEY (scenario_id)
    REFERENCES planning_scenarios (id) ON DELETE CASCADE,
  CONSTRAINT fk_scenario_sales_lines_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT fk_scenario_sales_lines_customer FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scenario_cost_overrides (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  scenario_id  INT UNSIGNED NOT NULL,
  cost_item_id INT UNSIGNED NOT NULL,
  amount       DECIMAL(14,2) NULL,
  driver_rate  DECIMAL(14,4) NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_scenario_cost_override (scenario_id, cost_item_id),
  CONSTRAINT fk_scenario_cost_overrides_scenario FOREIGN KEY (scenario_id)
    REFERENCES planning_scenarios (id) ON DELETE CASCADE,
  CONSTRAINT fk_scenario_cost_overrides_item FOREIGN KEY (cost_item_id)
    REFERENCES cost_items (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Cash flow: company cash accounts, planned movements and actual snapshots.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS cash_accounts (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name            VARCHAR(120) NOT NULL,
  type            ENUM('bank','cash','card','other') NOT NULL DEFAULT 'bank',
  bank_name       VARCHAR(120) NULL,
  account_number  VARCHAR(60) NULL,
  currency        VARCHAR(3) NOT NULL DEFAULT 'USD',
  opening_balance DECIMAL(14,2) NOT NULL DEFAULT 0,
  opening_date    DATE NULL,
  status          ENUM('active','inactive') NOT NULL DEFAULT 'active',
  notes           VARCHAR(500) NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cash_accounts_name (name),
  KEY idx_cash_accounts_status (status),
  KEY idx_cash_accounts_type (type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cash_events (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name        VARCHAR(180) NOT NULL,
  direction   ENUM('inflow','outflow') NOT NULL,
  category    ENUM('sales','purchases','payroll','tax','loan','capex','variable_cost','other_income','other')
              NOT NULL DEFAULT 'other',
  amount      DECIMAL(14,2) NOT NULL DEFAULT 0,
  event_date  DATE NOT NULL,
  recurrence  ENUM('one_off','monthly','quarterly','annual') NOT NULL DEFAULT 'one_off',
  end_date    DATE NULL,
  account_id  INT UNSIGNED NULL,
  status      ENUM('planned','actual') NOT NULL DEFAULT 'planned',
  notes       VARCHAR(500) NULL,
  created_by  INT UNSIGNED NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_cash_events_date (event_date),
  KEY idx_cash_events_direction (direction),
  KEY idx_cash_events_status (status),
  KEY idx_cash_events_category (category),
  CONSTRAINT fk_cash_events_account FOREIGN KEY (account_id)
    REFERENCES cash_accounts (id) ON DELETE SET NULL,
  CONSTRAINT fk_cash_events_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cash_snapshots (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id    INT UNSIGNED NOT NULL,
  snapshot_date DATE NOT NULL,
  balance       DECIMAL(14,2) NOT NULL DEFAULT 0,
  notes         VARCHAR(500) NULL,
  created_by    INT UNSIGNED NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cash_snapshots_account_date (account_id, snapshot_date),
  KEY idx_cash_snapshots_date (snapshot_date),
  CONSTRAINT fk_cash_snapshots_account FOREIGN KEY (account_id)
    REFERENCES cash_accounts (id) ON DELETE CASCADE,
  CONSTRAINT fk_cash_snapshots_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cash_flow_settings (
  id                        TINYINT UNSIGNED NOT NULL DEFAULT 1,
  minimum_cash_buffer       DECIMAL(14,2) NOT NULL DEFAULT 0,
  collection_rate_current   DECIMAL(5,2) NOT NULL DEFAULT 100,
  collection_rate_1_30      DECIMAL(5,2) NOT NULL DEFAULT 90,
  collection_rate_31_60     DECIMAL(5,2) NOT NULL DEFAULT 75,
  collection_rate_61_90     DECIMAL(5,2) NOT NULL DEFAULT 50,
  collection_rate_90_plus   DECIMAL(5,2) NOT NULL DEFAULT 25,
  collection_delay_current  INT UNSIGNED NOT NULL DEFAULT 0,
  collection_delay_1_30     INT UNSIGNED NOT NULL DEFAULT 15,
  collection_delay_31_60    INT UNSIGNED NOT NULL DEFAULT 30,
  collection_delay_61_90    INT UNSIGNED NOT NULL DEFAULT 45,
  collection_delay_90_plus  INT UNSIGNED NOT NULL DEFAULT 60,
  payment_delay_days        INT UNSIGNED NOT NULL DEFAULT 0,
  week_start_day            TINYINT UNSIGNED NOT NULL DEFAULT 1,
  updated_by                INT UNSIGNED NULL,
  updated_at                TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  CONSTRAINT fk_cash_flow_settings_updated_by FOREIGN KEY (updated_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS production_orders (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  production_no  VARCHAR(30) NOT NULL,
  sales_order_id INT UNSIGNED NULL,
  -- Legacy single-BOM columns kept nullable for older databases. New orders
  -- store their output products and batches in production_order_lines.
  bom_id         INT UNSIGNED NULL,
  product_id     INT UNSIGNED NULL,
  lot_number     VARCHAR(60) NULL,
  expiry_date    DATE NULL,
  quantity       DECIMAL(14,3) NULL,
  start_date     DATE NULL,
  due_date       DATE NULL,
  status         ENUM('planned','released','in_progress','completed','cancelled') NOT NULL DEFAULT 'planned',
  completed_at   DATETIME NULL,
  completion_type ENUM('full','partial') NULL,
  notes          TEXT NULL,
  created_by     INT UNSIGNED NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_production_orders_no (production_no),
  KEY idx_production_orders_status (status),
  KEY idx_production_orders_order (sales_order_id),
  KEY idx_production_orders_product (product_id),
  KEY idx_production_orders_expiry (expiry_date),
  CONSTRAINT fk_production_orders_order FOREIGN KEY (sales_order_id)
    REFERENCES sales_orders (id) ON DELETE SET NULL,
  CONSTRAINT fk_production_orders_bom FOREIGN KEY (bom_id)
    REFERENCES boms (id) ON DELETE RESTRICT,
  CONSTRAINT fk_production_orders_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT fk_production_orders_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS production_order_sales_orders (
  production_order_id INT UNSIGNED NOT NULL,
  sales_order_id      INT UNSIGNED NOT NULL,
  sort_order          INT NOT NULL DEFAULT 0,
  PRIMARY KEY (production_order_id, sales_order_id),
  KEY idx_poso_sales_order (sales_order_id),
  CONSTRAINT fk_poso_production_order FOREIGN KEY (production_order_id)
    REFERENCES production_orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_poso_sales_order FOREIGN KEY (sales_order_id)
    REFERENCES sales_orders (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS production_order_lines (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  production_order_id INT UNSIGNED NOT NULL,
  bom_id             INT UNSIGNED NOT NULL,
  product_id         INT UNSIGNED NOT NULL,
  quantity           DECIMAL(14,3) NOT NULL DEFAULT 0,
  lot_number         VARCHAR(60) NULL,
  expiry_date        DATE NULL,
  notes              TEXT NULL,
  status             ENUM('open','closed') NOT NULL DEFAULT 'open',
  closed_at          DATETIME NULL,
  closed_quantity    DECIMAL(14,3) NULL,
  closed_unit        ENUM('kg','boxes') NULL,
  sort_order         INT NOT NULL DEFAULT 0,
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_production_order_lines_bom (production_order_id, bom_id),
  KEY idx_production_order_lines_order (production_order_id),
  KEY idx_production_order_lines_product (product_id),
  CONSTRAINT fk_production_order_lines_order FOREIGN KEY (production_order_id)
    REFERENCES production_orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_production_order_lines_bom FOREIGN KEY (bom_id)
    REFERENCES boms (id) ON DELETE RESTRICT,
  CONSTRAINT fk_production_order_lines_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS production_order_requirements (
  id                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  production_order_id INT UNSIGNED NOT NULL,
  material_class_id   INT UNSIGNED NULL,
  component_id        INT UNSIGNED NULL,
  unit                VARCHAR(20) NOT NULL DEFAULT 'unit',
  quantity_required   DECIMAL(14,4) NOT NULL DEFAULT 0,
  quantity_allocated  DECIMAL(14,4) NOT NULL DEFAULT 0,
  quantity_consumed   DECIMAL(14,4) NOT NULL DEFAULT 0,
  shortage_qty        DECIMAL(14,4) NOT NULL DEFAULT 0,
  source_count        INT UNSIGNED NOT NULL DEFAULT 1,
  sort_order          INT NOT NULL DEFAULT 0,
  created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_por_class (production_order_id, material_class_id),
  UNIQUE KEY uq_por_component (production_order_id, component_id),
  KEY idx_por_order (production_order_id),
  KEY idx_por_class (material_class_id),
  CONSTRAINT fk_por_order FOREIGN KEY (production_order_id)
    REFERENCES production_orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_por_class FOREIGN KEY (material_class_id)
    REFERENCES material_classes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_por_component FOREIGN KEY (component_id)
    REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT chk_por_source CHECK (
    (material_class_id IS NULL) <> (component_id IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS production_order_materials (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  production_order_id INT UNSIGNED NOT NULL,
  requirement_id    INT UNSIGNED NULL,
  material_class_id INT UNSIGNED NULL,
  component_id      INT UNSIGNED NOT NULL,
  quantity_required DECIMAL(14,4) NOT NULL DEFAULT 0,
  quantity_consumed DECIMAL(14,4) NOT NULL DEFAULT 0,
  source_count      INT UNSIGNED NOT NULL DEFAULT 1,
  priority          INT NOT NULL DEFAULT 0,
  conversion_factor DECIMAL(18,6) NOT NULL DEFAULT 1,
  unit_cost         DECIMAL(14,2) NOT NULL DEFAULT 0,
  is_substitute     TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_pom_order (production_order_id),
  KEY idx_pom_requirement (requirement_id),
  KEY idx_pom_class (material_class_id),
  CONSTRAINT fk_pom_order FOREIGN KEY (production_order_id)
    REFERENCES production_orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_pom_requirement FOREIGN KEY (requirement_id)
    REFERENCES production_order_requirements (id) ON DELETE CASCADE,
  CONSTRAINT fk_pom_class FOREIGN KEY (material_class_id)
    REFERENCES material_classes (id) ON DELETE SET NULL,
  CONSTRAINT fk_pom_component FOREIGN KEY (component_id)
    REFERENCES products (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS production_line_runs (
  id                        INT UNSIGNED NOT NULL AUTO_INCREMENT,
  production_line_id        INT UNSIGNED NOT NULL,
  production_order_id       INT UNSIGNED NOT NULL,
  production_order_line_id  INT UNSIGNED NOT NULL,
  status                    ENUM('setup','running','paused','closed') NOT NULL DEFAULT 'setup',
  raw_material_class_id     INT UNSIGNED NULL,
  raw_material_product_id   INT UNSIGNED NULL,
  raw_lot_number            VARCHAR(60) NULL,
  raw_expiry_date           DATE NULL,
  portioning_machine_1_id   INT UNSIGNED NULL,
  portioning_machine_2_id   INT UNSIGNED NULL,
  started_at                DATETIME NULL,
  paused_at                 DATETIME NULL,
  ended_at                  DATETIME NULL,
  created_by                INT UNSIGNED NULL,
  created_at                TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at                TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_plr_line_status (production_line_id, status),
  KEY idx_plr_order (production_order_id),
  KEY idx_plr_order_line (production_order_line_id),
  KEY idx_plr_raw_class (raw_material_class_id),
  KEY idx_plr_raw_product (raw_material_product_id),
  KEY idx_plr_machine1 (portioning_machine_1_id),
  KEY idx_plr_machine2 (portioning_machine_2_id),
  CONSTRAINT fk_plr_line FOREIGN KEY (production_line_id)
    REFERENCES production_lines (id) ON DELETE RESTRICT,
  CONSTRAINT fk_plr_order FOREIGN KEY (production_order_id)
    REFERENCES production_orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_plr_order_line FOREIGN KEY (production_order_line_id)
    REFERENCES production_order_lines (id) ON DELETE CASCADE,
  CONSTRAINT fk_plr_raw_class FOREIGN KEY (raw_material_class_id)
    REFERENCES material_classes (id) ON DELETE SET NULL,
  CONSTRAINT fk_plr_raw_product FOREIGN KEY (raw_material_product_id)
    REFERENCES products (id) ON DELETE SET NULL,
  CONSTRAINT fk_plr_machine1 FOREIGN KEY (portioning_machine_1_id)
    REFERENCES machines (id) ON DELETE SET NULL,
  CONSTRAINT fk_plr_machine2 FOREIGN KEY (portioning_machine_2_id)
    REFERENCES machines (id) ON DELETE SET NULL,
  CONSTRAINT fk_plr_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS production_line_films (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  run_id             INT UNSIGNED NOT NULL,
  side               ENUM('bottom','top') NOT NULL,
  material_class_id  INT UNSIGNED NOT NULL,
  product_id         INT UNSIGNED NOT NULL,
  coil_quantity      DECIMAL(14,3) NOT NULL DEFAULT 0,
  coil_weight_kg     DECIMAL(14,3) NOT NULL DEFAULT 0,
  lot_number         VARCHAR(60) NULL,
  expiry_date        DATE NULL,
  loaded_at          DATETIME NULL,
  removed_at         DATETIME NULL,
  returned_quantity  DECIMAL(14,3) NULL,
  created_by         INT UNSIGNED NULL,
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_plf_run (run_id),
  KEY idx_plf_product (product_id),
  CONSTRAINT fk_plf_run FOREIGN KEY (run_id)
    REFERENCES production_line_runs (id) ON DELETE CASCADE,
  CONSTRAINT fk_plf_class FOREIGN KEY (material_class_id)
    REFERENCES material_classes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_plf_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT fk_plf_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS production_line_inputs (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  run_id             INT UNSIGNED NOT NULL,
  production_line_id INT UNSIGNED NOT NULL,
  input_type         ENUM('raw_material','film_bottom','film_top','film_return','adjustment') NOT NULL,
  product_id         INT UNSIGNED NOT NULL,
  material_class_id  INT UNSIGNED NULL,
  requirement_id     INT UNSIGNED NULL,
  film_id            INT UNSIGNED NULL,
  reverses_input_id  INT UNSIGNED NULL,
  quantity           DECIMAL(14,4) NOT NULL DEFAULT 0,
  unit               VARCHAR(20) NOT NULL DEFAULT 'unit',
  stock_quantity     DECIMAL(14,4) NOT NULL DEFAULT 0,
  pack_units         DECIMAL(14,3) NULL,
  conversion_factor  DECIMAL(18,6) NULL,
  class_quantity     DECIMAL(14,4) NULL,
  unit_cost          DECIMAL(14,2) NOT NULL DEFAULT 0,
  lot_number         VARCHAR(60) NULL,
  expiry_date        DATE NULL,
  stock_posted       TINYINT(1) NOT NULL DEFAULT 0,
  stock_movement_id  INT UNSIGNED NULL,
  notes              VARCHAR(500) NULL,
  created_by         INT UNSIGNED NULL,
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_pli_run (run_id),
  KEY idx_pli_line (production_line_id),
  KEY idx_pli_type (input_type),
  KEY idx_pli_product (product_id),
  KEY idx_pli_film (film_id),
  KEY idx_pli_reverses (reverses_input_id),
  CONSTRAINT fk_pli_run FOREIGN KEY (run_id)
    REFERENCES production_line_runs (id) ON DELETE CASCADE,
  CONSTRAINT fk_pli_line FOREIGN KEY (production_line_id)
    REFERENCES production_lines (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pli_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pli_class FOREIGN KEY (material_class_id)
    REFERENCES material_classes (id) ON DELETE SET NULL,
  CONSTRAINT fk_pli_requirement FOREIGN KEY (requirement_id)
    REFERENCES production_order_requirements (id) ON DELETE SET NULL,
  CONSTRAINT fk_pli_film FOREIGN KEY (film_id)
    REFERENCES production_line_films (id) ON DELETE SET NULL,
  CONSTRAINT fk_pli_reverses FOREIGN KEY (reverses_input_id)
    REFERENCES production_line_inputs (id) ON DELETE SET NULL,
  CONSTRAINT fk_pli_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ARBA COT (Código de Operación de Traslado) configuration and generated TXT batches.
CREATE TABLE IF NOT EXISTS cot_settings (
  id                  TINYINT UNSIGNED NOT NULL DEFAULT 1,
  legal_name          VARCHAR(100) NULL,
  street              VARCHAR(100) NULL,
  street_number       VARCHAR(10) NULL,
  address_complement  VARCHAR(5) NULL,
  floor               VARCHAR(3) NULL,
  apartment           VARCHAR(4) NULL,
  neighborhood        VARCHAR(30) NULL,
  postal_code         VARCHAR(10) NULL,
  city                VARCHAR(100) NULL,
  province_code       CHAR(1) NULL,
  plant_number        CHAR(3) NOT NULL DEFAULT '001',
  door_number         CHAR(3) NOT NULL DEFAULT '001',
  next_sequence       INT UNSIGNED NOT NULL DEFAULT 1,
  route_type          ENUM('U','R','M') NOT NULL DEFAULT 'R',
  origin_holder       TINYINT(1) NOT NULL DEFAULT 0,
  delivery_at_origin  TINYINT(1) NOT NULL DEFAULT 0,
  destination_holder  TINYINT(1) NOT NULL DEFAULT 1,
  updated_by          INT UNSIGNED NULL,
  created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  CONSTRAINT fk_cot_settings_user FOREIGN KEY (updated_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO cot_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS cot_batches (
  id                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  delivery_count      INT UNSIGNED NOT NULL DEFAULT 0,
  filename            VARCHAR(120) NOT NULL,
  sequence            INT UNSIGNED NOT NULL,
  file_date           DATE NOT NULL,
  cuit                CHAR(11) NOT NULL,
  plant_number        CHAR(3) NOT NULL,
  door_number         CHAR(3) NOT NULL,
  status              ENUM('generated','sent','processed','partial','error') NOT NULL DEFAULT 'generated',
  txt_content         MEDIUMTEXT NOT NULL,
  response_xml        MEDIUMTEXT NULL,
  numero_comprobante  VARCHAR(60) NULL,
  codigo_integridad   VARCHAR(100) NULL,
  error_type          VARCHAR(20) NULL,
  error_code          VARCHAR(20) NULL,
  error_message       VARCHAR(1000) NULL,
  sent_at             DATETIME NULL,
  created_by          INT UNSIGNED NULL,
  created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cot_batches_filename (filename),
  KEY idx_cot_batches_created (created_at),
  CONSTRAINT fk_cot_batches_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cot_batch_items (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  batch_id            INT UNSIGNED NOT NULL,
  delivery_id         INT UNSIGNED NOT NULL,
  numero_unico        VARCHAR(16) NOT NULL,
  status              ENUM('pending','processed','rejected') NOT NULL DEFAULT 'pending',
  cot                 VARCHAR(40) NULL,
  errors              TEXT NULL,
  processed_at        DATETIME NULL,
  created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_cot_batch_items_batch (batch_id),
  KEY idx_cot_batch_items_delivery (delivery_id),
  CONSTRAINT fk_cot_batch_items_batch FOREIGN KEY (batch_id)
    REFERENCES cot_batches (id) ON DELETE CASCADE,
  CONSTRAINT fk_cot_batch_items_delivery FOREIGN KEY (delivery_id)
    REFERENCES deliveries (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per item that passed through the Bizerba GLM-e scale/labeler.
-- Weights are stored in kilograms. Product data is snapshotted so the history
-- remains readable if a product is renamed or removed later.
CREATE TABLE IF NOT EXISTS scale_records (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  legacy_id         INT UNSIGNED NULL,
  source_key        VARCHAR(160) NULL,
  legacy_product_id INT UNSIGNED NULL,
  product_id        INT UNSIGNED NULL,
  plu               INT UNSIGNED NULL,
  lot_number        VARCHAR(100) NULL,
  expiry_date       DATE NULL,
  created_at        DATETIME NULL,
  weighed_at        DATETIME NULL,
  imported_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  in_range          TINYINT(1) NULL,
  legacy_status     CHAR(1) NULL,
  real_weight       DECIMAL(14,4) NOT NULL DEFAULT 0,
  printed_weight    DECIMAL(14,3) NOT NULL DEFAULT 0,
  printed_price     DECIMAL(14,2) NOT NULL DEFAULT 0,
  label_id          VARCHAR(80) NULL,
  box_id            VARCHAR(80) NULL,
  pallet_id         VARCHAR(80) NULL,
  duplicate_label   TINYINT(1) NOT NULL DEFAULT 0,
  stock_posted_at   DATETIME NULL,
  stock_quantity    DECIMAL(14,4) NULL,
  stock_movement_id INT UNSIGNED NULL,
  stock_posted_by   INT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_scale_records_legacy (legacy_id),
  UNIQUE KEY uq_scale_records_source_key (source_key),
  KEY idx_scale_records_legacy_product (legacy_product_id),
  KEY idx_scale_records_weighed (weighed_at, id),
  KEY idx_scale_records_lot (lot_number, weighed_at),
  KEY idx_scale_records_product (product_id, weighed_at),
  KEY idx_scale_records_product_lot (product_id, lot_number),
  KEY idx_scale_records_plu (plu, weighed_at),
  KEY idx_scale_records_range (in_range, weighed_at),
  KEY idx_scale_records_label (label_id),
  KEY idx_scale_records_box (box_id),
  KEY idx_scale_records_pallet (pallet_id),
  KEY idx_scale_records_duplicate (duplicate_label, weighed_at),
  KEY idx_scale_records_stock (stock_posted_at, weighed_at),
  CONSTRAINT fk_scale_records_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scale_inbox (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  source_key          VARCHAR(160) NOT NULL,
  source_timestamp    DATETIME NOT NULL,
  article_number      INT NULL,
  article_name        VARCHAR(200) NULL,
  batch_number        VARCHAR(100) NULL,
  use_by_date         DATE NULL,
  actual_net_weight   DECIMAL(14,4) NOT NULL DEFAULT 0,
  printed_net_weight  DECIMAL(14,4) NOT NULL DEFAULT 0,
  sales_price         DECIMAL(14,2) NOT NULL DEFAULT 0,
  unit_price          DECIMAL(14,2) NOT NULL DEFAULT 0,
  label_numerator     BIGINT NULL,
  total_numerator_1   BIGINT NULL,
  total_numerator_2   BIGINT NULL,
  label_mode          INT NULL,
  raw_json            JSON NULL,
  received_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at        DATETIME NULL,
  import_status       ENUM('pending','processed','error') NOT NULL DEFAULT 'pending',
  import_attempts     INT UNSIGNED NOT NULL DEFAULT 0,
  error_message       VARCHAR(1000) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_scale_inbox_source_key (source_key),
  KEY idx_scale_inbox_status (import_status, id),
  KEY idx_scale_inbox_plu_date (article_number, source_timestamp)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scale_monitor_state (
  id                  TINYINT UNSIGNED NOT NULL DEFAULT 1,
  monitor_name        VARCHAR(100) NULL,
  last_source_key     VARCHAR(160) NULL,
  last_source_timestamp DATETIME NULL,
  last_label_numerator BIGINT NULL,
  last_heartbeat_at   DATETIME NULL,
  last_upload_at      DATETIME NULL,
  last_error          VARCHAR(1000) NULL,
  pending_local_rows  INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scale_ingest_state (
  id              TINYINT UNSIGNED NOT NULL DEFAULT 1,
  last_inbox_id   BIGINT UNSIGNED NOT NULL DEFAULT 0,
  last_run_at     DATETIME NULL,
  last_status     ENUM('idle','running','success','error') NOT NULL DEFAULT 'idle',
  last_error      VARCHAR(1000) NULL,
  last_run_rows   INT UNSIGNED NOT NULL DEFAULT 0,
  processed_total BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scale_sync_state (
  id              TINYINT UNSIGNED NOT NULL DEFAULT 1,
  last_legacy_id  INT UNSIGNED NOT NULL DEFAULT 0,
  start_at        DATETIME NULL,
  last_synced_at  DATETIME NULL,
  last_status     ENUM('idle','running','success','error') NOT NULL DEFAULT 'idle',
  last_error      VARCHAR(1000) NULL,
  last_run_rows   INT UNSIGNED NOT NULL DEFAULT 0,
  imported_total  BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_movements (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id     INT UNSIGNED NOT NULL,
  movement_type  ENUM('purchase_in','sale_out','production_in','production_out','production_input','production_return','adjustment') NOT NULL,
  quantity       DECIMAL(14,4) NOT NULL DEFAULT 0,
  unit_cost      DECIMAL(14,2) NOT NULL DEFAULT 0,
  reference_type VARCHAR(50) NULL,
  reference_id   INT UNSIGNED NULL,
  notes          VARCHAR(255) NULL,
  created_by     INT UNSIGNED NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_stock_movements_product (product_id),
  KEY idx_stock_movements_date (created_at),
  CONSTRAINT fk_stock_movements_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Unit #2 – retail points of sale
-- POS sales are reporting records. They deliberately do not post stock
-- movements or alter Unit #1 inventory.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS pos_locations (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code          VARCHAR(20) NOT NULL,
  name          VARCHAR(120) NOT NULL,
  legacy_pos_number INT UNSIGNED NULL,
  fiscal_point_of_sale INT UNSIGNED NULL,
  address_line1 VARCHAR(190) NULL,
  city          VARCHAR(100) NULL,
  state         VARCHAR(100) NULL,
  postal_code   VARCHAR(20) NULL,
  phone         VARCHAR(40) NULL,
  status        ENUM('active','inactive') NOT NULL DEFAULT 'active',
  notes         TEXT NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pos_locations_code (code),
  UNIQUE KEY uq_pos_locations_legacy (legacy_pos_number),
  KEY idx_pos_locations_name (name),
  KEY idx_pos_locations_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pos_sales (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  legacy_id       INT UNSIGNED NULL,
  agent_sale_id   VARCHAR(64) NULL,
  agent_cash_session_id VARCHAR(64) NULL,
  pos_id          INT UNSIGNED NOT NULL,
  ticket_type     VARCHAR(40) NOT NULL,
  ticket_number   VARCHAR(40) NOT NULL,
  ticket_id       INT UNSIGNED NULL,
  sale_date       DATETIME NOT NULL,
  payment_method  ENUM('cash','card','transfer','other') NOT NULL DEFAULT 'cash',
  customer_name   VARCHAR(180) NULL,
  customer_doc_type VARCHAR(10) NULL,
  customer_doc_number VARCHAR(60) NULL,
  customer_vat_situation VARCHAR(10) NULL,
  legacy_customer_id INT UNSIGNED NULL,
  subtotal        DECIMAL(14,2) NOT NULL DEFAULT 0,
  discount_total  DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_total       DECIMAL(14,2) NOT NULL DEFAULT 0,
  total           DECIMAL(14,2) NOT NULL DEFAULT 0,
  notes           TEXT NULL,
  created_by      INT UNSIGNED NULL,
  imported_at     TIMESTAMP NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pos_sales_legacy (legacy_id),
  UNIQUE KEY uq_pos_sales_agent (agent_sale_id),
  UNIQUE KEY uq_pos_sales_ticket (pos_id, ticket_type, ticket_number),
  KEY idx_pos_sales_pos_date (pos_id, sale_date),
  KEY idx_pos_sales_date (sale_date),
  KEY idx_pos_sales_type (ticket_type),
  KEY idx_pos_sales_customer (legacy_customer_id),
  KEY idx_pos_sales_ticket_id (ticket_id),
  KEY idx_pos_sales_agent_cash (agent_cash_session_id),
  CONSTRAINT fk_pos_sales_location FOREIGN KEY (pos_id)
    REFERENCES pos_locations (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pos_sales_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pos_sale_items (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  legacy_id   INT UNSIGNED NULL,
  sale_id     INT UNSIGNED NOT NULL,
  product_id  INT UNSIGNED NULL,
  legacy_product_id INT UNSIGNED NULL,
  description VARCHAR(255) NULL,
  quantity    DECIMAL(14,3) NOT NULL DEFAULT 0,
  unit_price  DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_rate    DECIMAL(5,2) NOT NULL DEFAULT 0,
  vat_code    CHAR(4) NULL,
  line_total  DECIMAL(14,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pos_sale_items_legacy (legacy_id),
  KEY idx_pos_sale_items_sale (sale_id),
  KEY idx_pos_sale_items_product (product_id),
  KEY idx_pos_sale_items_legacy_product (legacy_product_id),
  KEY idx_pos_sale_items_vat_code (vat_code),
  CONSTRAINT fk_pos_sale_items_sale FOREIGN KEY (sale_id)
    REFERENCES pos_sales (id) ON DELETE CASCADE,
  CONSTRAINT fk_pos_sale_items_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pos_sale_items_vat_code FOREIGN KEY (vat_code)
    REFERENCES vat_rates (code) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Consolidated cash sessions uploaded by the local POS agent. These are the
-- ERP reporting records used by the POS cash screen; pos_agent_* keeps the raw
-- event projection.
CREATE TABLE IF NOT EXISTS pos_cash_sessions (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  agent_session_id VARCHAR(64) NULL,
  pos_id           INT UNSIGNED NOT NULL,
  station_id       VARCHAR(60) NOT NULL,
  status           ENUM('open','closed') NOT NULL DEFAULT 'open',
  opened_at        DATETIME NOT NULL,
  opened_by        VARCHAR(120) NULL,
  closed_at        DATETIME NULL,
  closed_by        VARCHAR(120) NULL,
  opening_amount   DECIMAL(14,2) NOT NULL DEFAULT 0,
  total_sales      DECIMAL(14,2) NOT NULL DEFAULT 0,
  sales_count      INT UNSIGNED NOT NULL DEFAULT 0,
  withdrawn_total  DECIMAL(14,2) NOT NULL DEFAULT 0,
  closing_number   VARCHAR(40) NULL,
  payload_json     LONGTEXT NULL,
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pos_cash_sessions_agent (agent_session_id),
  KEY idx_pos_cash_sessions_pos_date (pos_id, opened_at),
  KEY idx_pos_cash_sessions_status (status, opened_at),
  CONSTRAINT fk_pos_cash_sessions_location FOREIGN KEY (pos_id)
    REFERENCES pos_locations (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pos_cash_movements (
  id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  agent_movement_id VARCHAR(64) NULL,
  session_id        INT UNSIGNED NOT NULL,
  type              ENUM('withdrawal','x_report','z_report','other') NOT NULL DEFAULT 'other',
  amount            DECIMAL(14,2) NOT NULL DEFAULT 0,
  reason            VARCHAR(255) NULL,
  created_at        DATETIME NOT NULL,
  payload_json      LONGTEXT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pos_cash_movements_agent (agent_movement_id),
  KEY idx_pos_cash_movements_session (session_id, created_at),
  KEY idx_pos_cash_movements_type (type, created_at),
  CONSTRAINT fk_pos_cash_movements_session FOREIGN KEY (session_id)
    REFERENCES pos_cash_sessions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Store-to-plant replenishment orders. Stores create them from the POS UI and
-- the office prints them for preparation and dispatch.
CREATE TABLE IF NOT EXISTS internal_supplies (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code       VARCHAR(40) NOT NULL,
  name       VARCHAR(180) NOT NULL,
  unit       VARCHAR(20) NOT NULL DEFAULT 'un',
  sort_order INT NOT NULL DEFAULT 0,
  active     TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_internal_supplies_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS internal_orders (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_no      VARCHAR(40) NULL,
  agent_order_id VARCHAR(64) NULL,
  pos_id        INT UNSIGNED NOT NULL,
  station_id    VARCHAR(60) NULL,
  status        ENUM('submitted','processing','printed','cancelled') NOT NULL DEFAULT 'submitted',
  requested_at  DATETIME NOT NULL,
  requested_by  VARCHAR(120) NULL,
  notes         TEXT NULL,
  line_count    INT UNSIGNED NOT NULL DEFAULT 0,
  printed_at    DATETIME NULL,
  printed_by    INT UNSIGNED NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_internal_orders_no (order_no),
  UNIQUE KEY uq_internal_orders_agent (agent_order_id),
  KEY idx_internal_orders_pos_date (pos_id, requested_at),
  KEY idx_internal_orders_status (status, requested_at),
  CONSTRAINT fk_internal_orders_location FOREIGN KEY (pos_id)
    REFERENCES pos_locations (id) ON DELETE RESTRICT,
  CONSTRAINT fk_internal_orders_printed_by FOREIGN KEY (printed_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS internal_order_items (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id      INT UNSIGNED NOT NULL,
  line_no       INT UNSIGNED NOT NULL DEFAULT 0,
  kind          ENUM('product','supply') NOT NULL DEFAULT 'product',
  product_id    INT UNSIGNED NULL,
  supply_id     INT UNSIGNED NULL,
  sku           VARCHAR(50) NULL,
  brand         VARCHAR(120) NULL,
  name          VARCHAR(180) NOT NULL,
  unit          VARCHAR(20) NOT NULL DEFAULT 'un',
  quantity      DECIMAL(14,3) NOT NULL DEFAULT 0,
  pack_size     INT UNSIGNED NULL,
  sent_quantity DECIMAL(14,3) NULL,
  notes         VARCHAR(255) NULL,
  PRIMARY KEY (id),
  KEY idx_internal_order_items_order (order_id, line_no),
  KEY idx_internal_order_items_product (product_id),
  KEY idx_internal_order_items_supply (supply_id),
  CONSTRAINT fk_internal_order_items_order FOREIGN KEY (order_id)
    REFERENCES internal_orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_internal_order_items_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE SET NULL,
  CONSTRAINT fk_internal_order_items_supply FOREIGN KEY (supply_id)
    REFERENCES internal_supplies (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Local POS agent ingestion (offline-first sales, cash and fiscal events)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pos_agent_events (
  event_id      VARCHAR(64) NOT NULL,
  station_id    VARCHAR(60) NOT NULL,
  event_type    VARCHAR(60) NOT NULL,
  aggregate_id  VARCHAR(64) NOT NULL,
  occurred_at   DATETIME NOT NULL,
  payload_json  LONGTEXT NOT NULL,
  received_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (event_id),
  KEY idx_pos_agent_events_station (station_id, received_at),
  KEY idx_pos_agent_events_aggregate (aggregate_id),
  KEY idx_pos_agent_events_type (event_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pos_agent_sales (
  sale_id                 VARCHAR(64) NOT NULL,
  station_id              VARCHAR(60) NOT NULL,
  location_code           VARCHAR(20) NULL,
  ticket_type             VARCHAR(60) NOT NULL,
  fiscal_letter           VARCHAR(4) NULL,
  fiscal_state            VARCHAR(20) NOT NULL DEFAULT 'Pending',
  fiscal_document_number  VARCHAR(40) NULL,
  fiscal_point_of_sale    INT UNSIGNED NULL,
  customer_name           VARCHAR(180) NULL,
  customer_doc_type       VARCHAR(10) NULL,
  customer_doc_number     VARCHAR(60) NULL,
  subtotal                DECIMAL(14,2) NOT NULL DEFAULT 0,
  discount_total          DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_total               DECIMAL(14,2) NOT NULL DEFAULT 0,
  total                   DECIMAL(14,2) NOT NULL DEFAULT 0,
  catalog_version         VARCHAR(60) NULL,
  created_at_local        DATETIME NOT NULL,
  synced_at               TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  payload_json            LONGTEXT NULL,
  PRIMARY KEY (sale_id),
  KEY idx_pos_agent_sales_station_date (station_id, created_at_local),
  KEY idx_pos_agent_sales_fiscal (fiscal_state),
  KEY idx_pos_agent_sales_customer (customer_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pos_agent_sale_items (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  sale_id     VARCHAR(64) NOT NULL,
  product_id  INT UNSIGNED NULL,
  sku         VARCHAR(50) NULL,
  name        VARCHAR(180) NOT NULL,
  quantity    DECIMAL(14,3) NOT NULL DEFAULT 0,
  unit_price  DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_rate    DECIMAL(5,2) NOT NULL DEFAULT 0,
  discount    DECIMAL(14,2) NOT NULL DEFAULT 0,
  line_total  DECIMAL(14,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_pos_agent_sale_items_sale (sale_id),
  CONSTRAINT fk_pos_agent_sale_items_sale FOREIGN KEY (sale_id)
    REFERENCES pos_agent_sales (sale_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pos_agent_sale_payments (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  sale_id    VARCHAR(64) NOT NULL,
  method     VARCHAR(30) NOT NULL,
  amount     DECIMAL(14,2) NOT NULL DEFAULT 0,
  reference  VARCHAR(80) NULL,
  PRIMARY KEY (id),
  KEY idx_pos_agent_sale_payments_sale (sale_id),
  CONSTRAINT fk_pos_agent_sale_payments_sale FOREIGN KEY (sale_id)
    REFERENCES pos_agent_sales (sale_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pos_agent_cash_sessions (
  session_id       VARCHAR(64) NOT NULL,
  station_id       VARCHAR(60) NOT NULL,
  location_code    VARCHAR(20) NULL,
  status           VARCHAR(20) NOT NULL DEFAULT 'open',
  opened_at       DATETIME NOT NULL,
  opened_by       VARCHAR(120) NULL,
  closed_at       DATETIME NULL,
  closed_by       VARCHAR(120) NULL,
  opening_amount  DECIMAL(14,2) NOT NULL DEFAULT 0,
  total_sales     DECIMAL(14,2) NOT NULL DEFAULT 0,
  sales_count     INT UNSIGNED NOT NULL DEFAULT 0,
  withdrawn_total DECIMAL(14,2) NOT NULL DEFAULT 0,
  closing_number  VARCHAR(40) NULL,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (session_id),
  KEY idx_pos_agent_cash_sessions_station (station_id, opened_at),
  KEY idx_pos_agent_cash_sessions_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pos_agent_cash_movements (
  movement_id VARCHAR(64) NOT NULL,
  session_id  VARCHAR(64) NOT NULL,
  type        VARCHAR(20) NOT NULL,
  amount      DECIMAL(14,2) NOT NULL DEFAULT 0,
  reason      VARCHAR(255) NULL,
  created_at  DATETIME NOT NULL,
  payload_json LONGTEXT NULL,
  PRIMARY KEY (movement_id),
  KEY idx_pos_agent_cash_movements_session (session_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pos_agent_fiscal_events (
  event_id     VARCHAR(64) NOT NULL,
  sale_id      VARCHAR(64) NULL,
  level        VARCHAR(20) NOT NULL DEFAULT 'info',
  state        VARCHAR(20) NULL,
  message      VARCHAR(500) NOT NULL,
  payload_json LONGTEXT NULL,
  created_at   DATETIME NOT NULL,
  PRIMARY KEY (event_id),
  KEY idx_pos_agent_fiscal_events_sale (sale_id),
  KEY idx_pos_agent_fiscal_events_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pos_import_runs (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  from_at           DATETIME NOT NULL,
  to_at             DATETIME NOT NULL,
  status            ENUM('pending','running','completed','completed_with_errors','failed','interrupted') NOT NULL DEFAULT 'pending',
  run_type          ENUM('manual','scheduled') NOT NULL DEFAULT 'manual',
  total_sales       INT UNSIGNED NOT NULL DEFAULT 0,
  processed_sales   INT UNSIGNED NOT NULL DEFAULT 0,
  imported_sales    INT UNSIGNED NOT NULL DEFAULT 0,
  skipped_sales     INT UNSIGNED NOT NULL DEFAULT 0,
  failed_sales      INT UNSIGNED NOT NULL DEFAULT 0,
  imported_lines    INT UNSIGNED NOT NULL DEFAULT 0,
  unmapped_products INT UNSIGNED NOT NULL DEFAULT 0,
  placeholder_pos   INT UNSIGNED NOT NULL DEFAULT 0,
  last_legacy_id    INT UNSIGNED NOT NULL DEFAULT 0,
  error_text        TEXT NULL,
  created_by        INT UNSIGNED NULL,
  started_at        DATETIME NULL,
  finished_at       DATETIME NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_pos_import_runs_status (status, created_at),
  CONSTRAINT fk_pos_import_runs_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pos_import_errors (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  run_id         INT UNSIGNED NOT NULL,
  legacy_sale_id INT UNSIGNED NULL,
  legacy_line_id INT UNSIGNED NULL,
  scope          ENUM('sale','line') NOT NULL DEFAULT 'sale',
  message        VARCHAR(500) NOT NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_pos_import_errors_run (run_id, id),
  CONSTRAINT fk_pos_import_errors_run FOREIGN KEY (run_id)
    REFERENCES pos_import_runs (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pos_sync_state (
  id                   TINYINT UNSIGNED NOT NULL DEFAULT 1,
  last_checked_at      DATETIME NULL,
  last_success_at      DATETIME NULL,
  last_legacy_id       INT UNSIGNED NOT NULL DEFAULT 0,
  last_status          ENUM('idle','running','success','error','skipped') NOT NULL DEFAULT 'idle',
  last_error           TEXT NULL,
  last_imported_sales  INT UNSIGNED NOT NULL DEFAULT 0,
  last_imported_lines  INT UNSIGNED NOT NULL DEFAULT 0,
  last_run_id          INT UNSIGNED NULL,
  updated_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Outgoing email audit trail
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS email_log (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_type VARCHAR(40) NOT NULL,
  document_id   INT UNSIGNED NULL,
  document_no   VARCHAR(80) NOT NULL,
  party_name    VARCHAR(180) NULL,
  to_email      VARCHAR(500) NOT NULL,
  cc_email      VARCHAR(500) NULL,
  subject       VARCHAR(255) NOT NULL,
  message       TEXT NULL,
  status        ENUM('sent','failed') NOT NULL DEFAULT 'sent',
  error_text    TEXT NULL,
  message_id    VARCHAR(255) NULL,
  sent_by       INT UNSIGNED NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_email_log_document (document_type, document_id),
  KEY idx_email_log_created (created_at),
  KEY idx_email_log_status (status),
  CONSTRAINT fk_email_log_user FOREIGN KEY (sent_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Incidents: factory, warehouse, systems and point-of-sale events that can
-- interrupt normal operations. The timeline is append-only for auditing.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS incidents (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  incident_no        VARCHAR(30) NOT NULL,
  title              VARCHAR(180) NOT NULL,
  description        TEXT NOT NULL,
  area               ENUM('production','pos','warehouse','quality','maintenance','systems','safety','other') NOT NULL DEFAULT 'other',
  severity           ENUM('low','medium','high','critical') NOT NULL DEFAULT 'medium',
  status             ENUM('open','in_progress','waiting','resolved','closed','cancelled') NOT NULL DEFAULT 'open',
  reported_by        INT UNSIGNED NULL,
  assigned_to        INT UNSIGNED NULL,
  machine_id         INT UNSIGNED NULL,
  production_line_id INT UNSIGNED NULL,
  pos_location_id    INT UNSIGNED NULL,
  occurred_at        DATETIME NULL,
  reported_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at         DATETIME NULL,
  resolved_at        DATETIME NULL,
  closed_at          DATETIME NULL,
  cancelled_at       DATETIME NULL,
  due_at             DATE NULL,
  resolution         TEXT NULL,
  last_activity_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_incidents_no (incident_no),
  KEY idx_incidents_status (status, severity),
  KEY idx_incidents_assigned (assigned_to, status),
  KEY idx_incidents_area (area, status),
  KEY idx_incidents_reported (reported_at),
  KEY idx_incidents_activity (last_activity_at),
  CONSTRAINT fk_incidents_reported_by FOREIGN KEY (reported_by)
    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_incidents_assigned_to FOREIGN KEY (assigned_to)
    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_incidents_machine FOREIGN KEY (machine_id)
    REFERENCES machines (id) ON DELETE SET NULL,
  CONSTRAINT fk_incidents_line FOREIGN KEY (production_line_id)
    REFERENCES production_lines (id) ON DELETE SET NULL,
  CONSTRAINT fk_incidents_pos FOREIGN KEY (pos_location_id)
    REFERENCES pos_locations (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS incident_updates (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  incident_id   INT UNSIGNED NOT NULL,
  update_type   ENUM('created','note','work','status_change','assignment','severity_change','updated') NOT NULL DEFAULT 'note',
  body          TEXT NULL,
  minutes_spent INT UNSIGNED NULL,
  from_status   ENUM('open','in_progress','waiting','resolved','closed','cancelled') NULL,
  to_status     ENUM('open','in_progress','waiting','resolved','closed','cancelled') NULL,
  from_severity ENUM('low','medium','high','critical') NULL,
  to_severity   ENUM('low','medium','high','critical') NULL,
  from_user_id  INT UNSIGNED NULL,
  to_user_id    INT UNSIGNED NULL,
  user_id       INT UNSIGNED NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_incident_updates_incident (incident_id, created_at),
  CONSTRAINT fk_incident_updates_incident FOREIGN KEY (incident_id)
    REFERENCES incidents (id) ON DELETE CASCADE,
  CONSTRAINT fk_incident_updates_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_incident_updates_from_user FOREIGN KEY (from_user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_incident_updates_to_user FOREIGN KEY (to_user_id)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Attachments are phase 2. The metadata table is created now so uploads can be
-- added later without changing the incident model.
CREATE TABLE IF NOT EXISTS incident_attachments (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  incident_id   INT UNSIGNED NOT NULL,
  update_id     BIGINT UNSIGNED NULL,
  original_name VARCHAR(255) NOT NULL,
  stored_name   VARCHAR(255) NOT NULL,
  mime_type     VARCHAR(120) NULL,
  byte_size     BIGINT UNSIGNED NOT NULL DEFAULT 0,
  uploaded_by   INT UNSIGNED NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_incident_attachments_incident (incident_id),
  CONSTRAINT fk_incident_attachments_incident FOREIGN KEY (incident_id)
    REFERENCES incidents (id) ON DELETE CASCADE,
  CONSTRAINT fk_incident_attachments_update FOREIGN KEY (update_id)
    REFERENCES incident_updates (id) ON DELETE SET NULL,
  CONSTRAINT fk_incident_attachments_user FOREIGN KEY (uploaded_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Attendance portal: fixed QR per site and PIN credentials for employees.
-- Punches recorded from the portal are merged with clock imports.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS attendance_sites (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code            VARCHAR(30) NOT NULL,
  name            VARCHAR(120) NOT NULL,
  kind            ENUM('factory','pos','other') NOT NULL DEFAULT 'other',
  pos_location_id INT UNSIGNED NULL,
  token           CHAR(64) NOT NULL,
  geofence_lat    DECIMAL(10,7) NULL,
  geofence_lng    DECIMAL(10,7) NULL,
  radius_m        INT UNSIGNED NOT NULL DEFAULT 150,
  timezone        VARCHAR(64) NOT NULL DEFAULT 'America/Argentina/Buenos_Aires',
  status          ENUM('active','inactive') NOT NULL DEFAULT 'active',
  notes           VARCHAR(500) NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_attendance_sites_code (code),
  UNIQUE KEY uq_attendance_sites_token (token),
  KEY idx_attendance_sites_pos (pos_location_id),
  KEY idx_attendance_sites_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employee_attendance_sites (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id        INT UNSIGNED NOT NULL,
  attendance_site_id INT UNSIGNED NOT NULL,
  pos_location_id    INT UNSIGNED NULL,
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_employee_attendance_site (employee_id, attendance_site_id),
  KEY idx_employee_attendance_sites_site (attendance_site_id),
  KEY idx_employee_attendance_sites_pos (pos_location_id),
  CONSTRAINT fk_employee_attendance_sites_employee FOREIGN KEY (employee_id)
    REFERENCES employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_employee_attendance_sites_site FOREIGN KEY (attendance_site_id)
    REFERENCES attendance_sites (id) ON DELETE CASCADE,
  CONSTRAINT fk_employee_attendance_sites_pos FOREIGN KEY (pos_location_id)
    REFERENCES pos_locations (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employee_portal_credentials (
  employee_id     INT UNSIGNED NOT NULL,
  pin_hash        VARCHAR(255) NOT NULL,
  failed_attempts INT UNSIGNED NOT NULL DEFAULT 0,
  locked_until    DATETIME NULL,
  last_login_at   DATETIME NULL,
  last_login_ip   VARCHAR(45) NULL,
  status          ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (employee_id),
  CONSTRAINT fk_employee_portal_employee FOREIGN KEY (employee_id)
    REFERENCES employees (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Recurring and one-time tasks. Definitions live in tasks and each due date is
-- materialized in task_occurrences so completion history is preserved.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tasks (
  id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
  title                VARCHAR(180) NOT NULL,
  description          TEXT NULL,
  area                 ENUM('production','pos','warehouse','quality','maintenance','systems','safety','administration','other') NOT NULL DEFAULT 'other',
  priority             ENUM('low','medium','high') NOT NULL DEFAULT 'medium',
  recurrence_unit      ENUM('none','day','week','month','year') NOT NULL DEFAULT 'none',
  recurrence_interval  INT UNSIGNED NOT NULL DEFAULT 1,
  weekday              TINYINT UNSIGNED NULL,
  start_date           DATE NOT NULL,
  end_date             DATE NULL,
  assigned_to          INT UNSIGNED NULL,
  assigned_employee_id INT UNSIGNED NULL,
  status               ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_by           INT UNSIGNED NULL,
  created_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_tasks_status (status, start_date),
  KEY idx_tasks_assigned (assigned_to, status),
  KEY idx_tasks_area (area, status),
  CONSTRAINT fk_tasks_assigned_to FOREIGN KEY (assigned_to)
    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_tasks_assigned_employee FOREIGN KEY (assigned_employee_id)
    REFERENCES employees (id) ON DELETE SET NULL,
  CONSTRAINT fk_tasks_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_occurrences (
  id                         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  task_id                    INT UNSIGNED NOT NULL,
  due_date                   DATE NOT NULL,
  status                     ENUM('pending','completed') NOT NULL DEFAULT 'pending',
  assigned_to                INT UNSIGNED NULL,
  assigned_employee_id       INT UNSIGNED NULL,
  completed_at               DATETIME NULL,
  completed_by               INT UNSIGNED NULL,
  completed_by_employee_id   INT UNSIGNED NULL,
  completion_notes           TEXT NULL,
  created_at                 TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at                 TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_task_occurrence_date (task_id, due_date),
  KEY idx_task_occurrences_status (status, due_date),
  KEY idx_task_occurrences_assignee (assigned_to, status, due_date),
  CONSTRAINT fk_task_occurrences_task FOREIGN KEY (task_id)
    REFERENCES tasks (id) ON DELETE CASCADE,
  CONSTRAINT fk_task_occurrences_assigned FOREIGN KEY (assigned_to)
    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_task_occurrences_assigned_employee FOREIGN KEY (assigned_employee_id)
    REFERENCES employees (id) ON DELETE SET NULL,
  CONSTRAINT fk_task_occurrences_completed_by FOREIGN KEY (completed_by)
    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_task_occurrences_completed_employee FOREIGN KEY (completed_by_employee_id)
    REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Statutory VAT book exports. A row is kept for every generated workbook so a
-- filed book can be reproduced and audited later.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tax_book_exports (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  book_type        ENUM('purchases','sales','pos','withholdings') NOT NULL,
  period           CHAR(7) NOT NULL,
  file_name        VARCHAR(255) NOT NULL,
  row_count        INT UNSIGNED NOT NULL DEFAULT 0,
  totals_json      JSON NULL,
  warnings_json    JSON NULL,
  template_version VARCHAR(40) NOT NULL DEFAULT 'v1',
  file_sha256      CHAR(64) NULL,
  created_by       INT UNSIGNED NULL,
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_tax_book_exports_period (period, book_type),
  CONSTRAINT fk_tax_book_exports_user FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
