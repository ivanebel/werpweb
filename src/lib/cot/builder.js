'use strict';

const catalogs = require('./catalogs');

const round2 = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

function defaultTranslate(key, params = {}) {
  return String(key).replace(/\{(\w+)\}/g, (match, name) => (
    params[name] === undefined || params[name] === null ? match : String(params[name])
  ));
}

function pushIssue(list, t, key, params = {}) {
  list.push(t(key, params));
}

function requireField(errors, t, value, key, params = {}) {
  if (!String(value || '').trim()) {
    pushIssue(errors, t, key, params);
    return false;
  }
  return true;
}

function fieldValue(value) {
  const text = catalogs.normalizeText(value);
  return text || ' ';
}

function buildDeliveryPayload({
  delivery,
  items = [],
  settings = {},
  cotSettings = {},
  sequence = null,
  fileDate = catalogs.localDateISO(),
  today = catalogs.localDateISO(),
  t = defaultTranslate,
} = {}) {
  const errors = [];
  const warnings = [];
  const config = cotSettings || {};
  const appSettings = settings || {};
  const d = delivery || {};
  const fileDateISO = catalogs.parseIsoDate(fileDate) || catalogs.localDateISO();
  const todayISO = catalogs.parseIsoDate(today) || catalogs.localDateISO();
  const sequenceNumber = Number(sequence === null || sequence === undefined ? config.next_sequence : sequence);

  // -------------------------------------------------------------- eligibility
  if (!d.id) pushIssue(errors, t, 'Delivery not found.');
  if (d.supplier_id || !d.customer_id) {
    pushIssue(errors, t, 'COT is only available for sales deliveries to customers.');
  }
  if (!['pending', 'shipped'].includes(String(d.status || ''))) {
    pushIssue(errors, t, 'COT is only available for pending or shipped deliveries.');
  }
  const packingSlip = String(d.packing_slip_no || '').trim();
  if (!/^\d{5}-\d{8}$/.test(packingSlip)) {
    pushIssue(errors, t, 'The delivery does not have a valid packing slip number.');
  }
  const numeroUnico = /^\d{5}-\d{8}$/.test(packingSlip) ? `091${packingSlip.replace('-', '')}` : '';

  // --------------------------------------------------------------- origin data
  const companyCuit = catalogs.digits(appSettings.arca_cuit || appSettings.company_tax_id || '');
  if (!companyCuit || !catalogs.isValidCuit(companyCuit)) {
    pushIssue(errors, t, 'Configure a valid company CUIT for COT.');
  }

  const rawLegalName = String(config.legal_name || appSettings.company_name || '').trim();
  const legalName = catalogs.normalizeText(rawLegalName, 50);
  if (!legalName) pushIssue(errors, t, 'COT origin legal name is required.');
  else if (rawLegalName.length > 50) pushIssue(warnings, t, 'COT origin legal name was truncated to 50 characters.');

  const originStreetRaw = String(config.street || '').trim();
  const originStreet = catalogs.normalizeText(originStreetRaw, 40);
  if (!originStreet) pushIssue(errors, t, 'COT origin street is required in COT settings.');
  else if (originStreetRaw.length > 40) pushIssue(warnings, t, 'COT origin street was truncated to 40 characters.');

  const originComplementRaw = String(config.address_complement || '').trim();
  const originComplement = originComplementRaw ? catalogs.normalizeComplement(originComplementRaw) : '';
  if (originComplement === null) pushIssue(errors, t, 'COT origin address complement is invalid.');
  const originNumberRaw = String(config.street_number || '').trim();
  let originNumber = originNumberRaw;
  if (originComplement === 'S/N') originNumber = '0';
  if (originComplement !== 'S/N') {
    if (!/^\d{1,5}$/.test(originNumber) || Number(originNumber) <= 0) {
      pushIssue(errors, t, 'COT origin street number must be between 1 and 5 digits.');
    }
  }

  const originPostal = catalogs.normalizeText(config.postal_code, 8);
  if (!originPostal) pushIssue(errors, t, 'COT origin postal code is required in COT settings.');
  const originCityRaw = String(config.city || '').trim();
  const originCity = catalogs.normalizeText(originCityRaw, 50);
  if (!originCity) pushIssue(errors, t, 'COT origin city is required in COT settings.');
  else if (originCityRaw.length > 50) pushIssue(warnings, t, 'COT origin city was truncated to 50 characters.');
  const originProvince = catalogs.normalizeProvinceCode(config.province_code);
  if (!originProvince) pushIssue(errors, t, 'COT origin province is required in COT settings.');

  const plantNumber = String(config.plant_number || '001').trim().padStart(3, '0');
  const doorNumber = String(config.door_number || '001').trim().padStart(3, '0');
  if (!/^\d{3}$/.test(plantNumber)) pushIssue(errors, t, 'COT plant number must contain exactly 3 digits.');
  if (!/^\d{3}$/.test(doorNumber)) pushIssue(errors, t, 'COT door number must contain exactly 3 digits.');
  if (!Number.isInteger(sequenceNumber) || sequenceNumber < 1 || sequenceNumber > 999999) {
    pushIssue(errors, t, 'COT sequence must be between 1 and 999999.');
  }
  const routeType = ['U', 'R', 'M'].includes(String(config.route_type || '').toUpperCase())
    ? String(config.route_type).toUpperCase()
    : 'R';

  // ---------------------------------------------------------- delivery details
  const emissionDate = catalogs.parseIsoDate(d.delivery_date);
  if (!emissionDate) pushIssue(errors, t, 'The delivery date is invalid.');
  const departureRaw = d.cot_departure_date ? catalogs.parseIsoDate(d.cot_departure_date) : emissionDate;
  if (!departureRaw) {
    pushIssue(errors, t, 'COT departure date is invalid.');
  } else if (emissionDate) {
    const minDate = catalogs.addDays(todayISO, -1);
    const maxDate = catalogs.addDays(todayISO, 30);
    if (departureRaw < emissionDate || departureRaw < minDate || departureRaw > maxDate) {
      pushIssue(errors, t, 'COT departure date must be on or after the delivery date and between yesterday and 30 days from today.');
    }
  }
  const departureTimeRaw = catalogs.digits(d.cot_departure_time || '');
  if (departureTimeRaw && !/^([01]\d|2[0-3])[0-5]\d$/.test(departureTimeRaw)) {
    pushIssue(errors, t, 'COT departure time must be a valid HHMM time.');
  }
  const departureTime = departureTimeRaw && /^([01]\d|2[0-3])[0-5]\d$/.test(departureTimeRaw) ? departureTimeRaw : ' ';

  // --------------------------------------------------------------- destination
  const hasWarehouse = Boolean(d.warehouse_id);
  const destStreetRaw = String((hasWarehouse ? d.warehouse_cot_street : d.customer_cot_street) || '').trim();
  const destNumberRaw = String((hasWarehouse ? d.warehouse_cot_street_number : d.customer_cot_street_number) || '').trim();
  const destAddressLine = String((hasWarehouse ? d.warehouse_address : d.customer_address) || '').trim();
  const parsedDest = catalogs.splitStreetAddress(destAddressLine);
  const destStreetRawResolved = destStreetRaw || parsedDest.street;
  const destNumberRawResolved = destNumberRaw || parsedDest.number;
  const destStreet = catalogs.normalizeText(destStreetRawResolved, 40);
  const destStreetOriginalLength = String(destStreetRawResolved || '').trim().length;
  if (!destStreet) pushIssue(errors, t, 'Destination street is required for COT.');
  else if (destStreetOriginalLength > 40) pushIssue(warnings, t, 'Destination street was truncated to 40 characters.');

  const destComplementRaw = String(
    (hasWarehouse ? d.warehouse_cot_address_complement : d.customer_cot_address_complement) || '',
  ).trim();
  let destComplement = destComplementRaw ? catalogs.normalizeComplement(destComplementRaw) : '';
  if (destComplement === null) pushIssue(errors, t, 'Destination address complement is invalid.');
  let destNumber = destNumberRawResolved;
  if (!destNumber) {
    destNumber = '0';
    if (!destComplement) destComplement = 'S/N';
  }
  if (destComplement === 'S/N') destNumber = '0';
  if (destComplement !== 'S/N' && (!/^\d{1,5}$/.test(destNumber) || Number(destNumber) <= 0)) {
    pushIssue(errors, t, 'Destination street number must be between 1 and 5 digits.');
  }

  const destPostalRaw = String(
    (hasWarehouse ? d.warehouse_cot_postal_code : d.customer_cot_postal_code)
      || (hasWarehouse ? d.warehouse_postal : d.customer_postal)
      || '',
  ).trim();
  const destPostal = catalogs.normalizeText(destPostalRaw, 8);
  if (!destPostal) pushIssue(errors, t, 'Destination postal code is required for COT.');
  else if (destPostalRaw.length > 8) pushIssue(warnings, t, 'Destination postal code was truncated to 8 characters.');

  const destCityRaw = String(
    (hasWarehouse ? d.warehouse_cot_city : d.customer_cot_city)
      || (hasWarehouse ? d.warehouse_city : d.customer_city)
      || '',
  ).trim();
  const destCity = catalogs.normalizeText(destCityRaw, 50);
  if (!destCity) pushIssue(errors, t, 'Destination city is required for COT.');
  else if (destCityRaw.length > 50) pushIssue(warnings, t, 'Destination city was truncated to 50 characters.');

  const rawProvince = (hasWarehouse ? d.warehouse_cot_province_code : d.customer_cot_province_code)
    || (hasWarehouse ? d.warehouse_state : d.customer_state);
  const destProvince = catalogs.normalizeProvinceCode(rawProvince);
  if (!destProvince) pushIssue(errors, t, 'Destination province is required and must be a valid ARBA province code.');

  const destGtin = catalogs.digits(
    (hasWarehouse ? d.warehouse_cot_destination_gtin : '')
      || d.customer_cot_destination_gtin
      || '',
  );
  if (!destGtin) pushIssue(errors, t, 'Destination GTIN is required for COT.');
  else if (!catalogs.isValidGtin(destGtin)) {
    pushIssue(errors, t, 'Destination GTIN must be a valid 8, 12, 13 or 14 digit GTIN.');
  }

  const customerTaxType = String(d.customer_tax_id_type || 'CUIT').toUpperCase();
  const customerTaxDigits = catalogs.digits(d.customer_tax_id || '');
  const customerNameRaw = String(d.customer_cot_name || d.customer_name || '').trim();
  const customerName = catalogs.normalizeText(customerNameRaw, 50);
  let recipientCuit = ' ';
  let consumerFinal = '0';
  let recipientDocType = ' ';
  let recipientDoc = ' ';
  if (customerTaxType === 'DNI') {
    consumerFinal = '1';
    recipientDocType = 'DNI';
    recipientDoc = customerTaxDigits.slice(0, 11);
    if (!customerTaxDigits) pushIssue(errors, t, 'Customer DNI is required for COT.');
  } else {
    if (!customerTaxDigits || !catalogs.isValidCuit(customerTaxDigits)) {
      pushIssue(errors, t, 'The delivery does not have a valid customer CUIT.');
    } else {
      recipientCuit = customerTaxDigits;
    }
  }
  if (!customerName && consumerFinal !== '1') pushIssue(errors, t, 'Customer name is required for COT.');
  else if (customerNameRaw.length > 50) pushIssue(warnings, t, 'Customer name was truncated to 50 characters.');
  const recipientName = customerName || 'NR';
  const destinationHolder = consumerFinal === '1'
    ? '0'
    : (Number(config.destination_holder) === 0 ? '0' : '1');

  // ------------------------------------------------------------------ transport
  const carrierCuit = catalogs.digits(d.carrier_tax_id || '');
  if (!carrierCuit || !catalogs.isValidCuit(carrierCuit)) {
    pushIssue(errors, t, 'Select a carrier with a valid CUIT in the transport details.');
  }
  const plate = catalogs.normalizePlate(d.carrier_license_plate || '');
  if (!catalogs.isValidPlate(plate)) {
    pushIssue(errors, t, 'The vehicle license plate is missing or invalid.');
  }

  // ---------------------------------------------------------------------- lines
  const amountDiscountRaw = Number(d.order_discount_total) || 0;
  const amountSubtotalRaw = Number(d.order_subtotal) || 0;
  const discountFactor = d.sales_order_id && amountSubtotalRaw > 0
    ? Math.max(0, 1 - Math.min(amountDiscountRaw, amountSubtotalRaw) / amountSubtotalRaw)
    : 1;

  const linePreviews = [];
  let totalNet = 0;

  for (const item of Array.isArray(items) ? items : []) {
    if (!item || Number(item.product_id || 0) <= 0) {
      pushIssue(errors, t, 'All COT items must be linked to a product.');
      continue;
    }
    const productLabel = item.product_name || item.sku || `#${item.product_id}`;
    const nomenclature = catalogs.normalizeText(item.cot_nomenclature_code || '', 6).replace(/\s+/g, '');
    if (!/^\d{6}$/.test(nomenclature)) {
      pushIssue(errors, t, 'Product {product} has no COT nomenclature code (6 digits).', { product: productLabel });
    }

    const unit = catalogs.unitForProduct({
      sold_by_weight: item.sold_by_weight,
      unit: item.product_unit,
    });
    let quantity = 0;
    if (unit.isWeight) {
      const slipWeight = Number(item.slip_weight_kg) || 0;
      quantity = slipWeight > 0
        ? slipWeight
        : (Number(item.quantity) || 0) * (Number(item.weight_kg) || 0);
    } else {
      const slipUnits = Number(item.slip_units) || 0;
      quantity = slipUnits > 0 ? slipUnits : (Number(item.quantity) || 0);
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      pushIssue(errors, t, 'Product {product} has no shipped quantity for COT.', { product: productLabel });
    }
    const quantityCents = catalogs.formatCents(quantity);
    if (quantityCents.length > 15) {
      pushIssue(errors, t, 'Product {product} quantity is too large for COT.', { product: productLabel });
    }

    const ownCodeRaw = String(item.ean13 || item.dun14 || item.sku || '').trim();
    const ownCode = catalogs.normalizeText(ownCodeRaw, 25);
    if (!ownCode) pushIssue(errors, t, 'Product {product} has no GTIN or product code for COT.', { product: productLabel });
    else if (ownCodeRaw.length > 25) pushIssue(warnings, t, 'Product {product} own code was truncated to 25 characters.', { product: productLabel });
    if (!item.ean13 && !item.dun14 && item.sku) {
      pushIssue(warnings, t, 'Product {product} uses its SKU as own product code because it has no EAN/GTIN.', { product: productLabel });
    }

    const descriptionRaw = String(
      item.brand_name
        ? `${item.brand_name} - ${item.product_name || ''}`
        : (item.product_name || ''),
    ).trim();
    const description = catalogs.normalizeText(descriptionRaw, 40);
    if (!description) pushIssue(errors, t, 'Product {product} has no description for COT.', { product: productLabel });
    else if (descriptionRaw.length > 40) pushIssue(warnings, t, 'Product {product} description was truncated to 40 characters.', { product: productLabel });

    let netUnitPrice = 0;
    let priceSource = null;
    const orderUnitPrice = Number(item.order_unit_price) || 0;
    if (orderUnitPrice > 0) {
      const taxRate = Math.max(0, Number(item.order_tax_rate) || 0);
      netUnitPrice = orderUnitPrice / (1 + taxRate / 100);
      priceSource = 'order';
    } else {
      const fallbackPrice = Number(item.sale_gross_price) || 0;
      if (fallbackPrice > 0) {
        netUnitPrice = fallbackPrice;
        priceSource = 'product';
      }
    }
    if (!netUnitPrice) {
      pushIssue(errors, t, 'Product {product} has no sale price for COT.', { product: productLabel });
    }
    const lineAmount = round2(quantity * netUnitPrice * discountFactor);
    totalNet += lineAmount;

    linePreviews.push({
      product_id: Number(item.product_id),
      sku: item.sku || '',
      name: item.product_name || '',
      brand_name: item.brand_name || '',
      description,
      nomenclature_code: nomenclature,
      unit_code: unit.code,
      unit_description: unit.description,
      is_weight: unit.isWeight,
      quantity: round2(quantity),
      quantity_cents: quantityCents,
      own_code: ownCode,
      net_unit_price: round2(netUnitPrice),
      price_source: priceSource,
      amount: lineAmount,
      delivery_item_id: item.id || null,
    });
  }

  if (!linePreviews.length) {
    pushIssue(errors, t, 'The delivery does not have items with products for COT.');
  }

  totalNet = round2(totalNet);
  if (linePreviews.length && totalNet <= 0) {
    pushIssue(errors, t, 'The delivery total for COT must be greater than zero.');
  }
  const importeCents = catalogs.formatCents(totalNet);
  if (importeCents.length > 14) {
    pushIssue(errors, t, 'The delivery total is too large for COT.');
  }

  const sequenceLabel = String(sequenceNumber).padStart(6, '0');
  const filename = Number.isInteger(sequenceNumber) && sequenceNumber >= 1
    ? `TB_${companyCuit}_${plantNumber}${doorNumber}_${fileDateISO.replace(/-/g, '')}_${sequenceLabel}.txt`
    : '';

  // ---------------------------------------------------------------- TXT output
  const dateEmission = emissionDate ? emissionDate.replace(/-/g, '') : '';
  const dateDeparture = departureRaw ? departureRaw.replace(/-/g, '') : '';
  const record02 = [
    '02',
    dateEmission,
    numeroUnico || ' ',
    dateDeparture,
    departureTime,
    'E',
    consumerFinal,
    recipientDocType,
    recipientDoc,
    recipientCuit,
    fieldValue(recipientName),
    destinationHolder,
    fieldValue(destStreet),
    fieldValue(destNumber),
    fieldValue(destComplement),
    fieldValue((hasWarehouse ? d.warehouse_cot_floor : d.customer_cot_floor) || ''),
    fieldValue((hasWarehouse ? d.warehouse_cot_apartment : d.customer_cot_apartment) || ''),
    fieldValue((hasWarehouse ? d.warehouse_cot_neighborhood : d.customer_cot_neighborhood) || ''),
    fieldValue(destPostal),
    fieldValue(destCity),
    destProvince || ' ',
    destGtin || ' ',
    Number(config.delivery_at_origin) === 1 ? 'SI' : 'NO',
    companyCuit || ' ',
    fieldValue(legalName),
    Number(config.origin_holder) === 1 ? '1' : '0',
    fieldValue(originStreet),
    fieldValue(originNumber),
    fieldValue(originComplement || ''),
    fieldValue(config.floor || ''),
    fieldValue(config.apartment || ''),
    fieldValue(config.neighborhood || ''),
    fieldValue(originPostal),
    fieldValue(originCity),
    originProvince || ' ',
    carrierCuit || ' ',
    routeType,
    ' ',
    ' ',
    ' ',
    fieldValue(plate),
    ' ',
    '0',
    importeCents,
  ];

  const lines = [];
  if (!errors.length) {
    lines.push(`01|${companyCuit}`);
    lines.push(record02.join('|'));
    for (const line of linePreviews) {
      lines.push([
        '03',
        line.nomenclature_code,
        line.unit_code,
        line.quantity_cents,
        line.own_code,
        line.description,
        line.unit_description,
        line.quantity_cents,
      ].join('|'));
    }
    lines.push('04|1');
  }
  const content = errors.length ? '' : `${lines.join('\r\n')}\r\n`;

  return {
    filename,
    numero_unico: numeroUnico,
    sequence: sequenceNumber,
    file_date: fileDateISO,
    content,
    errors,
    warnings,
    payload: {
      cuit: companyCuit,
      plant_number: plantNumber,
      door_number: doorNumber,
      route_type: routeType,
      recipient: {
        consumidor_final: consumerFinal,
        tipo_documento: recipientDocType === ' ' ? '' : recipientDocType,
        documento: recipientDoc === ' ' ? '' : recipientDoc,
        cuit: recipientCuit === ' ' ? '' : recipientCuit,
        razon_social: recipientName,
        tenedor: destinationHolder === '1',
      },
      destination: {
        calle: destStreet,
        numero: destNumber,
        complemento: destComplement,
        piso: catalogs.normalizeText((hasWarehouse ? d.warehouse_cot_floor : d.customer_cot_floor) || ''),
        departamento: catalogs.normalizeText((hasWarehouse ? d.warehouse_cot_apartment : d.customer_cot_apartment) || ''),
        barrio: catalogs.normalizeText((hasWarehouse ? d.warehouse_cot_neighborhood : d.customer_cot_neighborhood) || ''),
        codigo_postal: destPostal,
        localidad: destCity,
        provincia: destProvince || '',
        gtin: destGtin,
      },
      origin: {
        cuit: companyCuit,
        razon_social: legalName,
        tenedor: Number(config.origin_holder) === 1,
        calle: originStreet,
        numero: originNumber,
        complemento: originComplement || '',
        piso: catalogs.normalizeText(config.floor || ''),
        departamento: catalogs.normalizeText(config.apartment || ''),
        barrio: catalogs.normalizeText(config.neighborhood || ''),
        codigo_postal: originPostal,
        localidad: originCity,
        provincia: originProvince || '',
        entrega_domicilio_origen: Number(config.delivery_at_origin) === 1,
      },
      carrier: {
        cuit: carrierCuit,
        tipo_recorrido: routeType,
        patente: plate,
      },
      emission_date: emissionDate || '',
      departure_date: departureRaw || '',
      departure_time: departureTime === ' ' ? '' : departureTime,
      amount: totalNet,
      amount_cents: importeCents,
      lines: linePreviews,
      line_count: linePreviews.length,
    },
  };
}

module.exports = {
  buildDeliveryPayload,
  round2,
};
