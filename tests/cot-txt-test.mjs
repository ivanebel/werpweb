/**
 * Unit checks for the ARBA COT TXT generator and catalogs.
 *
 * Run without a database:
 *   npm run test:cot
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const catalogs = require('../src/lib/cot/catalogs.js');
const builder = require('../src/lib/cot/builder.js');
const arbaClient = require('../src/lib/cot/arbaClient.js');

// --------------------------------------------------------------- catalogs
assert.equal(catalogs.isValidCuit('30715071440'), true);
assert.equal(catalogs.isValidCuit('30685849751'), true);
assert.equal(catalogs.isValidCuit('30715071441'), false);
assert.equal(catalogs.isValidGtin('7798342131430'), true);
assert.equal(catalogs.isValidGtin('7798342131431'), false);
assert.equal(catalogs.normalizeProvinceCode('Buenos Aires'), 'B');
assert.equal(catalogs.normalizeProvinceCode('Entre Ríos'), 'E');
assert.equal(catalogs.normalizeProvinceCode('ER'), 'E');
assert.equal(catalogs.normalizeProvinceCode('CABA'), 'C');
assert.equal(catalogs.isValidPlate('AE917OR'), true);
assert.equal(catalogs.isValidPlate('IBI-702'), true);
assert.equal(catalogs.isValidPlate('INVALID'), false);
assert.deepEqual(catalogs.splitStreetAddress('Av. San Martín 4991'), {
  street: 'Av. San Martín',
  number: '4991',
});

// -------------------------------------------------------------- generator
const baseSettings = {
  arca_cuit: '30715071440',
  company_name: 'Working SRL',
};
const baseCotSettings = {
  legal_name: 'WORKING SRL',
  street: 'BVARD. PEDRO JURADO',
  street_number: '175',
  address_complement: '',
  floor: '',
  apartment: '',
  neighborhood: '',
  postal_code: '2820',
  city: 'GUALEGUAYCHÚ',
  province_code: 'E',
  plant_number: '001',
  door_number: '001',
  next_sequence: 507,
  route_type: 'R',
  origin_holder: 0,
  delivery_at_origin: 0,
  destination_holder: 1,
};
const baseDelivery = {
  id: 1,
  customer_id: 5,
  supplier_id: null,
  status: 'pending',
  delivery_date: '2026-12-17',
  cot_departure_date: '2026-12-17',
  cot_departure_time: null,
  packing_slip_no: '00001-00001944',
  sales_order_id: 8,
  order_subtotal: 1000,
  order_discount_total: 0,
  customer_name: 'DIA ARGENTINA SA',
  customer_tax_id: '30685849751',
  customer_tax_id_type: 'CUIT',
  warehouse_id: 1,
  warehouse_address: 'GUATAMBÚ 1841',
  warehouse_city: 'BURZACO',
  warehouse_state: 'Buenos Aires',
  warehouse_postal: '1852',
  warehouse_cot_destination_gtin: '7798342131430',
  carrier_tax_id: '30716094517',
  carrier_license_plate: 'AE917OR',
};
const unitItem = {
  id: 1,
  product_id: 3,
  sku: 'SKU-00003',
  product_name: 'QUESO CREMOSO 260GR',
  product_unit: 'pcs',
  sold_by_weight: 0,
  brand_name: 'GRAN ALDEA',
  cot_nomenclature_code: '040690',
  ean13: '7798342131430',
  sale_gross_price: 100,
  slip_units: 180,
  quantity: 180,
  order_unit_price: 2044.9,
  order_tax_rate: 21,
};

const result = builder.buildDeliveryPayload({
  delivery: baseDelivery,
  items: [unitItem],
  settings: baseSettings,
  cotSettings: baseCotSettings,
  sequence: 507,
  fileDate: '2026-12-17',
  today: '2026-12-17',
});
assert.deepEqual(result.errors, []);
assert.equal(result.filename, 'TB_30715071440_001001_20261217_000507.txt');
assert.equal(result.numero_unico, '0910000100001944');
assert.ok(result.content.endsWith('\r\n'));
assert.ok(result.content.includes('\r\n03|040690|3|18000|7798342131430|GRAN ALDEA - QUESO CREMOSO 260GR|UNIDADES|18000\r\n'));
assert.ok(result.content.includes('\r\n04|1\r\n'));
const lines = result.content.split('\r\n').filter(Boolean);
assert.equal(lines.length, 4);
assert.ok(lines[0] === '01|30715071440');
assert.equal(lines[1].split('|').length, 44);
assert.equal(lines[2].split('|').length, 8);
assert.equal(lines[3], '04|1');
const fields02 = lines[1].split('|');
assert.equal(fields02[0], '02');
assert.equal(fields02[1], '20261217');
assert.equal(fields02[2], '0910000100001944');
assert.equal(fields02[3], '20261217');
assert.equal(fields02[5], 'E');
assert.equal(fields02[9], '30685849751');
assert.equal(fields02[10], 'DIA ARGENTINA SA');
assert.equal(fields02[18], '1852');
assert.equal(fields02[19], 'BURZACO');
assert.equal(fields02[20], 'B');
assert.equal(fields02[21], '7798342131430');
assert.equal(fields02[23], '30715071440');
assert.equal(fields02[24], 'WORKING SRL');
assert.equal(fields02[34], 'E');
assert.equal(fields02[35], '30716094517');
assert.equal(fields02[36], 'R');
assert.equal(fields02[40], 'AE917OR');
assert.equal(fields02[43], result.payload.amount_cents);
// 180 units * (2044.90 / 1.21) = 304,200.00 net
assert.equal(result.payload.amount_cents, '30420000');

// Weight product: quantity comes from slip_weight_kg and uses ARBA unit code 1.
const kgResult = builder.buildDeliveryPayload({
  delivery: {
    ...baseDelivery,
    warehouse_cot_street: 'AV. SAN MARTIN',
    warehouse_cot_street_number: '4991',
    warehouse_cot_city: 'FLORIDA',
    warehouse_cot_postal_code: '1602',
    warehouse_cot_province_code: 'B',
  },
  items: [{
    id: 2,
    product_id: 129,
    sku: 'SKU-00128',
    product_name: 'QUESO SARDO FRESCO TROZADO KG',
    product_unit: 'pcs',
    sold_by_weight: 1,
    weight_kg: 0.25,
    brand_name: 'GRAN ALDEA',
    cot_nomenclature_code: '040690',
    ean13: null,
    dun14: '2403873000005',
    sale_gross_price: 2649.5,
    slip_units: 500,
    slip_weight_kg: 1497.76,
    quantity: 1,
    order_unit_price: null,
    order_tax_rate: null,
  }],
  settings: baseSettings,
  cotSettings: baseCotSettings,
  sequence: 508,
  fileDate: '2026-12-17',
  today: '2026-12-17',
});
assert.deepEqual(kgResult.errors, []);
assert.equal(kgResult.filename, 'TB_30715071440_001001_20261217_000508.txt');
assert.ok(kgResult.content.includes(`\r\n03|040690|1|149776|2403873000005|${kgResult.payload.lines[0].description}|KILOGRAMOS|149776\r\n`));
assert.ok(kgResult.payload.lines[0].description.length <= 40);
assert.equal(kgResult.payload.lines[0].is_weight, true);
assert.equal(kgResult.payload.amount_cents, '396831512'); // 1497.76 kg * 2649.50 fallback product price

// Missing fields produce validation errors instead of a partial file.
const invalid = builder.buildDeliveryPayload({
  delivery: {
    ...baseDelivery,
    status: 'delivered',
    supplier_id: 9,
    warehouse_cot_destination_gtin: null,
    warehouse_postal: null,
    carrier_tax_id: null,
    carrier_license_plate: 'BAD',
  },
  items: [{
    ...unitItem,
    cot_nomenclature_code: null,
    ean13: null,
    dun14: null,
    sku: null,
    sale_gross_price: 0,
    order_unit_price: 0,
  }],
  settings: { company_tax_id: '30715071440' },
  cotSettings: { ...baseCotSettings, street: '', province_code: 'ZZ' },
  sequence: 1,
  fileDate: '2026-12-17',
  today: '2026-12-17',
});
assert.ok(invalid.errors.length >= 8);
assert.equal(invalid.content, '');

// ------------------------------------------------------ ARBA XML parsing
const successXml = `<?xml version="1.0" encoding="ISO-8859-1"?><TBCOMPROBANTE>
  <cuitEmpresa>30715071440</cuitEmpresa>
  <numeroComprobante>788667084</numeroComprobante>
  <nombreArchivo>TB_30715071440_001001_20261217_000508.txt</nombreArchivo>
  <codigoIntegridad>2580362da3da20367d053ed8cf58b442</codigoIntegridad>
  <validacionesRemitos class="list">
    <remito>
      <numeroUnico>0910000100001944</numeroUnico>
      <procesado>SI</procesado>
      <cot>3087671005</cot>
    </remito>
    <remito>
      <numeroUnico>0910000100032054</numeroUnico>
      <procesado>NO</procesado>
      <errores class="list">
        <error>
          <codigo>22</codigo>
          <descripcion>El campo FECHA_SALIDA_TRANSPORTE es inválido o inexistente.</descripcion>
        </error>
      </errores>
    </remito>
  </validacionesRemitos>
</TBCOMPROBANTE>`;
const parsedSuccess = arbaClient.parseCotResponse(successXml);
assert.equal(parsedSuccess.kind, 'success');
assert.equal(parsedSuccess.numeroComprobante, '788667084');
assert.equal(parsedSuccess.codigoIntegridad, '2580362da3da20367d053ed8cf58b442');
assert.equal(parsedSuccess.remitos.length, 2);
assert.deepEqual(parsedSuccess.remitos[0], {
  numeroUnico: '0910000100001944',
  procesado: 'SI',
  cot: '3087671005',
  errors: [],
});
assert.equal(parsedSuccess.remitos[1].procesado, 'NO');
assert.equal(parsedSuccess.remitos[1].errors.length, 1);
assert.equal(parsedSuccess.remitos[1].errors[0].codigo, '22');
assert.ok(parsedSuccess.remitos[1].errors[0].descripcion.includes('FECHA_SALIDA_TRANSPORTE'));

const generalErrorXml = `<?xml version="1.0" encoding="ISO-8859-1"?><TBError>
  <tipoError>A20</tipoError>
  <codigoError>N2</codigoError>
  <mensajeError>Error de prueba</mensajeError>
</TBError>`;
const parsedError = arbaClient.parseCotResponse(generalErrorXml);
assert.equal(parsedError.kind, 'error');
assert.deepEqual(parsedError.generalError, {
  tipoError: 'A20',
  codigoError: 'N2',
  mensajeError: 'Error de prueba',
});

const parsedUnknown = arbaClient.parseCotResponse('<html><body>Error</body></html>');
assert.equal(parsedUnknown.kind, 'unknown');
assert.ok(parsedUnknown.parseError);

assert.equal(arbaClient.normalizeNumeroUnico(' 091 00001 00001944 '), '0910000100001944');
const latin1 = new Uint8Array(Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><x>Guatambú</x>', 'latin1'));
const decoded = arbaClient.decodeResponse(latin1, 'text/xml; charset=ISO-8859-1');
assert.ok(decoded.includes('Guatambú'));

console.log('COT TXT and ARBA response checks passed.');
