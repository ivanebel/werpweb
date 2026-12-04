'use strict';

const { query } = require('../db');

const DEFAULTS = {
  company_name: 'Your Company',
  company_email: '',
  company_phone: '',
  company_address: '',
  company_tax_id: '',
  currency: 'USD',
  default_tax_rate: '21.00',
  invoice_footer: '',
  fiscal_year_start: '01-01',
  date_format: 'MMM d, yyyy',
  arca_enabled: '0',
  arca_environment: 'homologation',
  arca_cuit: '',
  arca_point_of_sale: '9',
  arca_homologation_cert_path: '',
  arca_homologation_key_path: '',
  arca_production_cert_path: '',
  arca_production_key_path: '',
  arca_currency: 'PES',
  arca_exchange_rate: '1',
  scale_auto_post_stock: '0',
  scale_auto_post_since: '',
  pos_sale_updates_stock: '0',
  telegram_notifications_enabled: '0',
  telegram_notify_time: '08:00',
  telegram_weekly_day: '1',
  telegram_task_reminders: '1',
  telegram_daily_summary: '1',
  telegram_weekly_summary: '1',
  // Outgoing email (SMTP). The password is kept in this table but is stripped
  // from res.locals.settings so it is never sent to a browser.
  smtp_host: '',
  smtp_port: '587',
  smtp_secure: '0',
  smtp_user: '',
  smtp_password: '',
  smtp_from_name: '',
  smtp_from_email: '',
  smtp_reply_to: '',
  email_signature: '',
};

let cache = { data: null, loadedAt: 0 };
const TTL_MS = 30_000;

async function getSettings(force = false) {
  const now = Date.now();
  if (!force && cache.data && now - cache.loadedAt < TTL_MS) return cache.data;

  const rows = await query('SELECT skey, svalue FROM settings');
  const data = { ...DEFAULTS };
  for (const row of rows) data[row.skey] = row.svalue;
  cache = { data, loadedAt: now };
  return data;
}

async function updateSettings(values) {
  const entries = Object.entries(values).filter(([key]) => Object.prototype.hasOwnProperty.call(DEFAULTS, key));
  for (const [skey, svalue] of entries) {
    await query(
      'INSERT INTO settings (skey, svalue) VALUES (?, ?) ON DUPLICATE KEY UPDATE svalue = VALUES(svalue)',
      [skey, svalue ?? ''],
    );
  }
  cache = { data: null, loadedAt: 0 };
  return getSettings(true);
}

module.exports = { getSettings, updateSettings, DEFAULTS };
