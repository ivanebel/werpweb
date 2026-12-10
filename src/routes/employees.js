'use strict';

const express = require('express');
const { makeResourceRouter } = require('./resource');
const { query, one } = require('../db');
const { formatDuration, formatTime, todayISO } = require('../lib/helpers');
const { buildEmployeeReport } = require('../lib/employeeReport');

const router = express.Router();
const basePath = '/employees';

function validDate(value) {
  const raw = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(new Date(`${raw}T00:00:00Z`).getTime());
}

function resolveRange(req) {
  const today = todayISO();
  const defaultFrom = `${today.slice(0, 7)}-01`;
  let from = validDate(req.query.from) ? String(req.query.from).slice(0, 10) : defaultFrom;
  let to = validDate(req.query.to) ? String(req.query.to).slice(0, 10) : today;
  if (from > to) [from, to] = [to, from];
  return { from, to };
}

async function validateClockId(data, req, existingId = 0) {
  if (!data.clock_id) return {};
  const duplicate = await one(
    'SELECT id FROM employees WHERE clock_id = ? AND id <> ? LIMIT 1',
    [data.clock_id, existingId],
  );
  return duplicate ? { clock_id: req.t('This Clock ID is already used by another employee.') } : {};
}

const fields = [
  { name: 'employee_no', label: 'Employee no.', type: 'text', section: 'Employee', help: 'Leave blank to generate automatically.', maxLength: 30 },
  { name: 'clock_id', label: 'Clock ID', type: 'text', section: 'Employee', help: 'Identifier used by the time clock. Attendance imports match employees by this value.', maxLength: 40 },
  { name: 'status', label: 'Status', type: 'select', default: 'active', section: 'Employee', options: [
    { value: 'active', label: 'Active' },
    { value: 'on_leave', label: 'On leave' },
    { value: 'inactive', label: 'Inactive' },
  ] },
  { name: 'first_name', label: 'First name', type: 'text', required: true, section: 'Employee' },
  { name: 'last_name', label: 'Last name', type: 'text', required: true, section: 'Employee' },
  { name: 'email', label: 'Email', type: 'email', section: 'Contact' },
  { name: 'phone', label: 'Phone', type: 'tel', section: 'Contact' },
  { name: 'address', label: 'Address', type: 'text', full: true, section: 'Contact' },
  { name: 'job_title', label: 'Job title', type: 'text', section: 'Employment' },
  { name: 'department', label: 'Department', type: 'text', section: 'Employment' },
  { name: 'employment_type', label: 'Employment type', type: 'select', default: 'full_time', section: 'Employment', options: [
    { value: 'full_time', label: 'Full time' },
    { value: 'part_time', label: 'Part time' },
    { value: 'contract', label: 'Contract' },
    { value: 'intern', label: 'Intern' },
  ] },
  { name: 'hire_date', label: 'Hire date', type: 'date', section: 'Employment' },
  { name: 'end_date', label: 'End date', type: 'date', section: 'Employment' },
  { name: 'salary', label: 'Annual salary', type: 'decimal', min: 0, default: 0, section: 'Compensation' },
  { name: 'notes', label: 'Notes', type: 'textarea', full: true, section: 'Notes' },
];

const resourceRouter = makeResourceRouter({
  key: 'employees',
  basePath: '/employees',
  title: 'Employees',
  singular: 'Employee',
  table: 'employees',
  numberField: 'employee_no',
  number: { prefix: 'EMP', year: false, pad: 4 },
  titleField: 'full_name',
  searchFields: ['t.employee_no', 't.clock_id', 't.first_name', 't.last_name', 't.email', 't.job_title', 't.department'],
  filters: [{ name: 'status', label: 'Status', options: [
    { value: 'active', label: 'Active' },
    { value: 'on_leave', label: 'On leave' },
    { value: 'inactive', label: 'Inactive' },
  ] }],
  orderBy: 't.last_name ASC, t.first_name ASC',
  select: "t.*, CONCAT(t.first_name, ' ', t.last_name) AS full_name",
  fields,
  beforeCreate: (data, req) => validateClockId(data, req),
  beforeUpdate: (data, req, existing) => validateClockId(data, req, existing.id),
  columns: [
    { key: 'full_name', label: 'Employee', type: 'primary', sub: 'employee_no' },
    { key: 'clock_id', label: 'Clock ID' },
    { key: 'job_title', label: 'Job title' },
    { key: 'department', label: 'Department' },
    { key: 'employment_type', label: 'Type', type: 'status' },
    { key: 'email', label: 'Email' },
    { key: 'hire_date', label: 'Hired', type: 'date' },
    { key: 'status', label: 'Status', type: 'status' },
  ],
  relatedLoader: async (row) => {
    const assignments = await query(
      `SELECT a.*, s.name AS shift_name
         FROM employee_shift_assignments a
         JOIN shifts s ON s.id = a.shift_id
        WHERE a.employee_id = ?
        ORDER BY a.effective_from DESC`,
      [row.id],
    );
    const attendance = await query(
      `SELECT id, work_date, clock_in, clock_out, worked_minutes, punctuality
         FROM attendance_records
        WHERE employee_id = ?
        ORDER BY work_date DESC
        LIMIT 10`,
      [row.id],
    );
    const siteAssignments = await query(
      `SELECT s.id, s.code, s.name, s.kind, eas.pos_location_id,
              p.code AS pos_code, p.name AS pos_name
         FROM employee_attendance_sites eas
         JOIN attendance_sites s ON s.id = eas.attendance_site_id
         LEFT JOIN pos_locations p ON p.id = eas.pos_location_id
        WHERE eas.employee_id = ?
        ORDER BY s.name`,
      [row.id],
    );
    return [
      {
        title: 'Attendance locations',
        href: '/attendance/sites',
        columns: [
          { key: 'site_name', label: 'Location' },
          { key: 'site_kind', label: 'Type', type: 'key' },
          { key: 'pos_name', label: 'Point of sale' },
        ],
        rows: siteAssignments.map((assignment) => ({
          id: assignment.id,
          site_name: `${assignment.name} (${assignment.code})`,
          site_kind: assignment.kind === 'pos' ? 'Point of sale' : assignment.kind === 'factory' ? 'Factory' : 'Other',
          pos_name: assignment.pos_name
            ? `${assignment.pos_code ? `${assignment.pos_code} · ` : ''}${assignment.pos_name}`
            : '—',
        })),
        emptyText: 'No attendance locations assigned yet. Assign them from Attendance sites.',
      },
      {
        title: 'Shift assignments',
        href: '/shifts',
        columns: [
          { key: 'shift_name', label: 'Shift' },
          { key: 'effective_from', label: 'From', type: 'date' },
          { key: 'effective_to', label: 'To', type: 'date' },
          { key: 'tardiness', label: 'Tardiness grace', align: 'right' },
          { key: 'early_leave', label: 'Early-leave grace', align: 'right' },
        ],
        rows: assignments.map((assignment) => ({
          id: assignment.id,
          shift_name: assignment.shift_name,
          effective_from: assignment.effective_from,
          effective_to: assignment.effective_to || 'Open-ended',
          tardiness: assignment.grace_minutes_override !== null
            ? `${assignment.grace_minutes_override} min`
            : 'Shift default',
          early_leave: assignment.early_leave_grace_minutes_override !== null
            ? `${assignment.early_leave_grace_minutes_override} min`
            : 'Shift default',
        })),
        emptyText: 'No shift assigned yet.',
      },
      {
        title: 'Recent attendance',
        href: `/attendance?employee_id=${row.id}`,
        columns: [
          { key: 'work_date', label: 'Date', type: 'date' },
          { key: 'clock_in', label: 'Clock in' },
          { key: 'clock_out', label: 'Clock out' },
          { key: 'worked', label: 'Worked', align: 'right' },
          { key: 'punctuality', label: 'Punctuality', type: 'status' },
        ],
        rows: attendance.map((record) => ({
          id: record.id,
          work_date: record.work_date,
          clock_in: formatTime(record.clock_in) || '—',
          clock_out: record.clock_out ? formatTime(record.clock_out) : '—',
          worked: record.worked_minutes !== null ? formatDuration(record.worked_minutes) : '—',
          punctuality: record.punctuality,
        })),
        emptyText: 'No attendance records yet.',
      },
    ];
  },
});

async function renderEmployeeReport(req, res, next, { print = false } = {}) {
  try {
    const { from, to } = resolveRange(req);
    const report = await buildEmployeeReport(req.params.id, from, to);
    if (!report) {
      return next(Object.assign(new Error(req.t('{item} not found.', { item: req.t('Employee') })), { status: 404 }));
    }

    const printQuery = new URLSearchParams({ from, to }).toString();
    const printUrl = `${basePath}/${report.employee.id}/report/print?${printQuery}`;

    if (print) {
      return res.render('employees/report-print', {
        title: `${req.t('Attendance report')} · ${report.employee.full_name}`,
        report,
      });
    }

    return res.render('employees/report', {
      title: req.t('Attendance report'),
      active: 'employees',
      breadcrumbs: [
        { label: req.t('Employees'), href: basePath },
        { label: report.employee.full_name, href: `${basePath}/${report.employee.id}` },
        { label: req.t('Attendance report') },
      ],
      report,
      from,
      to,
      printUrl,
    });
  } catch (err) {
    return next(err);
  }
}

router.get('/:id(\\d+)/report', (req, res, next) => renderEmployeeReport(req, res, next));
router.get('/:id(\\d+)/report/print', (req, res, next) => renderEmployeeReport(req, res, next, { print: true }));

router.use(resourceRouter);

module.exports = router;
