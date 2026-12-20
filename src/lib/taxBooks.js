'use strict';

const { query } = require('../db');
const { todayISO } = require('./helpers');
const {
  round2,
  monthRange,
  normalizeTaxText,
  classifyPurchaseLevy,
} = require('./taxes');
const { isExemptVatCode } = require('./vatRates');

const BOOK_TYPES = ['purchases', 'sales', 'pos', 'withholdings'];
const PURCHASE_STATUSES = ['received', 'paid', 'overdue'];
const SALES_STATUSES = ['sent', 'paid', 'overdue'];
const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];
const MONTH_SHORT = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

const PURCHASE_TYPE_ORDER = ['FC', 'ND', 'TK', 'NC'];
const SALES_TYPE_ORDER = ['FCE', 'NCE', 'NDE', 'FC', 'NC', 'ND', 'TK'];

const POS_TICKET_TYPES = {
  'TIQUE (*)': { type: 'TK', letter: 'B', credit: false },
  'TIQUE FACTURA A (*)': { type: 'TKA', letter: 'A', credit: false },
  'TIQUE NOTA DE CREDITO B (*)': { type: 'TCB', letter: 'B', credit: true },
};

function parsePeriod(period) {
  const raw = String(period || '').trim().slice(0, 7);
  let from;
  let to;
  if (/^\d{4}-\d{2}$/.test(raw)) {
    const month = Number(raw.slice(5, 7));
    if (month >= 1 && month <= 12) {
      from = `${raw}-01`;
      const last = new Date(Date.UTC(Number(raw.slice(0, 4)), month, 0)).getUTCDate();
      to = `${raw}-${String(last).padStart(2, '0')}`;
    }
  }
  if (!from) {
    const range = monthRange(todayISO(), 0);
    from = range.from;
    to = range.to;
  }
  return { period: from.slice(0, 7), from, to };
}

function periodParts(period) {
  return {
    year: Number(period.slice(0, 4)),
    month: Number(period.slice(5, 7)),
  };
}

function monthName(period) {
  return MONTH_NAMES[periodParts(period).month - 1] || period;
}

function monthShortYear(period) {
  const { year, month } = periodParts(period);
  return `${MONTH_SHORT[month - 1] || String(month).padStart(2, '0')}${String(year).slice(-2)}`;
}

function dateDMY(value) {
  const raw = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return '';
  return `${raw.slice(8, 10)}/${raw.slice(5, 7)}/${raw.slice(0, 4)}`;
}

function onlyDigits(value) {
  return String(value === undefined || value === null ? '' : value).replace(/\D/g, '');
}

function formatCuit(value) {
  const digits = onlyDigits(value);
  if (digits.length === 11) {
    return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`;
  }
  return String(value || '').trim();
}

function toNumberSafe(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function displayCurrency(code) {
  const normalized = String(code || 'ARS').trim().toUpperCase();
  if (!normalized || normalized === 'ARS' || normalized === 'PES') return 'PES';
  return normalized;
}

function parseInvoiceNumber(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^(\d{1,6})\s*[-/]\s*(\d{1,12})$/);
  if (!match) return null;
  const pv = Number.parseInt(match[1], 10);
  const numberRaw = match[2];
  const number = numberRaw.length <= 15 ? Number(numberRaw) : numberRaw;
  if (!pv || !numberRaw) return null;
  return { pv, number };
}

function letterForCode(code) {
  const c = Number(code);
  const map = {
    1: 'A', 2: 'A', 3: 'A', 4: 'A', 5: 'A', 51: 'A', 52: 'A', 53: 'A', 54: 'A', 55: 'A',
    81: 'A', 112: 'A', 115: 'A',
    201: 'A', 202: 'A', 203: 'A',
    6: 'B', 7: 'B', 8: 'B', 9: 'B', 10: 'B', 61: 'B', 82: 'B', 113: 'B', 116: 'B',
    206: 'B', 207: 'B', 208: 'B',
    11: 'C', 12: 'C', 13: 'C', 15: 'C', 16: 'C', 109: 'C', 111: 'C', 114: 'C', 117: 'C',
    211: 'C', 212: 'C', 213: 'C',
  };
  if (map[c]) return map[c];
  return '';
}

function letterFromName(name) {
  const text = normalizeTaxText(name);
  if (/\bFCE\b|\bNCE\b|\bNDE\b/.test(text)) {
    const match = text.match(/\b(?:FCE|NCE|NDE)\b[^A-C]*\b([ABC])\b/);
    if (match) return match[1];
  }
  if (/\bFACTURA\b|\bNOTA DE CREDITO\b|\bNOTA DE DEBITO\b/.test(text)) {
    const match = text.match(/\b([ABC])\b(?!.*\b[ABC]\b)/);
    if (match) return match[1];
  }
  const tail = text.match(/\b([ABC])\s*$/);
  return tail ? tail[1] : '';
}

function documentInfo(code, name) {
  const c = Number(code);
  const text = normalizeTaxText(name);
  const letter = letterForCode(c) || letterFromName(name);
  if (c === 999 || text.includes('NO FISCAL')) {
    return { excluded: true, purchaseType: null, salesType: null, letter: null, credit: false };
  }
  const isFce = [201, 202, 203, 206, 207, 208, 211, 212, 213].includes(c)
    || /\bFCE\b|\bNCE\b|\bNDE\b|MIPYMES/.test(text);
  const isTicket = [80, 81, 82, 83, 109, 110, 111, 112, 113, 114, 115, 116, 117].includes(c)
    || text.includes('TIQUE')
    || text.includes('TICKET');
  const isCredit = [3, 8, 13, 43, 44, 48, 53, 90, 110, 113, 114, 203, 208, 213].includes(c)
    || text.includes('NOTA DE CREDITO');
  const isDebit = [2, 7, 12, 37, 45, 46, 47, 52, 115, 116, 117, 202, 207, 212].includes(c)
    || text.includes('NOTA DE DEBITO');
  const isInvoice = [1, 6, 11, 51, 81, 82, 111, 201, 206, 211].includes(c)
    || text.includes('FACTURA');

  let purchaseType = null;
  let salesType = null;
  if (isTicket) {
    purchaseType = 'TK';
    salesType = 'TK';
  } else if (isFce) {
    purchaseType = isCredit ? 'NC' : (isDebit ? 'ND' : 'FC');
    salesType = isCredit ? 'NCE' : (isDebit ? 'NDE' : 'FCE');
  } else if (isCredit) {
    purchaseType = 'NC';
    salesType = 'NC';
  } else if (isDebit) {
    purchaseType = 'ND';
    salesType = 'ND';
  } else if (isInvoice) {
    purchaseType = 'FC';
    salesType = 'FC';
  }
  return {
    excluded: false,
    purchaseType,
    salesType,
    letter: letter || null,
    credit: isCredit,
  };
}

function isCreditType(type) {
  return type === 'NC' || type === 'NCE' || type === 'TCB' || String(type || '').startsWith('TC');
}

function normalizeRate(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function formatPercentLabel(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '';
  return `${n.toFixed(2).replace('.', ',')}%`;
}

function pushMapList(map, key, value) {
  const list = map.get(key) || [];
  list.push(value);
  map.set(key, list);
  return list;
}

async function loadItems(table, fk, ids) {
  const map = new Map();
  if (!ids.length) return map;
  const placeholders = ids.map(() => '?').join(', ');
  const rows = await query(
    `SELECT \`${fk}\` AS invoice_id, id, description, tax_rate, vat_code, line_total
       FROM \`${table}\`
      WHERE \`${fk}\` IN (${placeholders})
      ORDER BY id`,
    ids,
  );
  for (const row of rows) pushMapList(map, Number(row.invoice_id), row);
  return map;
}

function computePurchaseBuckets(invoice, items) {
  const subtotal = Math.max(0, toNumberSafe(invoice.subtotal));
  const total = Math.max(0, toNumberSafe(invoice.total));
  const levyTotal = Math.max(0, toNumberSafe(invoice.levy_total));
  const totalBeforeLevies = Math.max(0, round2(total - levyTotal));
  const ratio = subtotal > 0 ? Math.min(1, Math.max(0, totalBeforeLevies / subtotal)) : 1;

  const raw = {
    net0: 0, net105: 0, vat105: 0, net21: 0, vat21: 0, net27: 0, vat27: 0, exempt: 0,
  };
  const unsupportedRates = [];
  let hasItems = false;

  for (const item of items || []) {
    const lineGross = Math.max(0, toNumberSafe(item.line_total)) * ratio;
    const rate = Math.max(0, toNumberSafe(item.tax_rate));
    const vatCode = String(item.vat_code || '').trim();
    hasItems = true;
    if (isExemptVatCode(vatCode)) {
      raw.exempt += lineGross;
    } else if (Math.abs(rate) < 0.005) {
      raw.net0 += lineGross;
    } else if (Math.abs(rate - 10.5) < 0.005) {
      const base = lineGross / 1.105;
      raw.net105 += base;
      raw.vat105 += lineGross - base;
    } else if (Math.abs(rate - 21) < 0.005) {
      const base = lineGross / 1.21;
      raw.net21 += base;
      raw.vat21 += lineGross - base;
    } else if (Math.abs(rate - 27) < 0.005) {
      const base = lineGross / 1.27;
      raw.net27 += base;
      raw.vat27 += lineGross - base;
    } else {
      unsupportedRates.push(rate);
    }
  }

  if (!hasItems && totalBeforeLevies > 0.005) {
    return { missingItems: true, unsupportedRates, subtotal, totalBeforeLevies };
  }

  const buckets = {
    net0: round2(raw.net0),
    net105: round2(raw.net105),
    vat105: round2(raw.vat105),
    net21: round2(raw.net21),
    vat21: round2(raw.vat21),
    net27: round2(raw.net27),
    vat27: round2(raw.vat27),
    exempt: round2(raw.exempt),
  };

  // Keep the sum of buckets equal to the invoice goods total (total less
  // perceptions). Any rounding cent is absorbed by the largest net bucket.
  const sumGoods = round2(
    buckets.net0 + buckets.net105 + buckets.vat105 + buckets.net21
    + buckets.vat21 + buckets.net27 + buckets.vat27 + buckets.exempt,
  );
  const difference = round2(totalBeforeLevies - sumGoods);
  if (Math.abs(difference) >= 0.005) {
    if (buckets.net21 > 0) buckets.net21 = round2(buckets.net21 + difference);
    else if (buckets.net105 > 0) buckets.net105 = round2(buckets.net105 + difference);
    else if (buckets.net27 > 0) buckets.net27 = round2(buckets.net27 + difference);
    else if (buckets.net0 > 0) buckets.net0 = round2(buckets.net0 + difference);
    else buckets.exempt = round2(buckets.exempt + difference);
  }

  buckets.totalNet = round2(buckets.net0 + buckets.net105 + buckets.net21 + buckets.net27);
  buckets.totalVat = round2(buckets.vat105 + buckets.vat21 + buckets.vat27);
  return { ...buckets, unsupportedRates, subtotal, totalBeforeLevies };
}

function computeSalesAmounts(invoice, items) {
  const subtotal = Math.max(0, toNumberSafe(invoice.subtotal));
  const total = Math.abs(round2(toNumberSafe(invoice.total)));
  const ratio = subtotal > 0 ? Math.min(1, Math.max(0, total / subtotal)) : 1;
  let vatRaw = 0;
  let hasItems = false;
  for (const item of items || []) {
    const rate = Math.max(0, toNumberSafe(item.tax_rate));
    const lineGross = Math.max(0, toNumberSafe(item.line_total)) * ratio;
    const vatCode = String(item.vat_code || '').trim();
    hasItems = true;
    if (isExemptVatCode(vatCode) || rate < 0.005) continue;
    vatRaw += lineGross * (rate / (100 + rate));
  }
  if (!hasItems) {
    vatRaw = Math.abs(toNumberSafe(invoice.tax_total)) * ratio;
  }
  const vat = round2(vatRaw);
  const net = round2(total - vat);
  return { net, vat, total };
}

async function buildPurchaseBook(rawPeriod) {
  const { period, from, to } = parsePeriod(rawPeriod);
  const [invoices, jurisdictions] = await Promise.all([
    query(
      `SELECT i.id, i.bill_no, i.invoice_date, i.status, i.document_type_code, i.concept_id,
              i.subtotal, i.discount_total, i.tax_total, i.levy_total, i.total,
              i.currency_code, i.exchange_rate, i.notes,
              fdt.name AS document_type_name,
              s.company_name AS supplier_name, s.tax_id AS supplier_tax_id,
              s.vat_situation AS supplier_vat_situation,
              pc.code AS concept_code, pc.name AS concept_name
         FROM purchase_invoices i
         JOIN suppliers s ON s.id = i.supplier_id
         LEFT JOIN fiscal_document_types fdt ON fdt.code = i.document_type_code
         LEFT JOIN purchase_concepts pc ON pc.id = i.concept_id
        WHERE i.invoice_date BETWEEN ? AND ?
          AND i.status IN (${PURCHASE_STATUSES.map(() => '?').join(', ')})
          AND COALESCE(i.document_type_code, 0) <> 999
        ORDER BY i.invoice_date, i.id`,
      [from, to, ...PURCHASE_STATUSES],
    ),
    query('SELECT * FROM tax_jurisdictions ORDER BY code'),
  ]);

  const ids = invoices.map((row) => Number(row.id));
  const [itemsMap, leviesMap, legacyMap] = await Promise.all([
    loadItems('purchase_invoice_items', 'invoice_id', ids),
    (async () => {
      const map = new Map();
      if (!ids.length) return map;
      const placeholders = ids.map(() => '?').join(', ');
      const rows = await query(
        `SELECT l.invoice_id, l.id, l.levy_id, l.code, l.name, l.tax_type,
                l.jurisdiction_id, l.jurisdiction_code, l.jurisdiction_name,
                l.percentage, l.base_amount, l.amount, l.certificate_number,
                tl.tax_type AS definition_tax_type,
                tl.jurisdiction_id AS definition_jurisdiction_id,
                cj.code AS definition_jurisdiction_code,
                cj.name AS definition_jurisdiction_name
           FROM purchase_invoice_levies l
           JOIN tax_levies tl ON tl.id = l.levy_id
           LEFT JOIN tax_jurisdictions cj ON cj.id = tl.jurisdiction_id
          WHERE l.invoice_id IN (${placeholders})
          ORDER BY l.invoice_id, l.sort_order, l.id`,
        ids,
      );
      for (const row of rows) pushMapList(map, Number(row.invoice_id), { ...row, source: 'levy' });
      return map;
    })(),
    (async () => {
      const map = new Map();
      if (!ids.length) return map;
      const placeholders = ids.map(() => '?').join(', ');
      const rows = await query(
        `SELECT p.invoice_id, p.id, p.amount, p.reference, p.certificate_number,
                j.id AS jurisdiction_id, j.code AS jurisdiction_code, j.name AS jurisdiction_name
           FROM purchase_invoice_perceptions p
           JOIN tax_jurisdictions j ON j.id = p.jurisdiction_id
          WHERE p.invoice_id IN (${placeholders})
          ORDER BY p.invoice_id, p.id`,
        ids,
      );
      for (const row of rows) {
        pushMapList(map, Number(row.invoice_id), {
          ...row,
          tax_type: 'iibb',
          definition_tax_type: 'iibb',
          definition_jurisdiction_id: row.jurisdiction_id,
          definition_jurisdiction_code: row.jurisdiction_code,
          definition_jurisdiction_name: row.jurisdiction_name,
          name: `Percepción IIBB ${row.jurisdiction_name || ''}`.trim(),
          code: row.jurisdiction_code || '',
          source: 'legacy',
        });
      }
      return map;
    })(),
  ]);

  const rows = [];
  const errors = [];
  const warnings = [];

  for (const invoice of invoices) {
    const invoiceId = Number(invoice.id);
    const notes = [];
    const info = documentInfo(invoice.document_type_code, invoice.document_type_name);
    if (info.excluded) continue;
    if (!info.purchaseType) {
      errors.push({
        code: 'unknown_document_type',
        invoiceId,
        message: `Comprobante ${invoice.bill_no || invoiceId}: tipo de comprobante no reconocido.`,
      });
      continue;
    }
    if (!info.letter) {
      errors.push({
        code: 'missing_letter',
        invoiceId,
        message: `Comprobante ${invoice.bill_no || invoiceId}: no se pudo determinar la letra.`,
      });
      continue;
    }
    const parsed = parseInvoiceNumber(invoice.bill_no);
    if (!parsed) {
      errors.push({
        code: 'invalid_invoice_number',
        invoiceId,
        message: `Comprobante ${invoice.bill_no || invoiceId}: punto de venta o número inválido.`,
      });
      continue;
    }
    if (!invoice.concept_code) {
      errors.push({
        code: 'missing_concept',
        invoiceId,
        message: `Comprobante ${invoice.bill_no || invoiceId}: falta el concepto de compra.`,
      });
    }
    const cuit = onlyDigits(invoice.supplier_tax_id);
    if (!cuit) {
      errors.push({
        code: 'missing_supplier_cuit',
        invoiceId,
        message: `Comprobante ${invoice.bill_no || invoiceId}: el proveedor no tiene CUIT.`,
      });
    }

    const items = itemsMap.get(invoiceId) || [];
    const buckets = computePurchaseBuckets(invoice, items);
    if (buckets.missingItems) {
      errors.push({
        code: 'missing_items',
        invoiceId,
        message: `Comprobante ${invoice.bill_no || invoiceId}: no tiene líneas y el total no es cero.`,
      });
      continue;
    }
    if (buckets.unsupportedRates && buckets.unsupportedRates.length) {
      errors.push({
        code: 'unsupported_vat_rate',
        invoiceId,
        message: `Comprobante ${invoice.bill_no || invoiceId}: alícuota de IVA no soportada (${buckets.unsupportedRates.join(', ')}%).`,
      });
      continue;
    }

    const levyRows = [
      ...(leviesMap.get(invoiceId) || []),
      ...(legacyMap.get(invoiceId) || []),
    ];
    let ib901 = 0;
    let ib902 = 0;
    let ib908 = 0;
    let percIva = 0;
    let otherPerc = 0;
    const otherDescriptions = [];
    for (const levy of levyRows) {
      const amount = round2(toNumberSafe(levy.amount));
      if (Math.abs(amount) < 0.005) continue;
      const classified = classifyPurchaseLevy(levy, jurisdictions);
      const taxType = classified.classified_tax_type;
      const jurisdiction = classified.effective_jurisdiction_id
        ? jurisdictions.find((j) => Number(j.id) === Number(classified.effective_jurisdiction_id))
        : null;
      const jurisdictionCode = String(
        (jurisdiction && jurisdiction.code)
        || levy.definition_jurisdiction_code
        || levy.jurisdiction_code
        || '',
      ).trim();
      const text = normalizeTaxText(`${levy.code || ''} ${levy.name || ''}`);
      const isVat = taxType === 'vat' || String(levy.code || '').trim() === '900';
      const isIibb = taxType === 'iibb' || jurisdictionCode === '901' || jurisdictionCode === '902' || jurisdictionCode === '908';
      if (isVat && !text.includes('IIBB')) {
        percIva += amount;
      } else if (isIibb) {
        if (jurisdictionCode === '901') ib901 += amount;
        else if (jurisdictionCode === '902') ib902 += amount;
        else if (jurisdictionCode === '908') ib908 += amount;
        else {
          otherPerc += amount;
          otherDescriptions.push(`${levy.name || levy.code || 'Percepción'} (${jurisdictionCode || 'sin jurisdicción'}): $${amount.toFixed(2)}`);
        }
      } else {
        otherPerc += amount;
        otherDescriptions.push(`${levy.name || levy.code || 'Percepción'}: $${amount.toFixed(2)}`);
      }
    }

    const totalPerc = round2(ib901 + ib902 + ib908 + percIva + otherPerc);
    ib901 = round2(ib901);
    ib902 = round2(ib902);
    ib908 = round2(ib908);
    percIva = round2(percIva);
    const percOther = round2(totalPerc - ib901 - ib902 - ib908 - percIva);
    if (otherDescriptions.length) {
      const detail = otherDescriptions.join('; ');
      notes.push(`Percepciones no incluidas en las columnas del libro por $${percOther.toFixed(2)}: ${detail}`);
      warnings.push({
        code: 'unclassified_perceptions',
        invoiceId,
        amount: percOther,
        message: `Comprobante ${invoice.bill_no}: percepciones fuera de 901/902/908/IVA por $${percOther.toFixed(2)}.`,
      });
    }

    const total = round2(toNumberSafe(invoice.total));
    const controlTotal = round2(total - totalPerc - buckets.totalVat - buckets.totalNet - buckets.exempt);
    if (Math.abs(controlTotal) >= 0.005) {
      notes.push(`Diferencia de control total: $${controlTotal.toFixed(2)}`);
      warnings.push({
        code: 'purchase_control_difference',
        invoiceId,
        amount: controlTotal,
        message: `Comprobante ${invoice.bill_no}: diferencia de control por $${controlTotal.toFixed(2)}.`,
      });
    }
    const controlPerc = round2(totalPerc - percIva - ib908 - ib902 - ib901);
    const storedTaxDiff = round2(toNumberSafe(invoice.tax_total) - buckets.totalVat);
    if (Math.abs(storedTaxDiff) > 0.01) {
      notes.push(`IVA del comprobante (${Number(invoice.tax_total).toFixed(2)}) difiere del calculado por líneas (${buckets.totalVat.toFixed(2)}).`);
    }
    if (Math.abs(round2(toNumberSafe(invoice.levy_total) - totalPerc)) > 0.01) {
      warnings.push({
        code: 'purchase_levy_total_mismatch',
        invoiceId,
        message: `Comprobante ${invoice.bill_no}: el total de percepciones del comprobante difiere del detalle.`,
      });
    }

    rows.push({
      invoiceId,
      date: dateDMY(invoice.invoice_date),
      type: info.purchaseType,
      letter: info.letter,
      pv: parsed.pv,
      number: parsed.number,
      concept: invoice.concept_code || '',
      partyName: invoice.supplier_name || '',
      vatSituation: invoice.supplier_vat_situation || '',
      cuit,
      currency: displayCurrency(invoice.currency_code),
      exchangeRate: Number(invoice.exchange_rate) > 0 ? Number(invoice.exchange_rate) : 1,
      net0: buckets.net0,
      net105: buckets.net105,
      vat105: buckets.vat105,
      net21: buckets.net21,
      vat21: buckets.vat21,
      net27: buckets.net27,
      vat27: buckets.vat27,
      totalNet: buckets.totalNet,
      totalVat: buckets.totalVat,
      exempt: buckets.exempt,
      ib901,
      ib902,
      ib908,
      percIva,
      percOther,
      totalPerc,
      total,
      controlTotal,
      controlPerc,
      notes: notes.join(' | '),
      isCredit: info.credit,
    });
  }

  const sumCols = (list) => list.reduce((acc, row) => {
    const sign = row.isCredit ? -1 : 1;
    for (const key of [
      'totalNet', 'totalVat', 'exempt', 'ib901', 'ib902', 'ib908', 'percIva', 'totalPerc', 'total',
    ]) {
      acc[key] = round2((acc[key] || 0) + row[key] * sign);
    }
    return acc;
  }, {});
  const byType = PURCHASE_TYPE_ORDER.map((type) => {
    const typeRows = rows.filter((row) => row.type === type);
    return {
      type,
      count: typeRows.length,
      ...sumCols(typeRows),
    };
  }).filter((group) => group.count > 0);
  const totals = {
    count: rows.length,
    ...sumCols(rows),
    byType,
  };

  return {
    book: 'purchases',
    period,
    from,
    to,
    title: 'Libro de Compras',
    fileName: `Gastos ${monthName(period)} ${period.slice(0, 4)}.xlsx`,
    rows,
    totals,
    errors,
    warnings,
  };
}

async function buildSalesBook(rawPeriod) {
  const { period, from, to } = parsePeriod(rawPeriod);
  const invoices = await query(
    `SELECT i.id, i.invoice_no, i.invoice_date, i.status, i.document_type_code,
            i.subtotal, i.discount_total, i.tax_total, i.total,
            fdt.name AS document_type_name,
            c.company_name AS party_name, c.tax_id AS party_tax_id,
            c.vat_situation AS party_vat_situation
       FROM sales_invoices i
       JOIN customers c ON c.id = i.customer_id
       LEFT JOIN fiscal_document_types fdt ON fdt.code = i.document_type_code
      WHERE i.invoice_date BETWEEN ? AND ?
        AND i.status IN (${SALES_STATUSES.map(() => '?').join(', ')})
        AND COALESCE(i.document_type_code, 0) <> 999
      ORDER BY i.invoice_date, i.id`,
    [from, to, ...SALES_STATUSES],
  );
  const ids = invoices.map((row) => Number(row.id));
  const itemsMap = await loadItems('sales_invoice_items', 'invoice_id', ids);
  const rows = [];
  const errors = [];
  const warnings = [];

  for (const invoice of invoices) {
    const invoiceId = Number(invoice.id);
    const info = documentInfo(invoice.document_type_code, invoice.document_type_name);
    if (info.excluded) continue;
    if (!info.salesType) {
      errors.push({
        code: 'unknown_document_type',
        invoiceId,
        message: `Comprobante ${invoice.invoice_no || invoiceId}: tipo de comprobante no reconocido.`,
      });
      continue;
    }
    if (!info.letter) {
      errors.push({
        code: 'missing_letter',
        invoiceId,
        message: `Comprobante ${invoice.invoice_no || invoiceId}: no se pudo determinar la letra.`,
      });
      continue;
    }
    const parsed = parseInvoiceNumber(invoice.invoice_no);
    if (!parsed) {
      errors.push({
        code: 'invalid_invoice_number',
        invoiceId,
        message: `Comprobante ${invoice.invoice_no || invoiceId}: punto de venta o número inválido.`,
      });
      continue;
    }
    const cuit = onlyDigits(invoice.party_tax_id);
    if (!cuit) {
      errors.push({
        code: 'missing_customer_cuit',
        invoiceId,
        message: `Comprobante ${invoice.invoice_no || invoiceId}: el cliente no tiene CUIT.`,
      });
    }
    const amounts = computeSalesAmounts(invoice, itemsMap.get(invoiceId) || []);
    const storedTax = Math.abs(round2(toNumberSafe(invoice.tax_total)));
    if (Math.abs(storedTax - amounts.vat) > 0.01) {
      warnings.push({
        code: 'sales_vat_difference',
        invoiceId,
        message: `Comprobante ${invoice.invoice_no}: el IVA del comprobante difiere del calculado por líneas.`,
      });
    }
    const isCredit = info.credit || isCreditType(info.salesType);
    rows.push({
      invoiceId,
      date: dateDMY(invoice.invoice_date),
      type: info.salesType,
      letter: info.letter,
      pv: parsed.pv,
      number: parsed.number,
      concept: '02',
      cuit,
      partyName: invoice.party_name || '',
      vatSituation: invoice.party_vat_situation || '',
      net: amounts.net,
      vat: amounts.vat,
      total: amounts.total,
      isCredit,
    });
  }

  const sumCols = (list) => list.reduce((acc, row) => {
    const sign = row.isCredit ? -1 : 1;
    for (const key of ['net', 'vat', 'total']) {
      acc[key] = round2((acc[key] || 0) + row[key] * sign);
    }
    return acc;
  }, {});
  const presentTypes = SALES_TYPE_ORDER.filter((type) => rows.some((row) => row.type === type));
  for (const row of rows) {
    if (!presentTypes.includes(row.type)) presentTypes.push(row.type);
  }
  const byType = presentTypes.map((type) => {
    const typeRows = rows.filter((row) => row.type === type);
    return {
      type,
      count: typeRows.length,
      ...sumCols(typeRows),
    };
  });
  const totals = {
    count: rows.length,
    ...sumCols(rows),
    byType,
  };

  return {
    book: 'sales',
    period,
    from,
    to,
    title: 'Libro de Ventas Planta',
    fileName: `Ventas Fabrica ${monthShortYear(period)}.xlsx`,
    rows,
    totals,
    errors,
    warnings,
  };
}

async function buildPosSalesBook(rawPeriod) {
  const { period, from, to } = parsePeriod(rawPeriod);
  const sales = await query(
    `SELECT s.id, s.pos_id, s.ticket_type, s.ticket_number, s.sale_date,
            s.customer_name, s.customer_doc_type, s.customer_doc_number,
            s.customer_vat_situation, s.subtotal, s.discount_total, s.tax_total, s.total,
            l.code AS pos_code, l.name AS pos_name, l.fiscal_point_of_sale,
            l.legacy_pos_number
       FROM pos_sales s
       JOIN pos_locations l ON l.id = s.pos_id
      WHERE s.sale_date >= ?
        AND s.sale_date < DATE_ADD(?, INTERVAL 1 DAY)
      ORDER BY s.sale_date, s.id`,
    [from, to],
  );
  const rows = [];
  const errors = [];
  const warnings = [];
  let roundingAdjusted = 0;
  const duplicateCounter = new Map();

  for (const sale of sales) {
    const mapping = POS_TICKET_TYPES[String(sale.ticket_type || '').trim()];
    if (!mapping) continue;
    const saleId = Number(sale.id);
    const pointOfSale = Number(sale.fiscal_point_of_sale);
    if (!pointOfSale) {
      errors.push({
        code: 'pos_point_of_sale_missing',
        saleId,
        message: `POS ${sale.pos_code || sale.pos_id}: falta configurar el punto de venta fiscal.`,
      });
      continue;
    }
    const ticketNumber = String(sale.ticket_number === undefined || sale.ticket_number === null
      ? ''
      : sale.ticket_number).trim();
    if (!ticketNumber || !/^\d+$/.test(ticketNumber)) {
      errors.push({
        code: 'invalid_pos_ticket_number',
        saleId,
        message: `POS ${sale.pos_code || sale.pos_id}: número de ticket inválido (${ticketNumber || 'vacío'}).`,
      });
      continue;
    }

    const storedName = String(sale.customer_name || '').trim();
    const normalizedName = normalizeTaxText(storedName);
    const isConsumerFinal = !storedName || normalizedName === 'CONSUMIDOR FINAL';
    const docNumber = onlyDigits(sale.customer_doc_number);
    const cuitDigits = docNumber || (isConsumerFinal ? '20111111112' : '');
    if (!cuitDigits) {
      errors.push({
        code: 'missing_pos_customer_doc',
        saleId,
        message: `POS ${sale.pos_code} ticket ${ticketNumber}: el cliente identificado no tiene CUIT/documento.`,
      });
      continue;
    }
    const vatSituation = String(sale.customer_vat_situation || '').trim().toUpperCase()
      || (isConsumerFinal ? 'CF' : '');
    if (!vatSituation) {
      warnings.push({
        code: 'missing_pos_customer_vat_situation',
        saleId,
        message: `POS ${sale.pos_code} ticket ${ticketNumber}: falta la situación IVA del cliente.`,
      });
    }

    const total = round2(Math.abs(toNumberSafe(sale.total)));
    const vat = round2(Math.abs(toNumberSafe(sale.tax_total)));
    const net = round2(total - vat);
    const storedNet = round2(toNumberSafe(sale.subtotal));
    const difference = round2(storedNet - net);
    if (Math.abs(difference) >= 0.005) {
      roundingAdjusted += 1;
      if (Math.abs(difference) > 0.05) {
        warnings.push({
          code: 'pos_amount_difference',
          saleId,
          message: `POS ${sale.pos_code} ticket ${ticketNumber}: el neto del ticket difiere del total oficial por $${difference.toFixed(2)}.`,
        });
      }
    }

    const dupKey = `${mapping.type}|${pointOfSale}|${ticketNumber}`;
    duplicateCounter.set(dupKey, (duplicateCounter.get(dupKey) || 0) + 1);

    rows.push({
      saleId,
      date: dateDMY(sale.sale_date),
      type: mapping.type,
      letter: mapping.letter,
      pv: pointOfSale,
      number: ticketNumber,
      concept: 2,
      partyName: isConsumerFinal ? 'CONSUMIDOR FINAL' : storedName,
      vatSituation,
      cuit: formatCuit(cuitDigits),
      net,
      vat,
      total,
      isCredit: mapping.credit,
      roundingAdjusted: Math.abs(difference) >= 0.005,
    });
  }

  for (const [key, count] of duplicateCounter.entries()) {
    if (count > 1) {
      const [type, pv, number] = key.split('|');
      warnings.push({
        code: 'duplicate_pos_ticket_number',
        message: `POS: ${count} tickets comparten tipo ${type}, punto de venta ${pv} y número ${number}.`,
      });
    }
  }
  if (roundingAdjusted > 0) {
    warnings.push({
      code: 'pos_rounding_adjustment',
      message: `${roundingAdjusted} tickets POS ajustaron el neto por centavos para que coincida con el total oficial.`,
    });
  }

  const sumCols = (list) => list.reduce((acc, row) => {
    const sign = row.isCredit ? -1 : 1;
    for (const key of ['net', 'vat', 'total']) {
      acc[key] = round2((acc[key] || 0) + row[key] * sign);
    }
    return acc;
  }, {});
  const groupKey = (row) => `${row.type}|${row.pv}`;
  const groups = new Map();
  for (const row of rows) {
    const key = groupKey(row);
    if (!groups.has(key)) groups.set(key, { type: row.type, pv: row.pv, rows: [] });
    groups.get(key).rows.push(row);
  }
  const preferred = [
    ['TCB', 4], ['TK', 5], ['TK', 4], ['TK', 8], ['TKA', 5], ['TKA', 4],
  ];
  const orderedKeys = [];
  for (const [type, pv] of preferred) {
    const key = `${type}|${pv}`;
    if (groups.has(key) && !orderedKeys.includes(key)) orderedKeys.push(key);
  }
  const extras = [...groups.keys()].filter((key) => !orderedKeys.includes(key)).sort();
  orderedKeys.push(...extras);
  const byGroup = orderedKeys.map((key) => {
    const group = groups.get(key);
    return {
      type: group.type,
      pv: group.pv,
      count: group.rows.length,
      ...sumCols(group.rows),
    };
  });
  const totals = {
    count: rows.length,
    ...sumCols(rows),
    byGroup,
    roundingAdjusted,
  };

  return {
    book: 'pos',
    period,
    from,
    to,
    title: 'Libro de Ventas POS',
    fileName: `Ventas Locales ${monthShortYear(period)}.xlsx`,
    rows,
    totals,
    errors,
    warnings,
  };
}

function withholdingGroupInfo(row) {
  const taxType = String(row.tax_type || 'none').toLowerCase();
  const jurisdictionCode = String(row.jurisdiction_code || '').trim();
  const pct = Number(row.percentage) > 0
    ? Number(row.percentage)
    : (Number(row.levy_default_percentage) > 0 ? Number(row.levy_default_percentage) : 0);
  if (taxType === 'income') {
    return {
      key: 'income',
      order: 1,
      label: 'Retención Impuesto a las Ganancias',
    };
  }
  if (taxType === 'iibb') {
    const pctText = formatPercentLabel(pct);
    if (jurisdictionCode === '902') {
      return {
        key: 'iibb-902',
        order: 2,
        label: `Ret. IIBB Buenos Aires${pctText ? ` ${pctText}` : ''}`,
      };
    }
    if (jurisdictionCode === '901') {
      return {
        key: 'iibb-901',
        order: 3,
        label: `Ret. IIBB Capital Federal${pctText ? ` ${pctText}` : ''}`,
      };
    }
    return {
      key: `iibb-${jurisdictionCode || 'other'}`,
      order: 4,
      label: `Ret. IIBB ${row.jurisdiction_name || jurisdictionCode || 'sin jurisdicción'}${pctText ? ` ${pctText}` : ''}`,
    };
  }
  if (taxType === 'vat') {
    return { key: 'vat', order: 5, label: 'Retención IVA' };
  }
  if (taxType === 'municipal') {
    return { key: 'municipal', order: 6, label: row.levy_name || 'Retención Municipal' };
  }
  if (taxType === 'social_security') {
    return { key: 'social_security', order: 7, label: row.levy_name || 'Retención Seguridad Social' };
  }
  if (taxType === 'other') {
    return { key: 'other', order: 8, label: row.levy_name || 'Otras retenciones' };
  }
  return { key: 'none', order: 99, label: 'Retención sin clasificar' };
}

async function buildWithholdingsBook(rawPeriod) {
  const { period, from, to } = parsePeriod(rawPeriod);
  const adjustments = await query(
    `SELECT pa.id, pa.payment_id, pa.amount, pa.percentage, pa.reference AS adjustment_reference,
            pa.withholding_date, pa.certificate_number, pa.notes,
            pa.tax_type, pa.jurisdiction_id, pa.tax_levy_id,
            p.payment_no, p.payment_date, p.reference AS payment_reference,
            p.withholding_total,
            c.company_name AS agent_name, c.tax_id AS agent_tax_id,
            j.code AS jurisdiction_code, j.name AS jurisdiction_name,
            tl.code AS levy_code, tl.name AS levy_name,
            tl.default_percentage AS levy_default_percentage
       FROM payment_adjustments pa
       JOIN payments p ON p.id = pa.payment_id
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN tax_jurisdictions j ON j.id = pa.jurisdiction_id
       LEFT JOIN tax_levies tl ON tl.id = pa.tax_levy_id
      WHERE pa.kind = 'withholding'
        AND p.direction = 'customer'
        AND COALESCE(pa.withholding_date, p.payment_date) BETWEEN ? AND ?
      ORDER BY COALESCE(pa.withholding_date, p.payment_date), p.id, pa.sort_order, pa.id`,
    [from, to],
  );

  const rows = [];
  const errors = [];
  const warnings = [];
  const paymentSums = new Map();

  for (const adjustment of adjustments) {
    const id = Number(adjustment.id);
    const effectiveDate = adjustment.withholding_date || adjustment.payment_date;
    const amount = round2(toNumberSafe(adjustment.amount));
    if (Math.abs(amount) < 0.005) continue;
    const paymentKey = Number(adjustment.payment_id);
    paymentSums.set(paymentKey, round2((paymentSums.get(paymentKey) || 0) + amount));

    const op = String(adjustment.payment_reference || '').trim();
    if (!op) {
      errors.push({
        code: 'withholding_payment_reference_missing',
        adjustmentId: id,
        message: `Pago ${adjustment.payment_no || paymentKey}: falta el número de orden de pago (Nro OP).`,
      });
    }
    const agentCuit = onlyDigits(adjustment.agent_tax_id);
    if (!agentCuit) {
      errors.push({
        code: 'withholding_agent_cuit_missing',
        adjustmentId: id,
        message: `Pago ${adjustment.payment_no || paymentKey}: el agente no tiene CUIT.`,
      });
    }
    const taxType = String(adjustment.tax_type || 'none').toLowerCase();
    if (!taxType || taxType === 'none') {
      errors.push({
        code: 'withholding_unclassified',
        adjustmentId: id,
        message: `Pago ${adjustment.payment_no || paymentKey}: retención sin clasificar.`,
      });
    }
    if (taxType === 'iibb' && !adjustment.jurisdiction_code) {
      errors.push({
        code: 'withholding_jurisdiction_missing',
        adjustmentId: id,
        message: `Pago ${adjustment.payment_no || paymentKey}: retención IIBB sin jurisdicción.`,
      });
    }
    const certificate = String(adjustment.certificate_number || '').trim();
    if (!certificate) {
      errors.push({
        code: 'withholding_certificate_missing',
        adjustmentId: id,
        message: `Pago ${adjustment.payment_no || paymentKey}: retención sin número de certificado.`,
      });
    }
    const group = withholdingGroupInfo(adjustment);
    rows.push({
      adjustmentId: id,
      paymentId: paymentKey,
      paymentNo: adjustment.payment_no || '',
      date: dateDMY(effectiveDate),
      op,
      cuit: formatCuit(agentCuit || adjustment.agent_tax_id),
      agent: adjustment.agent_name || '',
      retentionType: group.label,
      certificate,
      amount,
      groupKey: group.key,
      groupOrder: group.order,
      groupLabel: group.label,
    });
  }

  const adjustmentsByPayment = new Map();
  for (const adjustment of adjustments) {
    const key = Number(adjustment.payment_id);
    if (!adjustmentsByPayment.has(key)) adjustmentsByPayment.set(key, adjustment);
  }
  for (const [paymentId, adjustment] of adjustmentsByPayment.entries()) {
    const expected = round2(toNumberSafe(adjustment.withholding_total));
    const sum = round2(paymentSums.get(paymentId) || 0);
    if (Math.abs(expected - sum) > 0.01) {
      warnings.push({
        code: 'payment_withholding_total_mismatch',
        paymentId,
        message: `Pago ${adjustment.payment_no}: el total de retenciones del pago (${expected.toFixed(2)}) difiere del detalle (${sum.toFixed(2)}).`,
      });
    }
  }

  const groupsMap = new Map();
  for (const row of rows) {
    if (!groupsMap.has(row.groupKey)) {
      groupsMap.set(row.groupKey, {
        key: row.groupKey,
        order: row.groupOrder,
        label: row.groupLabel,
        rows: [],
        total: 0,
      });
    }
    const group = groupsMap.get(row.groupKey);
    group.rows.push(row);
    group.total = round2(group.total + row.amount);
  }
  const groups = [...groupsMap.values()].sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    return a.label.localeCompare(b.label);
  });
  const total = round2(rows.reduce((sum, row) => sum + row.amount, 0));

  return {
    book: 'withholdings',
    period,
    from,
    to,
    title: 'Libro de Retenciones',
    fileName: `Retenciones Working ${monthName(period)} ${period.slice(0, 4)}.xlsx`,
    rows,
    groups,
    totals: {
      count: rows.length,
      total,
      byGroup: groups.map((group) => ({
        key: group.key,
        label: group.label,
        count: group.rows.length,
        total: group.total,
      })),
    },
    errors,
    warnings,
  };
}

const BUILDERS = {
  purchases: buildPurchaseBook,
  sales: buildSalesBook,
  pos: buildPosSalesBook,
  withholdings: buildWithholdingsBook,
};

async function buildTaxBook(bookType, period) {
  const builder = BUILDERS[bookType];
  if (!builder) throw new Error(`Unknown tax book: ${bookType}`);
  return builder(period);
}

async function buildAllTaxBooks(period) {
  const results = await Promise.all(BOOK_TYPES.map((type) => buildBookSafe(type, period)));
  return Object.fromEntries(results.map((result) => [result.book, result]));
}

async function buildBookSafe(bookType, period) {
  try {
    return await buildTaxBook(bookType, period);
  } catch (error) {
    const parsed = parsePeriod(period);
    return {
      book: bookType,
      period: parsed.period,
      from: parsed.from,
      to: parsed.to,
      title: bookType,
      fileName: '',
      rows: [],
      totals: { count: 0 },
      errors: [{ code: 'book_build_error', message: error.message }],
      warnings: [],
    };
  }
}

module.exports = {
  BOOK_TYPES,
  PURCHASE_TYPE_ORDER,
  SALES_TYPE_ORDER,
  parsePeriod,
  monthName,
  monthShortYear,
  buildPurchaseBook,
  buildSalesBook,
  buildPosSalesBook,
  buildWithholdingsBook,
  buildTaxBook,
  buildAllTaxBooks,
};
