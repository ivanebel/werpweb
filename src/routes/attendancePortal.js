'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { one, query } = require('../db');
const {
  nowInArgentina,
  getDayState,
  recordWebPunch,
  parseDbDateTime,
} = require('../lib/attendancePortal');

const router = express.Router();
const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

function safeNext(value) {
  const raw = String(value || '').trim();
  if (!raw || !raw.startsWith('/')) return '/attendance/portal';
  if (raw.startsWith('/a/') || raw.startsWith('/attendance/portal')) return raw;
  return '/attendance/portal';
}

function clientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '').slice(0, 45);
}

function renderMessage(res, status, title, message) {
  return res.status(status).render('attendance-portal/message', { title, message });
}

async function loadSite(token) {
  if (!token) return null;
  return one(
    `SELECT s.*, p.code AS pos_code, p.name AS pos_name
       FROM attendance_sites s
       LEFT JOIN pos_locations p ON p.id = s.pos_location_id
      WHERE s.token = ? AND s.status = 'active'
      LIMIT 1`,
    [String(token)],
  );
}

async function loadPortalEmployee(req) {
  const session = req.session.attendancePortal;
  if (!session || !session.employeeId) return null;
  const employee = await one(
    `SELECT e.id, e.employee_no, e.first_name, e.last_name, e.status,
            c.status AS credential_status
       FROM employees e
       LEFT JOIN employee_portal_credentials c ON c.employee_id = e.id
      WHERE e.id = ? LIMIT 1`,
    [session.employeeId],
  );
  if (!employee || employee.status === 'inactive' || employee.credential_status !== 'active') {
    req.session.attendancePortal = null;
    return null;
  }
  return employee;
}

function employeeName(employee) {
  return `${employee.first_name} ${employee.last_name}`.trim();
}

function locationLabel(status, translate = (value) => value) {
  const key = {
    ok: 'Inside the site',
    outside: 'Outside the site radius',
    denied: 'No location: permission denied',
    unavailable: 'No location',
    no_geofence: 'Site has no geofence configured',
  }[status] || 'No location';
  return translate(key);
}

function isRecentPunch(state, today) {
  if (!state.lastPunch) return false;
  const last = parseDbDateTime(state.lastPunch.punch_at);
  const now = parseDbDateTime(today.datetime);
  return Boolean(last && now && Math.abs(now.getTime() - last.getTime()) <= 60 * 1000);
}

// ---------------------------------------------------------------- login
router.get('/attendance/portal/login', async (req, res, next) => {
  try {
    const nextUrl = safeNext(req.query.next);
    if (req.session.attendancePortal) {
      return res.redirect(nextUrl);
    }
    return res.render('attendance-portal/login', {
      title: req.t('Employee attendance'),
      nextUrl,
      employeeNo: String(req.query.employee_no || '').trim(),
    });
  } catch (error) {
    next(error);
  }
});

router.post('/attendance/portal/login', async (req, res, next) => {
  try {
    const employeeNo = String(req.body.employee_no || '').trim();
    const pin = String(req.body.pin || '').trim();
    const nextUrl = safeNext(req.body.next);
    if (!employeeNo || !pin) {
      req.flash('error', req.t('Enter your employee number and PIN.'));
      return res.redirect(`/attendance/portal/login?next=${encodeURIComponent(nextUrl)}&employee_no=${encodeURIComponent(employeeNo)}`);
    }
    const employee = await one(
      `SELECT e.id, e.employee_no, e.first_name, e.last_name, e.status,
              c.pin_hash, c.status AS credential_status, c.failed_attempts, c.locked_until,
              (c.locked_until IS NOT NULL AND c.locked_until > NOW()) AS is_locked
         FROM employees e
         JOIN employee_portal_credentials c ON c.employee_id = e.id
        WHERE e.employee_no = ? LIMIT 1`,
      [employeeNo],
    );
    if (!employee || employee.status === 'inactive' || employee.credential_status !== 'active') {
      req.flash('error', req.t('Invalid employee number or PIN.'));
      return res.redirect(`/attendance/portal/login?next=${encodeURIComponent(nextUrl)}&employee_no=${encodeURIComponent(employeeNo)}`);
    }
    if (Number(employee.is_locked) === 1) {
      req.flash('error', req.t('Too many attempts. Try again in a few minutes.'));
      return res.redirect(`/attendance/portal/login?next=${encodeURIComponent(nextUrl)}&employee_no=${encodeURIComponent(employeeNo)}`);
    }
    const valid = await bcrypt.compare(pin, employee.pin_hash);
    if (!valid) {
      await query(
        `UPDATE employee_portal_credentials
            SET failed_attempts = failed_attempts + 1,
                locked_until = IF(failed_attempts + 1 >= ?, DATE_ADD(NOW(), INTERVAL ? MINUTE), locked_until)
          WHERE employee_id = ?`,
        [MAX_FAILED_ATTEMPTS, LOCK_MINUTES, employee.id],
      );
      req.flash('error', req.t('Invalid employee number or PIN.'));
      return res.redirect(`/attendance/portal/login?next=${encodeURIComponent(nextUrl)}&employee_no=${encodeURIComponent(employeeNo)}`);
    }

    await query(
      `UPDATE employee_portal_credentials
          SET failed_attempts = 0, locked_until = NULL, last_login_at = NOW(), last_login_ip = ?
        WHERE employee_id = ?`,
      [clientIp(req), employee.id],
    );
    req.session.attendancePortal = {
      employeeId: Number(employee.id),
      employeeNo: employee.employee_no,
      name: employeeName(employee),
      loggedAt: Date.now(),
    };
    return res.redirect(nextUrl);
  } catch (error) {
    next(error);
  }
});

router.post('/attendance/portal/logout', (req, res) => {
  req.session.attendancePortal = null;
  req.flash('success', req.t('You have signed out from the attendance portal.'));
  return res.redirect('/attendance/portal/login');
});

router.get('/attendance/portal', async (req, res, next) => {
  try {
    const employee = await loadPortalEmployee(req);
    if (!employee) {
      return res.redirect('/attendance/portal/login?next=/attendance/portal');
    }
    const today = nowInArgentina();
    const state = await getDayState(employee.id, today.date);
    return res.render('attendance-portal/home', {
      title: req.t('Employee attendance'),
      employee,
      today,
      state,
      locationLabel,
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------- QR entry
router.get('/a/:token', async (req, res, next) => {
  try {
    const site = await loadSite(req.params.token);
    if (!site) {
      return renderMessage(res, 404, req.t('Attendance site not found'), req.t('This QR code is not active. Ask your supervisor for a new one.'));
    }
    const employee = await loadPortalEmployee(req);
    if (!employee) {
      const nextUrl = `/a/${encodeURIComponent(req.params.token)}`;
      return res.redirect(`/attendance/portal/login?next=${encodeURIComponent(nextUrl)}`);
    }
    const today = nowInArgentina();
    const state = await getDayState(employee.id, today.date);
    return res.render('attendance-portal/confirm', {
      title: req.t('Clock in or out'),
      employee,
      site,
      today,
      state,
      locationLabel,
      duplicateWindow: 60,
      recentPunch: isRecentPunch(state, today),
    });
  } catch (error) {
    next(error);
  }
});

router.post('/attendance/portal/punch/:token', async (req, res, next) => {
  try {
    const site = await loadSite(req.params.token);
    if (!site) {
      return renderMessage(res, 404, req.t('Attendance site not found'), req.t('This QR code is not active. Ask your supervisor for a new one.'));
    }
    const employee = await loadPortalEmployee(req);
    if (!employee) {
      return res.redirect(`/attendance/portal/login?next=${encodeURIComponent(`/a/${req.params.token}`)}`);
    }
    const geoStatus = ['ok', 'denied', 'unavailable'].includes(req.body.geo_status)
      ? req.body.geo_status
      : 'unavailable';
    const result = await recordWebPunch({
      site,
      employeeId: employee.id,
      ipAddress: clientIp(req),
      userAgent: String(req.get('user-agent') || '').slice(0, 255),
      geo: {
        status: geoStatus,
        latitude: req.body.latitude,
        longitude: req.body.longitude,
        accuracy: req.body.accuracy,
      },
    });
    const time = String(result.punchAt || '').slice(11, 16);
    if (result.duplicate) {
      req.flash('warning', req.t('You already clocked within the last minute. Wait a moment before trying again.'));
    } else {
      const message = result.action === 'out'
        ? req.t('Clock-out recorded at {time}.', { time })
        : req.t('Clock-in recorded at {time}.', { time });
      req.flash('success', message);
      if (result.location && result.location.location_status === 'outside') {
        req.flash('warning', req.t('The punch was recorded outside the site radius ({distance} m).', {
          distance: result.location.distance_m,
        }));
      }
    }
    return res.redirect(`/a/${encodeURIComponent(req.params.token)}`);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
