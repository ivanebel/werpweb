'use strict';

const ExcelJS = require('exceljs');

const CURRENCY_FORMAT = '#,##0.00';
const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7E6E6' } };
const TOTAL_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };

function makeWorkbook() {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'WerpWeb ERP';
  workbook.created = new Date();
  return workbook;
}

function styleHeader(ws, columnCount) {
  const header = ws.getRow(1);
  header.font = { bold: true };
  header.fill = HEADER_FILL;
  header.alignment = { vertical: 'middle', horizontal: 'center' };
  header.height = 22;
  for (let c = 1; c <= columnCount; c += 1) {
    const cell = header.getCell(c);
    cell.border = { bottom: { style: 'thin', color: { argb: 'FF9E9E9E' } } };
  }
  ws.views = [{ state: 'frozen', ySplit: 1 }];
}

function styleTotalRow(ws, rowNumber, columnCount) {
  const row = ws.getRow(rowNumber);
  row.font = { bold: true };
  row.fill = TOTAL_FILL;
  for (let c = 1; c <= columnCount; c += 1) {
    row.getCell(c).border = { top: { style: 'thin', color: { argb: 'FF9E9E9E' } } };
  }
}

function setColumnWidths(ws, widths) {
  widths.forEach((width, index) => {
    ws.getColumn(index + 1).width = width;
  });
}

function numericIfDigits(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (raw && /^\d+$/.test(raw) && raw.length <= 15) return Number(raw);
  return raw;
}

function writeFormula(ws, row, column, formula, result) {
  const cell = ws.getCell(row, column);
  cell.value = { formula, result: Number(result) || 0 };
  cell.numFmt = CURRENCY_FORMAT;
  return cell;
}

function buildPurchasesWorkbook(book) {
  const wb = makeWorkbook();
  const ws = wb.addWorksheet('Sheet1');
  const headers = [
    'Fecha', 'Tipo Comp.', 'Letra', 'Punto Venta', 'Numero', 'Concepto', 'Razon Social',
    'Sit. IVA', 'CUIT', 'Moneda', 'Valor Moneda', 'Neto Grav. IVA 0%', 'Neto Grav. IVA 10,5%',
    'Monto IVA 10,5%', 'Neto Grav. IVA 21%', 'Monto IVA 21%', 'Neto Grav. IVA 27%',
    'Monto IVA 27%', 'Monto Total Neto', 'Monto Total IVA', 'Monto Exento', 'Monto IB 901',
    'Monto IB 902', 'Monto IB 908', 'Monto Perc. IVA', 'Monto Total Percepciones', 'Monto Total',
    'Control', 'Ctrl Perc', 'Observaciones',
  ];
  ws.addRow(headers);
  styleHeader(ws, headers.length);

  book.rows.forEach((row, index) => {
    const r = index + 2;
    const values = [
      row.date,
      row.type,
      row.letter,
      row.pv,
      row.number,
      row.concept,
      row.partyName,
      row.vatSituation,
      numericIfDigits(row.cuit),
      row.currency,
      row.exchangeRate,
      row.net0,
      row.net105,
      row.vat105,
      row.net21,
      row.vat21,
      row.net27,
      row.vat27,
      row.totalNet,
      row.totalVat,
      row.exempt,
      row.ib901,
      row.ib902,
      row.ib908,
      row.percIva,
      row.totalPerc,
      row.total,
      null,
      null,
      row.notes || '',
    ];
    ws.addRow(values);
    for (const col of [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27]) {
      ws.getCell(r, col).numFmt = CURRENCY_FORMAT;
    }
    ws.getCell(r, 11).numFmt = '#,##0.000000';
    writeFormula(ws, r, 28, `AA${r}-Z${r}-T${r}-S${r}-U${r}`, row.controlTotal);
    writeFormula(ws, r, 29, `Z${r}-Y${r}-X${r}-W${r}-V${r}`, row.controlPerc);
  });

  const lastDataRow = Math.max(1, book.rows.length + 1);
  const headerRow = lastDataRow + 4;
  const totalHeaders = {
    18: 'TOTALES',
    19: 'Monto Total Neto',
    20: 'Monto Total IVA',
    21: 'Monto Exento',
    22: 'Monto IB 901',
    23: 'Monto IB 902',
    24: 'Monto IB 908',
    25: 'Monto Perc. IVA',
    26: 'Monto Total Percepciones',
    27: 'Monto Total',
  };
  for (const [col, label] of Object.entries(totalHeaders)) {
    ws.getCell(headerRow, Number(col)).value = label;
    ws.getCell(headerRow, Number(col)).font = { bold: true };
  }

  const typeOrder = ['FC', 'ND', 'TK', 'NC'];
  const byType = new Map((book.totals.byType || []).map((group) => [group.type, group]));
  const totalRow = headerRow + typeOrder.length + 1;
  const firstTypeRow = headerRow + 1;
  const lastTypeRow = headerRow + typeOrder.length;
  const colKeys = {
    19: 'totalNet', 20: 'totalVat', 21: 'exempt', 22: 'ib901', 23: 'ib902',
    24: 'ib908', 25: 'percIva', 26: 'totalPerc', 27: 'total',
  };
  typeOrder.forEach((type, index) => {
    const r = firstTypeRow + index;
    ws.getCell(r, 18).value = type;
    const group = byType.get(type) || {};
    const multiplier = type === 'NC' ? ' * -1' : ' * 1';
    for (const [colStr, key] of Object.entries(colKeys)) {
      const col = Number(colStr);
      const letter = ws.getColumn(col).letter;
      writeFormula(
        ws,
        r,
        col,
        `SUMIF($B$2:$B$${lastDataRow},"${type}",${letter}$2:${letter}$${lastDataRow})${multiplier}`,
        group[key] || 0,
      );
    }
  });
  ws.getCell(totalRow, 18).value = 'Total';
  for (const [colStr, key] of Object.entries(colKeys)) {
    const col = Number(colStr);
    const letter = ws.getColumn(col).letter;
    writeFormula(
      ws,
      totalRow,
      col,
      `SUM(${letter}${firstTypeRow}:${letter}${lastTypeRow})`,
      book.totals[key] || 0,
    );
  }
  styleTotalRow(ws, totalRow, 30);
  setColumnWidths(ws, [
    11, 10, 7, 11, 11, 10, 42, 9, 14, 9, 11, 14, 14, 13, 15, 14, 14, 14, 15, 15, 13,
    12, 12, 12, 12, 14, 15, 11, 12, 55,
  ]);
  ws.autoFilter = { from: 'A1', to: `AD${lastDataRow}` };
  return wb;
}

function buildSalesWorkbook(book) {
  const wb = makeWorkbook();
  const ws = wb.addWorksheet('Sheet2');
  const headers = [
    'Fecha', 'Tipo', 'Letra', 'PV', 'Numero', 'Concepto', 'CUIT', 'RazonSocial',
    'Sit. IVA', 'Neto', 'IVA', 'Total',
  ];
  ws.addRow(headers);
  styleHeader(ws, headers.length);
  book.rows.forEach((row, index) => {
    const r = index + 2;
    ws.addRow([
      row.date,
      row.type,
      row.letter,
      row.pv,
      row.number,
      row.concept,
      numericIfDigits(row.cuit),
      row.partyName,
      row.vatSituation,
      row.net,
      row.vat,
      row.total,
    ]);
    for (const col of [10, 11, 12]) ws.getCell(r, col).numFmt = CURRENCY_FORMAT;
  });
  const lastDataRow = Math.max(1, book.rows.length + 1);
  let currentRow = lastDataRow + 2;
  const firstTypeRow = currentRow;
  const types = book.totals.byType || [];
  types.forEach((group) => {
    const r = currentRow;
    ws.getCell(r, 9).value = group.type;
    ws.getCell(r, 9).font = { bold: true };
    const isCredit = group.type === 'NCE' || group.type === 'NC' || group.type === 'TCB';
    const multiplier = isCredit ? ' * -1' : ' * 1';
    writeFormula(
      ws,
      r,
      10,
      `SUMIF($B$2:$B$${lastDataRow},"${group.type}",J$2:J$${lastDataRow})${multiplier}`,
      group.net || 0,
    );
    writeFormula(
      ws,
      r,
      11,
      `SUMIF($B$2:$B$${lastDataRow},"${group.type}",K$2:K$${lastDataRow})${multiplier}`,
      group.vat || 0,
    );
    writeFormula(
      ws,
      r,
      12,
      `SUMIF($B$2:$B$${lastDataRow},"${group.type}",L$2:L$${lastDataRow})${multiplier}`,
      group.total || 0,
    );
    currentRow += 1;
  });
  const lastTypeRow = Math.max(firstTypeRow, currentRow - 1);
  const totalRow = currentRow;
  ws.getCell(totalRow, 9).value = 'Total';
  if (types.length) {
    writeFormula(ws, totalRow, 10, `SUM(J${firstTypeRow}:J${lastTypeRow})`, book.totals.net || 0);
    writeFormula(ws, totalRow, 11, `SUM(K${firstTypeRow}:K${lastTypeRow})`, book.totals.vat || 0);
    writeFormula(ws, totalRow, 12, `SUM(L${firstTypeRow}:L${lastTypeRow})`, book.totals.total || 0);
  } else {
    ws.getCell(totalRow, 10).value = 0;
    ws.getCell(totalRow, 11).value = 0;
    ws.getCell(totalRow, 12).value = 0;
  }
  styleTotalRow(ws, totalRow, 12);
  setColumnWidths(ws, [11, 9, 7, 7, 10, 9, 15, 44, 9, 16, 15, 16]);
  ws.autoFilter = { from: 'A1', to: `L${lastDataRow}` };
  return wb;
}

function buildPosWorkbook(book) {
  const wb = makeWorkbook();
  const ws = wb.addWorksheet('Hoja1');
  const headers = [
    'Fecha', 'TipoComprobante', 'Letra', 'PuntoVenta', 'Numero', 'Concepto',
    'RazonSocial', 'SituacionIVA', 'CUIT', 'Neto', 'IVA', 'Total', 'Control',
  ];
  ws.addRow(headers);
  styleHeader(ws, headers.length);
  book.rows.forEach((row, index) => {
    const r = index + 2;
    ws.addRow([
      row.date,
      row.type,
      row.letter,
      row.pv,
      numericIfDigits(row.number),
      row.concept,
      row.partyName,
      row.vatSituation,
      row.cuit,
      row.net,
      row.vat,
      row.total,
      null,
    ]);
    for (const col of [10, 11, 12]) ws.getCell(r, col).numFmt = CURRENCY_FORMAT;
    writeFormula(ws, r, 13, `L${r}-J${r}-K${r}`, 0);
  });
  const lastDataRow = Math.max(1, book.rows.length + 1);
  const summaryStart = lastDataRow + 2;
  const groups = book.totals.byGroup || [];
  groups.forEach((group, index) => {
    const r = summaryStart + index;
    ws.getCell(r, 8).value = group.type;
    ws.getCell(r, 9).value = group.pv;
    const isCredit = String(group.type || '').startsWith('TC') || group.type === 'NC';
    const multiplier = isCredit ? ' * -1' : ' * 1';
    const criteria = `$D$2:$D$${lastDataRow},"${group.pv}",$B$2:$B$${lastDataRow},"=${group.type}"`;
    writeFormula(
      ws,
      r,
      10,
      `SUMIFS(J$2:J$${lastDataRow},${criteria})${multiplier}`,
      group.net || 0,
    );
    writeFormula(
      ws,
      r,
      11,
      `SUMIFS(K$2:K$${lastDataRow},${criteria})${multiplier}`,
      group.vat || 0,
    );
    writeFormula(
      ws,
      r,
      12,
      `SUMIFS(L$2:L$${lastDataRow},${criteria})${multiplier}`,
      group.total || 0,
    );
  });
  const totalRow = summaryStart + groups.length;
  ws.getCell(totalRow, 8).value = 'Total';
  if (groups.length) {
    const lastGroupRow = summaryStart + groups.length - 1;
    writeFormula(ws, totalRow, 10, `SUM(J${summaryStart}:J${lastGroupRow})`, book.totals.net || 0);
    writeFormula(ws, totalRow, 11, `SUM(K${summaryStart}:K${lastGroupRow})`, book.totals.vat || 0);
    writeFormula(ws, totalRow, 12, `SUM(L${summaryStart}:L${lastGroupRow})`, book.totals.total || 0);
  } else {
    ws.getCell(totalRow, 10).value = 0;
    ws.getCell(totalRow, 11).value = 0;
    ws.getCell(totalRow, 12).value = 0;
  }
  styleTotalRow(ws, totalRow, 13);
  setColumnWidths(ws, [11, 17, 6, 11, 12, 9, 30, 12, 15, 14, 13, 14, 8]);
  ws.autoFilter = { from: 'A1', to: `M${lastDataRow}` };
  return wb;
}

function buildWithholdingsWorkbook(book) {
  const wb = makeWorkbook();
  const ws = wb.addWorksheet('Hoja1');
  const headers = [
    'Nro OP', 'CUIT', 'Agente', 'Tipo Retencion', 'Nro Certificado', 'Fecha', 'Monto',
  ];
  ws.addRow(headers);
  styleHeader(ws, headers.length);
  let currentRow = 2;
  for (const group of book.groups || []) {
    const groupStart = currentRow;
    for (const row of group.rows) {
      ws.getCell(currentRow, 1).value = row.op;
      ws.getCell(currentRow, 2).value = row.cuit;
      ws.getCell(currentRow, 3).value = row.agent;
      ws.getCell(currentRow, 4).value = row.retentionType;
      ws.getCell(currentRow, 5).value = row.certificate;
      ws.getCell(currentRow, 6).value = row.date;
      ws.getCell(currentRow, 7).value = row.amount;
      ws.getCell(currentRow, 7).numFmt = CURRENCY_FORMAT;
      currentRow += 1;
    }
    const groupEnd = currentRow - 1;
    ws.getCell(currentRow, 6).value = 'Total';
    ws.getCell(currentRow, 6).font = { bold: true };
    writeFormula(
      ws,
      currentRow,
      7,
      `SUM(G${groupStart}:G${groupEnd})`,
      group.total || 0,
    );
    styleTotalRow(ws, currentRow, 7);
    currentRow += 2;
  }
  setColumnWidths(ws, [14, 17, 28, 40, 16, 12, 16]);
  if (book.rows.length) {
    ws.autoFilter = { from: 'A1', to: `G${book.rows.length + 1}` };
  }
  return wb;
}

async function renderTaxBookExcel(book) {
  let workbook;
  if (book.book === 'purchases') workbook = buildPurchasesWorkbook(book);
  else if (book.book === 'sales') workbook = buildSalesWorkbook(book);
  else if (book.book === 'pos') workbook = buildPosWorkbook(book);
  else if (book.book === 'withholdings') workbook = buildWithholdingsWorkbook(book);
  else throw new Error(`Unknown tax book: ${book.book}`);
  const buffer = await workbook.xlsx.writeBuffer();
  return { buffer: Buffer.from(buffer), fileName: book.fileName || `${book.book}-${book.period}.xlsx` };
}

module.exports = {
  renderTaxBookExcel,
};
