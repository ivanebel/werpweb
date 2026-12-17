'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { query, one, scalar } = require('../db');
const { getSettings, updateSettings } = require('../lib/settings');
const { requireRole } = require('../middleware/web');
const { VAT_RATE_OPTIONS } = require('../lib/vatRates');
const config = require('../config');
const telegramLinks = require('../lib/telegram/links');
const telegramNotifications = require('../lib/telegram/notifications');
const arca = require('../lib/arca');
const cotCatalogs = require('../lib/cot/catalogs');
const cotService = require('../lib/cot/service');
const {
  isEmailConfigured,
  fromEmail,
  validateEmailSettings,
  validateEmailAddress,
  sendTestEmail,
} = require('../lib/email');

const router = express.Router();

function readEmailSettings(body) {
  return {
    smtp_host: String(body.smtp_host || '').trim().slice(0, 190),
    smtp_port: String(body.smtp_port || '587').trim().slice(0, 10),
    smtp_secure: String(body.smtp_secure || '0') === '1' ? '1' : '0',
    smtp_user: String(body.smtp_user || '').trim().slice(0, 190),
    smtp_from_name: String(body.smtp_from_name || '').trim().slice(0, 180),
    smtp_from_email: String(body.smtp_from_email || '').trim().toLowerCase().slice(0, 190),
    smtp_reply_to: String(body.smtp_reply_to || '').trim().toLowerCase().slice(0, 190),
    email_signature: String(body.email_signature || '').trim().slice(0, 2000),
  };
}

async function renderEmailSettings(req, res, status, values, errors) {
  const current = await getSettings(true);
  const password = Object.prototype.hasOwnProperty.call(values, 'smtp_password')
    ? values.smtp_password
    : current.smtp_password;
  const safeValues = { ...values };
  delete safeValues.smtp_password;
  const settingsForStatus = { ...current, ...safeValues, smtp_password: password };
  const canEdit = ['admin', 'manager'].includes(req.session.user.role);
  return res.status(status).render('settings/email', {
    title: req.t('Email settings'),
    active: 'settings',
    breadcrumbs: [{ label: req.t('Settings'), href: '/settings' }, { label: req.t('Email') }],
    values: safeValues,
    hasSmtpPassword: Boolean(password),
    emailConfigured: isEmailConfigured(settingsForStatus),
    fromAddress: fromEmail(settingsForStatus),
    canEdit,
    errors,
  });
}

router.get('/settings', async (req, res, next) => {
  try {
    res.render('settings/company', {
      title: req.t('Company settings'),
      active: 'settings',
      breadcrumbs: [{ label: req.t('Settings') }, { label: req.t('Company') }],
      values: res.locals.settings,
      errors: {},
    });
  } catch (err) {
    next(err);
  }
});

router.post('/settings', requireRole('admin', 'manager'), async (req, res, next) => {
  try {
    const errors = {};
    const values = {
      company_name: String(req.body.company_name || '').trim().slice(0, 180),
      company_email: String(req.body.company_email || '').trim().slice(0, 190),
      company_phone: String(req.body.company_phone || '').trim().slice(0, 40),
      company_address: String(req.body.company_address || '').trim().slice(0, 500),
      company_tax_id: String(req.body.company_tax_id || '').trim().slice(0, 60),
      currency: String(req.body.currency || 'USD').trim().toUpperCase().slice(0, 3),
      default_tax_rate: String(req.body.default_tax_rate || '0').trim(),
      invoice_footer: String(req.body.invoice_footer || '').trim().slice(0, 500),
      fiscal_year_start: String(req.body.fiscal_year_start || '01-01').trim(),
    };
    if (req.session.user.role === 'admin') {
      values.pos_sale_updates_stock = String(req.body.pos_sale_updates_stock || '0') === '1' ? '1' : '0';
      values.telegram_notifications_enabled = String(req.body.telegram_notifications_enabled || '0') === '1' ? '1' : '0';
      values.telegram_task_reminders = String(req.body.telegram_task_reminders || '0') === '1' ? '1' : '0';
      values.telegram_daily_summary = String(req.body.telegram_daily_summary || '0') === '1' ? '1' : '0';
      values.telegram_weekly_summary = String(req.body.telegram_weekly_summary || '0') === '1' ? '1' : '0';
      values.telegram_notify_time = String(req.body.telegram_notify_time || '08:00').trim().slice(0, 5);
      const weeklyDay = Number(req.body.telegram_weekly_day);
      values.telegram_weekly_day = Number.isInteger(weeklyDay) && weeklyDay >= 1 && weeklyDay <= 7
        ? String(weeklyDay)
        : '1';
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(values.telegram_notify_time)) {
        errors.telegram_notify_time = req.t('Enter a valid notification time (HH:MM).');
      }
      values.arca_enabled = String(req.body.arca_enabled || '0') === '1' ? '1' : '0';
      values.arca_environment = String(req.body.arca_environment || 'homologation') === 'production'
        ? 'production'
        : 'homologation';
      values.arca_cuit = arca.digits(req.body.arca_cuit).slice(0, 20);
      values.arca_point_of_sale = String(req.body.arca_point_of_sale || '').trim().slice(0, 10);
      values.arca_homologation_cert_path = String(req.body.arca_homologation_cert_path || '').trim().slice(0, 500);
      values.arca_homologation_key_path = String(req.body.arca_homologation_key_path || '').trim().slice(0, 500);
      values.arca_production_cert_path = String(req.body.arca_production_cert_path || '').trim().slice(0, 500);
      values.arca_production_key_path = String(req.body.arca_production_key_path || '').trim().slice(0, 500);
      values.arca_currency = String(req.body.arca_currency || 'PES').trim().toUpperCase().slice(0, 3);
      values.arca_exchange_rate = String(req.body.arca_exchange_rate || '1').trim();
      if (values.arca_enabled === '1') {
        if (!values.arca_cuit) errors.arca_cuit = req.t('Enter the ARCA CUIT.');
        if (!Number.isInteger(Number(values.arca_point_of_sale)) || Number(values.arca_point_of_sale) < 1) {
          errors.arca_point_of_sale = req.t('Enter a valid point of sale number.');
        }
        const certPath = values.arca_environment === 'production'
          ? values.arca_production_cert_path
          : values.arca_homologation_cert_path;
        const keyPath = values.arca_environment === 'production'
          ? values.arca_production_key_path
          : values.arca_homologation_key_path;
        if (!certPath) errors.arca_cert_path = req.t('Enter the certificate path for the selected environment.');
        if (!keyPath) errors.arca_key_path = req.t('Enter the private key path for the selected environment.');
      }
      if (!['PES', 'DOL', 'EUR'].includes(values.arca_currency)) {
        errors.arca_currency = req.t('Use PES, DOL or EUR.');
      }
      if (!Number.isFinite(Number(values.arca_exchange_rate)) || Number(values.arca_exchange_rate) <= 0) {
        errors.arca_exchange_rate = req.t('Enter an exchange rate greater than zero.');
      }
    }
    if (!values.company_name) errors.company_name = req.t('Company name is required.');
    if (!/^[A-Z]{3}$/.test(values.currency)) {
      errors.currency = req.t('Use a 3-letter currency code, e.g. USD or EUR.');
    }
    if (Number.isNaN(Number(values.default_tax_rate)) || Number(values.default_tax_rate) < 0) {
      errors.default_tax_rate = req.t('Tax rate must be a positive number.');
    } else if (!VAT_RATE_OPTIONS.some((option) => Number(option.value) === Number(values.default_tax_rate))) {
      errors.default_tax_rate = req.t('Select a valid ARCA VAT rate.');
    }
    if (Object.keys(errors).length) {
      return res.status(422).render('settings/company', {
        title: req.t('Company settings'),
        active: 'settings',
        breadcrumbs: [{ label: req.t('Settings') }, { label: req.t('Company') }],
        values: { ...res.locals.settings, ...values },
        errors,
      });
    }
    await updateSettings(values);
    req.flash('success', 'Company settings saved.');
    res.redirect('/settings');
  } catch (err) {
    next(err);
  }
});

// ------------------------------------------------------------------- ARBA COT
function cotSettingsValues(body = {}) {
  const text = (value, max) => String(value || '').trim().slice(0, max);
  const complementRaw = String(body.address_complement || '').trim().toUpperCase();
  const plantRaw = String(body.plant_number || '001').trim();
  const doorRaw = String(body.door_number || '001').trim();
  return {
    legal_name: text(body.legal_name, 50),
    street: text(body.street, 100),
    street_number: text(body.street_number, 10),
    address_complement: complementRaw,
    floor: text(body.floor, 3),
    apartment: text(body.apartment, 4),
    neighborhood: text(body.neighborhood, 30),
    postal_code: text(body.postal_code, 10),
    city: text(body.city, 100),
    province_code: String(body.province_code || '').trim().toUpperCase(),
    plant_number: /^\d{1,3}$/.test(plantRaw) ? plantRaw.padStart(3, '0') : plantRaw,
    door_number: /^\d{1,3}$/.test(doorRaw) ? doorRaw.padStart(3, '0') : doorRaw,
    next_sequence: String(body.next_sequence || '').trim(),
    route_type: ['U', 'R', 'M'].includes(String(body.route_type || '').toUpperCase())
      ? String(body.route_type).toUpperCase()
      : 'R',
    origin_holder: String(body.origin_holder || '0') === '1' ? 1 : 0,
    delivery_at_origin: String(body.delivery_at_origin || '0') === '1' ? 1 : 0,
    destination_holder: String(body.destination_holder || '0') === '1' ? 1 : 0,
  };
}

function validateCotSettings(values, t) {
  const errors = {};
  if (!values.legal_name) errors.legal_name = t('COT origin legal name is required.');
  if (!values.street) errors.street = t('COT origin street is required.');
  else if (values.street.length > 40) errors.street = t('COT origin street must be 40 characters or fewer.');
  if (!cotCatalogs.ADDRESS_COMPLEMENTS.includes(values.address_complement)) {
    errors.address_complement = t('Choose a valid address complement.');
  }
  if (values.address_complement === 'S/N') {
    if (values.street_number && values.street_number !== '0') {
      errors.street_number = t('Street number must be 0 or blank when the address has no number (S/N).');
    }
  } else if (!/^\d{1,5}$/.test(values.street_number) || Number(values.street_number) <= 0) {
    errors.street_number = t('COT origin street number must be between 1 and 5 digits.');
  }
  if (values.floor && values.floor.length > 3) errors.floor = t('COT floor must be 3 characters or fewer.');
  if (values.apartment && values.apartment.length > 4) errors.apartment = t('COT apartment must be 4 characters or fewer.');
  if (!values.postal_code) errors.postal_code = t('COT origin postal code is required.');
  else if (values.postal_code.length > 8) errors.postal_code = t('COT origin postal code must be 8 characters or fewer.');
  if (!values.city) errors.city = t('COT origin city is required.');
  else if (values.city.length > 50) errors.city = t('COT origin city must be 50 characters or fewer.');
  if (!cotCatalogs.normalizeProvinceCode(values.province_code)) {
    errors.province_code = t('Choose a valid ARBA province.');
  }
  if (!/^\d{3}$/.test(values.plant_number)) errors.plant_number = t('COT plant number must contain exactly 3 digits.');
  if (!/^\d{3}$/.test(values.door_number)) errors.door_number = t('COT door number must contain exactly 3 digits.');
  const seq = Number(values.next_sequence);
  if (!Number.isInteger(seq) || seq < 1 || seq > 999999) {
    errors.next_sequence = t('COT sequence must be between 1 and 999999.');
  }
  return errors;
}

async function renderCotSettings(req, res, status, values, errors = {}) {
  res.status(status).render('settings/cot', {
    title: req.t('COT settings'),
    active: 'cot-settings',
    breadcrumbs: [
      { label: req.t('Settings'), href: '/settings' },
      { label: req.t('COT settings') },
    ],
    values,
    errors,
    provinceOptions: cotCatalogs.provinceOptions(),
    canEdit: ['admin', 'manager'].includes(req.session.user.role),
  });
}

router.get('/settings/cot', async (req, res, next) => {
  try {
    const [row, settings] = await Promise.all([
      cotService.loadCotSettings(),
      getSettings(true),
    ]);
    const values = {
      ...row,
      next_sequence: String(row.next_sequence || 1),
      destination_holder: Number(row.destination_holder) === 1 ? 1 : 0,
      legal_name: row.legal_name || String(settings.company_name || '').slice(0, 50),
    };
    return renderCotSettings(req, res, 200, values, {});
  } catch (err) {
    next(err);
  }
});

router.post('/settings/cot', requireRole('admin', 'manager'), async (req, res, next) => {
  try {
    const values = cotSettingsValues(req.body);
    const errors = validateCotSettings(values, req.t);
    if (Object.keys(errors).length) {
      return renderCotSettings(req, res, 422, values, errors);
    }
    await query(
      `INSERT INTO cot_settings
         (id, legal_name, street, street_number, address_complement, floor, apartment, neighborhood,
          postal_code, city, province_code, plant_number, door_number, next_sequence, route_type,
          origin_holder, delivery_at_origin, destination_holder, updated_by)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         legal_name = VALUES(legal_name),
         street = VALUES(street),
         street_number = VALUES(street_number),
         address_complement = VALUES(address_complement),
         floor = VALUES(floor),
         apartment = VALUES(apartment),
         neighborhood = VALUES(neighborhood),
         postal_code = VALUES(postal_code),
         city = VALUES(city),
         province_code = VALUES(province_code),
         plant_number = VALUES(plant_number),
         door_number = VALUES(door_number),
         next_sequence = VALUES(next_sequence),
         route_type = VALUES(route_type),
         origin_holder = VALUES(origin_holder),
         delivery_at_origin = VALUES(delivery_at_origin),
         destination_holder = VALUES(destination_holder),
         updated_by = VALUES(updated_by)`,
      [
        values.legal_name,
        values.street,
        values.street_number || null,
        values.address_complement || null,
        values.floor || null,
        values.apartment || null,
        values.neighborhood || null,
        values.postal_code,
        values.city,
        cotCatalogs.normalizeProvinceCode(values.province_code),
        values.plant_number,
        values.door_number,
        Number(values.next_sequence),
        values.route_type,
        values.origin_holder,
        values.delivery_at_origin,
        values.destination_holder,
        req.session.user.id,
      ],
    );
    req.flash('success', 'COT settings saved.');
    return res.redirect('/settings/cot');
  } catch (err) {
    next(err);
  }
});

router.post('/settings/telegram/test', requireRole('admin'), async (req, res, next) => {
  try {
    const result = await telegramNotifications.sendTest(req.session.user.id);
    if (result.ok) {
      req.flash('success', 'Test notification sent.');
    } else if (result.reason === 'not-configured') {
      req.flash('error', 'Telegram is not configured on this server.');
    } else if (result.reason === 'not-linked') {
      req.flash('error', 'Link your Telegram account from My profile first.');
    } else {
      req.flash('error', 'Could not send the test notification.');
    }
    return res.redirect('/settings');
  } catch (err) {
    next(err);
  }
});

router.post('/settings/arca/test', requireRole('admin'), async (req, res, next) => {
  try {
    const result = await arca.testConnection();
    const pointLabel = result.points.some((point) => point.number === result.pointOfSale)
      ? req.t('Point of sale {number} is available.', { number: result.pointOfSale })
      : req.t('Point of sale {number} was not found in ARCA.', { number: result.pointOfSale });
    req.flash(
      'success',
      req.t('ARCA connection successful: {environment}, CUIT {cuit}. {point} App server: {app}', {
        environment: result.environment,
        cuit: result.cuit,
        point: pointLabel,
        app: result.server || '—',
      }),
    );
    return res.redirect('/settings');
  } catch (error) {
    req.flash('error', req.t('ARCA connection failed: {message}', { message: error.message || error }));
    return res.redirect('/settings');
  }
});

// ------------------------------------------------------------------- email
router.get('/settings/email', async (req, res, next) => {
  try {
    const current = await getSettings(true);
    const values = { ...current };
    delete values.smtp_password;
    return await renderEmailSettings(req, res, 200, values, {});
  } catch (err) {
    next(err);
  }
});

router.post('/settings/email', requireRole('admin', 'manager'), async (req, res, next) => {
  try {
    const current = await getSettings(true);
    const values = readEmailSettings(req.body);
    let password = current.smtp_password || '';
    if (req.body.clear_password === '1') {
      password = '';
    } else if (String(req.body.smtp_password || '').length) {
      password = String(req.body.smtp_password).slice(0, 500);
    }

    const errors = {};
    const rawErrors = validateEmailSettings({ ...values, smtp_password: password });
    for (const [key, message] of Object.entries(rawErrors)) errors[key] = req.t(message);
    if (Object.keys(errors).length) {
      return renderEmailSettings(req, res, 422, { ...values, smtp_password: password }, errors);
    }

    await updateSettings({ ...values, smtp_password: password });
    req.flash('success', 'Email settings saved.');
    return res.redirect('/settings/email');
  } catch (err) {
    next(err);
  }
});

router.post('/settings/email/test', requireRole('admin', 'manager'), async (req, res, next) => {
  try {
    const to = String(req.body.to || '').trim();
    if (!validateEmailAddress(to)) {
      req.flash('error', 'Enter a valid recipient email address.');
      return res.redirect('/settings/email');
    }
    const current = await getSettings(true);
    if (!isEmailConfigured(current)) {
      req.flash('error', 'Save a valid SMTP host and sender address before sending a test email.');
      return res.redirect('/settings/email');
    }
    await sendTestEmail(to);
    req.flash('success', 'Test email sent to {email}.', { email: to });
    return res.redirect('/settings/email');
  } catch (err) {
    req.flash('error', 'Could not send the test email: {message}', { message: err.message });
    return res.redirect('/settings/email');
  }
});

// ------------------------------------------------------------------- users
router.get('/settings/users', requireRole('admin'), async (req, res, next) => {
  try {
    const users = await query('SELECT id, name, email, role, is_active, last_login_at, created_at FROM users ORDER BY name');
    res.render('settings/users/index', {
      title: req.t('Users'),
      active: 'settings',
      breadcrumbs: [{ label: req.t('Settings') }, { label: req.t('Users') }],
      users,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/settings/users/new', requireRole('admin'), (req, res) => {
  res.render('settings/users/form', {
    title: req.t('New user'),
    active: 'settings',
    breadcrumbs: [
      { label: req.t('Settings') },
      { label: req.t('Users'), href: '/settings/users' },
      { label: req.t('New user') },
    ],
    row: { name: '', email: '', role: 'staff', is_active: 1 },
    errors: {},
    mode: 'create',
    action: '/settings/users',
  });
});

router.post('/settings/users', requireRole('admin'), async (req, res, next) => {
  try {
    const data = {
      name: String(req.body.name || '').trim().slice(0, 120),
      email: String(req.body.email || '').trim().toLowerCase().slice(0, 190),
      role: req.body.role,
      is_active: req.body.is_active ? 1 : 0,
      password: String(req.body.password || ''),
      password_confirm: String(req.body.password_confirm || ''),
    };
    const errors = validateUser(data, true, req.t);
    if (Object.keys(errors).length) {
      return res.status(422).render('settings/users/form', {
        title: req.t('New user'),
        active: 'settings',
        breadcrumbs: [
          { label: req.t('Settings') },
          { label: req.t('Users'), href: '/settings/users' },
          { label: req.t('New user') },
        ],
        row: data,
        errors,
        mode: 'create',
        action: '/settings/users',
      });
    }
    await require('../db').getPool().query(
      'INSERT INTO users (name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, ?)',
      [data.name, data.email, bcrypt.hashSync(data.password, 10), data.role, data.is_active],
    );
    req.flash('success', 'User created.');
    res.redirect('/settings/users');
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'A user with that email already exists.');
      return res.redirect('/settings/users/new');
    }
    next(err);
  }
});

router.get('/settings/users/:id(\\d+)/edit', requireRole('admin'), async (req, res, next) => {
  try {
    const row = await one('SELECT id, name, email, role, is_active FROM users WHERE id = ?', [req.params.id]);
    if (!row) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('User') })), { status: 404 }));
    }
    res.render('settings/users/form', {
      title: req.t('Edit {name}', { name: row.name }),
      active: 'settings',
      breadcrumbs: [
        { label: req.t('Settings') },
        { label: req.t('Users'), href: '/settings/users' },
        { label: row.name },
      ],
      row,
      errors: {},
      mode: 'edit',
      action: `/settings/users/${row.id}`,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/settings/users/:id(\\d+)', requireRole('admin'), async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!existing) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('User') })), { status: 404 }));
    }

    const data = {
      name: String(req.body.name || '').trim().slice(0, 120),
      email: String(req.body.email || '').trim().toLowerCase().slice(0, 190),
      role: req.body.role,
      is_active: req.body.is_active ? 1 : 0,
      password: String(req.body.password || ''),
      password_confirm: String(req.body.password_confirm || ''),
    };
    const errors = validateUser(data, false, req.t);
    if (existing.id === req.session.user.id && (data.role !== 'admin' || !data.is_active)) {
      errors.role = req.t('You cannot remove your own administrator access or deactivate yourself.');
    }
    if (existing.role === 'admin' && data.role !== 'admin') {
      const admins = await scalar("SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1");
      if (Number(admins) <= 1) errors.role = req.t('At least one active administrator is required.');
    }
    if (Object.keys(errors).length) {
      return res.status(422).render('settings/users/form', {
        title: req.t('Edit {name}', { name: existing.name }),
        active: 'settings',
        breadcrumbs: [
          { label: req.t('Settings') },
          { label: req.t('Users'), href: '/settings/users' },
          { label: existing.name },
        ],
        row: { ...existing, ...data },
        errors,
        mode: 'edit',
        action: `/settings/users/${existing.id}`,
      });
    }

    const sets = ['name = ?', 'email = ?', 'role = ?', 'is_active = ?'];
    const params = [data.name, data.email, data.role, data.is_active];
    if (data.password) {
      sets.push('password_hash = ?');
      params.push(bcrypt.hashSync(data.password, 10));
    }
    params.push(existing.id);
    await require('../db').getPool().query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);

    if (existing.id === req.session.user.id) {
      req.session.user.name = data.name;
      req.session.user.email = data.email;
      req.session.user.role = data.role;
    }
    req.flash('success', 'User updated.');
    res.redirect('/settings/users');
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'A user with that email already exists.');
      return res.redirect(`/settings/users/${req.params.id}/edit`);
    }
    next(err);
  }
});

router.post('/settings/users/:id(\\d+)/delete', requireRole('admin'), async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!existing) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('User') })), { status: 404 }));
    }
    if (existing.id === req.session.user.id) {
      req.flash('error', 'You cannot delete your own account.');
      return res.redirect('/settings/users');
    }
    if (existing.role === 'admin') {
      const admins = await scalar("SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1");
      if (Number(admins) <= 1) {
        req.flash('error', 'At least one active administrator is required.');
        return res.redirect('/settings/users');
      }
    }
    await require('../db').getPool().query('DELETE FROM users WHERE id = ?', [existing.id]);
    req.flash('success', 'User deleted.');
    res.redirect('/settings/users');
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------- profile
router.get('/profile', async (req, res, next) => {
  try {
    const row = await one('SELECT id, name, email, role, last_login_at FROM users WHERE id = ?', [req.session.user.id]);
    const [telegramLink, telegramCode, notificationPreferences] = await Promise.all([
      telegramLinks.loadActiveLinkForUser(req.session.user.id),
      telegramLinks.loadPendingCode(req.session.user.id),
      telegramNotifications.loadPreferences(req.session.user.id),
    ]);
    res.render('settings/profile', {
      title: req.t('My profile'),
      active: 'profile',
      breadcrumbs: [{ label: req.t('My profile') }],
      row,
      errors: {},
      telegramLink,
      telegramCode,
      notificationPreferences,
      telegramEnabled: Boolean(config.telegram.enabled && config.telegram.token),
      telegramBotUsername: config.telegram.username,
      telegramTtlMinutes: telegramLinks.CODE_TTL_MINUTES,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/profile', async (req, res, next) => {
  try {
    const row = await one('SELECT * FROM users WHERE id = ?', [req.session.user.id]);
    const name = String(req.body.name || '').trim().slice(0, 120);
    const email = String(req.body.email || '').trim().toLowerCase().slice(0, 190);
    const current_password = String(req.body.current_password || '');
    const password = String(req.body.password || '');
    const password_confirm = String(req.body.password_confirm || '');
    const errors = {};
    if (!name) errors.name = req.t('Name is required.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = req.t('A valid email is required.');
    if (password && password.length < 8) errors.password = req.t('Password must be at least 8 characters.');
    if (password !== password_confirm) errors.password_confirm = req.t('Passwords do not match.');
    if ((password || email !== row.email) && !bcrypt.compareSync(current_password, row.password_hash)) {
      errors.current_password = req.t('Enter your current password to change your email or password.');
    }
    if (Object.keys(errors).length) {
      const [telegramLink, telegramCode, notificationPreferences] = await Promise.all([
        telegramLinks.loadActiveLinkForUser(req.session.user.id),
        telegramLinks.loadPendingCode(req.session.user.id),
        telegramNotifications.loadPreferences(req.session.user.id),
      ]);
      return res.status(422).render('settings/profile', {
        title: req.t('My profile'),
        active: 'profile',
        breadcrumbs: [{ label: req.t('My profile') }],
        row: { ...row, name, email },
        errors,
        telegramLink,
        telegramCode,
        notificationPreferences,
        telegramEnabled: Boolean(config.telegram.enabled && config.telegram.token),
        telegramBotUsername: config.telegram.username,
        telegramTtlMinutes: telegramLinks.CODE_TTL_MINUTES,
      });
    }

    const sets = ['name = ?', 'email = ?'];
    const params = [name, email];
    if (password) {
      sets.push('password_hash = ?');
      params.push(bcrypt.hashSync(password, 10));
    }
    params.push(row.id);
    await require('../db').getPool().query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
    req.session.user.name = name;
    req.session.user.email = email;
    req.flash('success', 'Profile updated.');
    res.redirect('/profile');
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      req.flash('error', 'That email address is already in use.');
      return res.redirect('/profile');
    }
    next(err);
  }
});

router.post('/profile/telegram/link', async (req, res, next) => {
  try {
    if (!config.telegram.enabled || !config.telegram.token) {
      req.flash('error', 'Telegram is not configured on this server.');
      return res.redirect('/profile');
    }
    await telegramLinks.createLinkCode(req.session.user.id);
    req.flash('success', 'Telegram linking code generated.');
    return res.redirect('/profile');
  } catch (err) {
    next(err);
  }
});

router.post('/profile/telegram/notifications', async (req, res, next) => {
  try {
    await telegramNotifications.savePreferences(req.session.user.id, req.body);
    req.flash('success', 'Telegram notification preferences saved.');
    return res.redirect('/profile');
  } catch (err) {
    next(err);
  }
});

router.post('/profile/telegram/revoke', async (req, res, next) => {
  try {
    await telegramLinks.revokeTelegramLinkForUser(req.session.user.id);
    req.flash('success', 'Telegram account unlinked.');
    return res.redirect('/profile');
  } catch (err) {
    next(err);
  }
});

function validateUser(data, requirePassword, t = (value) => value) {
  const errors = {};
  if (!data.name) errors.name = t('Name is required.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) errors.email = t('A valid email is required.');
  if (!['admin', 'manager', 'staff'].includes(data.role)) errors.role = t('Choose a valid role.');
  if (requirePassword || data.password) {
    if (data.password.length < 8) errors.password = t('Password must be at least 8 characters.');
    if (data.password !== data.password_confirm) errors.password_confirm = t('Passwords do not match.');
  }
  return errors;
}

module.exports = router;
