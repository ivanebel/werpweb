/**
 * Unit checks for the Telegram command parser and Spanish formatters.
 *
 * These do not touch Telegram or the database. Run with:
 *   npm run test:telegram
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const commands = require('../src/lib/telegram/commands.js');
const queries = require('../src/lib/telegram/queries.js');
const format = require('../src/lib/telegram/formatters.js');
const config = require('../src/config.js');

assert.deepEqual(commands.parseCommand('/produccion'), { command: 'produccion', args: '' });
assert.deepEqual(commands.parseCommand('/produccion planificadas'), {
  command: 'produccion',
  args: 'planificadas',
});
assert.equal(commands.parseCommand('/producción').command, 'produccion');
assert.equal(commands.parseCommand('/produccion@company_bot').command, 'produccion');
assert.deepEqual(commands.parseCommand('/orden PRD-2026-0006'), {
  command: 'orden',
  args: 'PRD-2026-0006',
});
assert.equal(commands.parseCommand('hola').command, null);
assert.equal(commands.normalizeWord('En-Proceso'), 'en-proceso');

assert.deepEqual(format.statusesForFilter('planificadas'), ['planned']);
assert.deepEqual(format.statusesForFilter('en proceso'), ['in_progress']);
assert.deepEqual(format.statusesForFilter('todas'), [
  'planned', 'released', 'in_progress', 'completed', 'cancelled',
]);
assert.deepEqual(format.statusesForFilter('otra-cosa'), ['planned', 'released', 'in_progress']);

assert.equal(format.statusLabel('in_progress'), 'En proceso');
assert.equal(format.formatDate('2026-11-10'), '10/11/2026');
assert.equal(format.formatDate(null), '—');
assert.equal(format.formatQty(1234.5), '1.234,5');
assert.equal(format.escapeHtml('<b>&</b>'), '&lt;b&gt;&amp;&lt;/b&gt;');

const previousPublicUrl = config.telegram.appPublicUrl;
config.telegram.appPublicUrl = 'https://erp.example.com';
assert.equal(
  format.orderLink({ id: 8 }),
  '<a href="https://erp.example.com/manufacturing/production-orders/8/readonly">Abrir en el ERP</a>',
);
config.telegram.appPublicUrl = previousPublicUrl;

const listText = format.formatOrderList({
  total: 2,
  shown: 1,
  orders: [{
    id: 8,
    production_no: 'PRD-2026-0006',
    status: 'in_progress',
    due_date: '2026-11-10',
    products: [{ name: 'Aurora Pendant 100', quantity: 4, unit: 'pcs' }],
  }],
}, ['planned', 'released', 'in_progress']);
assert.ok(listText.includes('Órdenes de producción'));
assert.ok(listText.includes('PRD-2026-0006'));
assert.ok(listText.includes('En proceso'));
assert.ok(listText.includes('Aurora Pendant 100'));
assert.ok(listText.includes('Hay 1 orden(es) más.'));

const detailText = format.formatOrderDetail(
  {
    id: 8,
    production_no: 'PRD-2026-0006',
    status: 'in_progress',
    start_date: '2026-10-27',
    due_date: '2026-11-10',
  },
  [{ name: 'Aurora Pendant 100', quantity: 4, unit: 'pcs', lot_number: '27.10.26' }],
  [{
    material_name: 'Test extrusion class',
    unit: 'pcs',
    quantity_required: 400,
    quantity_allocated: 400,
    quantity_consumed: 100,
    shortage_qty: 0,
  }],
);
assert.ok(detailText.includes('Inicio: 27/10/2026'));
assert.ok(detailText.includes('Asignado 400'));
assert.ok(detailText.includes('Consumido 100'));
assert.ok(detailText.includes('Sin faltantes de materiales.'));

const shortageText = format.formatShortages({
  total: 1,
  shown: 1,
  orders: [{
    id: 9,
    production_no: 'PRD-2026-0007',
    status: 'planned',
    due_date: '2026-11-12',
    materials: [{ name: 'Mozzarella', unit: 'kg', shortage_qty: 120 }],
  }],
});
assert.ok(shortageText.includes('Órdenes con faltantes de materiales'));
assert.ok(shortageText.includes('Mozzarella: faltan 120 kg'));

assert.ok(format.helpMessage().includes('/produccion'));
assert.ok(format.helpMessage().includes('/orden PRD-2026-0006'));
assert.ok(format.helpMessage().includes('/stock 32'));
assert.ok(format.helpMessage().includes('/price 32'));
assert.ok(format.helpMessage().includes('/tareas'));
assert.ok(format.helpMessage().includes('/incidentes'));
assert.ok(format.helpMessage().includes('/incidente INC-2026-0001'));
assert.ok(format.linkInstructions().includes('/vincular'));

assert.deepEqual(queries.skuCandidates('32'), ['32', 'SKU-00032']);
assert.deepEqual(queries.skuCandidates('SKU-32'), ['SKU-32', 'SKU-00032']);
assert.deepEqual(queries.skuCandidates('sku-00032'), ['SKU-00032']);
assert.deepEqual(queries.skuCandidates('AUR-P100'), ['AUR-P100']);
assert.deepEqual(queries.skuCandidates(''), []);

const stockText = format.formatProductStock(
  {
    sku: 'SKU-00032',
    name: 'Producto de prueba',
    unit: 'pcs',
    stock_qty: 4,
    reorder_level: 5,
    track_stock: 1,
    status: 'active',
  },
  'SKU-00032',
  '32',
);
assert.ok(stockText.includes('Producto de prueba'));
assert.ok(stockText.includes('SKU-00032'));
assert.ok(stockText.includes('Buscado como: 32'));
assert.ok(stockText.includes('Stock actual: <b>4 pcs</b>'));
assert.ok(stockText.includes('Bajo stock'));

const noStockText = format.formatStockNotFound('99999', ['99999', 'SKU-99999']);
assert.ok(noStockText.includes('No encontré un producto'));
assert.ok(noStockText.includes('SKU-99999'));
assert.ok(noStockText.includes('/stock 32'));

const priceText = format.formatProductPrice(
  {
    sku: 'SKU-00032',
    name: 'Producto de prueba',
    brand_name: 'Marca de prueba',
    cost_gross_price: 10,
    cost_price: 12.1,
    sale_gross_price: 20,
    sale_price: 24.2,
    status: 'active',
  },
  '32',
  'USD',
);
assert.ok(priceText.includes('<b>Marca de prueba - Producto de prueba</b>'));
assert.ok(priceText.includes('Buscado como: 32'));
assert.ok(priceText.includes('Costo bruto'));
assert.ok(priceText.includes('Costo neto'));
assert.ok(priceText.includes('Venta bruta'));
assert.ok(priceText.includes('Venta neta'));

const noPriceText = format.formatPriceNotFound('99999', ['99999', 'SKU-99999']);
assert.ok(noPriceText.includes('No encontré un producto'));
assert.ok(noPriceText.includes('/price 32'));

// Task and incident filters.
assert.equal(queries.taskFilterFromArgs(''), 'mias');
assert.equal(queries.taskFilterFromArgs('para hoy'), 'hoy');
assert.equal(queries.taskFilterFromArgs('Vencidas'), 'vencidas');
assert.equal(queries.taskFilterFromArgs('esta semana'), 'semana');
assert.equal(queries.taskFilterFromArgs('sin asignar'), 'sin-asignar');
assert.equal(queries.taskFilterFromArgs('todas'), 'todas');
assert.equal(queries.taskFilterFromArgs('otra cosa'), 'mias');
assert.equal(queries.incidentFilterFromArgs(''), 'activos');
assert.equal(queries.incidentFilterFromArgs('míos'), 'mios');
assert.equal(queries.incidentFilterFromArgs('críticos'), 'urgentes');
assert.equal(queries.incidentFilterFromArgs('sin asignar'), 'sin-asignar');
assert.equal(queries.incidentFilterFromArgs('todos'), 'todos');

// Task formatters.
const taskListText = format.formatTaskList({
  filter: 'mias',
  total: 2,
  shown: 1,
  tasks: [{
    id: 4,
    title: 'Cambiar <filtro>',
    due_date: '2020-01-02',
    priority: 'high',
    area: 'maintenance',
    assigned_name: 'Ana',
  }],
}, 'mias');
assert.ok(taskListText.includes('Mis tareas pendientes'));
assert.ok(taskListText.includes('Cambiar &lt;filtro&gt;'));
assert.ok(taskListText.includes('Vencida'));
assert.ok(taskListText.includes('Prioridad: Alta'));
assert.ok(taskListText.includes('Hay 1 tarea(s) más.'));

const allTasksText = format.formatTaskList({
  filter: 'todas',
  total: 1,
  shown: 1,
  tasks: [{
    id: 4,
    title: 'Revisar tanque',
    due_date: '2099-01-02',
    priority: 'low',
    area: 'production',
    assigned_employee_first: 'Pedro',
    assigned_employee_last: 'Pérez',
  }],
}, 'todas');
assert.ok(allTasksText.includes('Todas las tareas pendientes'));
assert.ok(allTasksText.includes('Responsable: Pedro Pérez'));

const taskConfirmText = format.formatTaskConfirmation({
  id: 4,
  title: 'Cambiar <filtro>',
  description: 'Línea 1 & revisar',
  due_date: '2020-01-02',
  priority: 'high',
  area: 'maintenance',
  assigned_name: 'Ana',
}, { actorName: 'Ana <Admin>' });
assert.ok(taskConfirmText.includes('¿Completar esta tarea?'));
assert.ok(taskConfirmText.includes('Cambiar &lt;filtro&gt;'));
assert.ok(taskConfirmText.includes('Línea 1 &amp; revisar'));
assert.ok(taskConfirmText.includes('Ana &lt;Admin&gt;'));
assert.ok(!taskConfirmText.includes('<filtro>'));

const taskCompletedText = format.formatTaskCompleted({
  title: 'Cambiar <filtro>',
  due_date: '2020-01-02',
}, { actorName: 'Ana' });
assert.ok(taskCompletedText.includes('Tarea completada'));
assert.ok(taskCompletedText.includes('Cambiar &lt;filtro&gt;'));

// Incident formatters.
const incidentListText = format.formatIncidentList({
  filter: 'activos',
  total: 2,
  shown: 1,
  incidents: [{
    id: 9,
    incident_no: 'INC-2026-0005',
    title: 'Fuga <aceite>',
    area: 'production',
    severity: 'critical',
    status: 'open',
    assigned_to_name: 'Pedro',
    due_at: '2026-12-20',
    last_activity_at: '2026-12-14 10:30:00',
  }],
}, 'activos');
assert.ok(incidentListText.includes('Incidentes activos'));
assert.ok(incidentListText.includes('INC-2026-0005'));
assert.ok(incidentListText.includes('Fuga &lt;aceite&gt;'));
assert.ok(incidentListText.includes('Crítica'));
assert.ok(incidentListText.includes('Responsable: Pedro'));
assert.ok(incidentListText.includes('Hay 1 incidente(s) más.'));

const incidentDetailText = format.formatIncidentDetail({
  id: 9,
  incident_no: 'INC-2026-0005',
  title: 'Fuga <aceite>',
  description: 'Perdida en línea 2',
  resolution: null,
  area: 'production',
  severity: 'high',
  status: 'in_progress',
  reported_by_name: 'Ana',
  reported_at: '2026-12-14 09:00:00',
  assigned_to_name: null,
  due_at: '2026-12-20',
  machine_name: 'Extrusora 1',
  last_activity_at: '2026-12-14 10:30:00',
});
assert.ok(incidentDetailText.includes('INC-2026-0005'));
assert.ok(incidentDetailText.includes('Fuga &lt;aceite&gt;'));
assert.ok(incidentDetailText.includes('Estado: En proceso · Severidad: Alta'));
assert.ok(incidentDetailText.includes('Responsable: Sin asignar'));
assert.ok(incidentDetailText.includes('Extrusora 1'));

// Callback parsing and permissions.
assert.deepEqual(commands.parseCallbackData('task:complete:12'), {
  domain: 'task',
  action: 'complete',
  id: 12,
});
assert.deepEqual(commands.parseCallbackData('incident:view:5'), {
  domain: 'incident',
  action: 'view',
  id: 5,
});
assert.equal(commands.parseCallbackData('task:complete:0'), null);
assert.equal(commands.parseCallbackData('task:nope:1'), null);
assert.equal(commands.parseCallbackData('incident:edit:1'), null);

const staffLink = { id: 99, user_id: 7, role: 'staff' };
assert.equal(commands.canCompleteTask({ status: 'pending', assigned_to: 7 }, staffLink), true);
assert.equal(commands.canCompleteTask({ status: 'pending', assigned_to: 8 }, staffLink), false);
assert.equal(commands.canCompleteTask({ status: 'completed', assigned_to: 7 }, staffLink), false);
assert.equal(
  commands.canCompleteTask({ status: 'pending', assigned_to: 8 }, { ...staffLink, role: 'manager' }),
  true,
);

// Inline keyboard builders.
const previousUrlForButtons = config.telegram.appPublicUrl;
config.telegram.appPublicUrl = 'https://erp.example.com';
const taskKeyboard = commands.buildTaskListReplyMarkup({
  tasks: [{
    id: 4,
    title: 'Cambiar filtro',
    due_date: '2026-12-20',
    status: 'pending',
    assigned_to: 7,
  }],
}, staffLink);
assert.equal(taskKeyboard.inline_keyboard[0][0].callback_data, 'task:complete:4');
assert.equal(taskKeyboard.inline_keyboard[1][0].url, 'https://erp.example.com/tasks');

const otherTaskKeyboard = commands.buildTaskListReplyMarkup({
  tasks: [{
    id: 5,
    title: 'Tarea ajena',
    due_date: '2026-12-20',
    status: 'pending',
    assigned_to: 8,
  }],
}, staffLink);
assert.equal(otherTaskKeyboard.inline_keyboard.length, 1, 'only the agenda link should be shown');
assert.equal(otherTaskKeyboard.inline_keyboard[0][0].url, 'https://erp.example.com/tasks');

const confirmKeyboard = commands.buildTaskConfirmReplyMarkup(4);
assert.equal(confirmKeyboard.inline_keyboard[0][0].callback_data, 'task:confirm:4');
assert.equal(confirmKeyboard.inline_keyboard[0][1].callback_data, 'task:cancel:4');

const incidentKeyboard = commands.buildIncidentListReplyMarkup({
  incidents: [{ id: 9, incident_no: 'INC-2026-0005' }],
});
assert.equal(incidentKeyboard.inline_keyboard[0][0].callback_data, 'incident:view:9');
assert.equal(incidentKeyboard.inline_keyboard[1][0].url, 'https://erp.example.com/incidents');

const incidentDetailKeyboard = commands.buildIncidentDetailReplyMarkup({ id: 9 });
assert.equal(incidentDetailKeyboard.inline_keyboard[0][0].url, 'https://erp.example.com/incidents/9');
config.telegram.appPublicUrl = previousUrlForButtons;

console.log('All Telegram checks passed.');
