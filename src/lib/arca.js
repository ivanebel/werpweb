'use strict';

const fs = require('node:fs');
const https = require('node:https');
const crypto = require('node:crypto');
const forge = require('node-forge');
const { XMLParser } = require('fast-xml-parser');
const { getSettings } = require('./settings');
const { getPool, query, one, withTransaction } = require('../db');

const ENDPOINTS = {
  homologation: {
    wsaa: 'https://wsaahomo.afip.gov.ar/ws/services/LoginCms',
    wsfe: 'https://wswhomo.afip.gov.ar/wsfev1/service.asmx',
  },
  production: {
    wsaa: 'https://wsaa.afip.gov.ar/ws/services/LoginCms',
    wsfe: 'https://servicios1.afip.gov.ar/wsfev1/service.asmx',
  },
};

const SUPPORTED_CAE_TYPES = new Set([1, 6, 11]);
const ARCA_NS = 'http://ar.gov.afip.dif.FEV1/';
const WSAA_NS = 'http://wsaa.view.sua.dvadac.desein.afip.gov';
const TOKEN_MARGIN_MS = 5 * 60 * 1000;
const xmlParser = new XMLParser({
  removeNSPrefix: true,
  parseTagValue: false,
  processEntities: true,
  ignoreAttributes: true,
});

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const digits = (value) => String(value || '').replace(/\D/g, '');

function parseBool(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value || '').toLowerCase());
}

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeXml(value) {
  return String(value || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseXml(text) {
  return xmlParser.parse(String(text || ''));
}

function findKey(node, key) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findKey(item, key);
      if (found !== null && found !== undefined) return found;
    }
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(node, key)) return node[key];
  for (const value of Object.values(node)) {
    const found = findKey(value, key);
    if (found !== null && found !== undefined) return found;
  }
  return null;
}

function asArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function dateOnly(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

function compactDate(value) {
  const date = dateOnly(value);
  return date ? date.replace(/-/g, '') : '';
}

function caeExpiryDate(value) {
  const raw = String(value || '').replace(/\D/g, '');
  return /^\d{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}` : null;
}

function argentinaNow(offsetMinutes) {
  const date = new Date(Date.now() + offsetMinutes * 60000);
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}:${values.second}`;
}

function certificateCuit(certificate) {
  const attributes = Array.isArray(certificate?.subject?.attributes) ? certificate.subject.attributes : [];
  const serial = attributes.find((attribute) => attribute.shortName === 'serialNumber' || attribute.name === 'serialNumber');
  const fromSerial = serial && String(serial.value || '').match(/CUIT\s*(\d{11})/i);
  if (fromSerial) return fromSerial[1];
  const subject = String(certificate?.subject || '');
  const match = subject.match(/CUIT\s*(\d{11})/i);
  return match ? match[1] : null;
}

function arcaConfig(settings, { requireEnabled = true } = {}) {
  const environment = String(settings.arca_environment || 'homologation') === 'production'
    ? 'production'
    : 'homologation';
  const config = {
    enabled: parseBool(settings.arca_enabled),
    environment,
    endpoints: ENDPOINTS[environment],
    cuit: digits(settings.arca_cuit || settings.company_tax_id),
    pointOfSale: Number.parseInt(settings.arca_point_of_sale, 10) || null,
    certPath: String(
      environment === 'production' ? settings.arca_production_cert_path : settings.arca_homologation_cert_path,
    ).trim(),
    keyPath: String(
      environment === 'production' ? settings.arca_production_key_path : settings.arca_homologation_key_path,
    ).trim(),
    currency: String(settings.arca_currency || 'PES').toUpperCase(),
    exchangeRate: Number(settings.arca_exchange_rate || 1) || 1,
  };
  config.certificate = loadCredentialFiles(config);
  config.certificateCuit = certificateCuit(config.certificate.certificate);
  if (requireEnabled) {
    assertConfig(config);
  }
  return config;
}

function loadCredentialFiles(config) {
  if (!config.certPath) throw new Error('ARCA certificate path is not configured.');
  if (!config.keyPath) throw new Error('ARCA private key path is not configured.');
  if (!fs.existsSync(config.certPath)) throw new Error(`ARCA certificate file not found: ${config.certPath}`);
  if (!fs.existsSync(config.keyPath)) throw new Error(`ARCA private key file not found: ${config.keyPath}`);
  const certPem = fs.readFileSync(config.certPath, 'utf8');
  const keyPem = fs.readFileSync(config.keyPath, 'utf8');
  const certificate = forge.pki.certificateFromPem(certPem);
  const privateKey = forge.pki.privateKeyFromPem(keyPem);
  const certPublic = forge.pki.publicKeyToPem(certificate.publicKey).replace(/\s+/g, '');
  const keyPublic = forge.pki.publicKeyToPem(forge.pki.rsa.setPublicKey(privateKey.n, privateKey.e)).replace(/\s+/g, '');
  if (certPublic !== keyPublic) throw new Error('The ARCA certificate and private key do not match.');
  return {
    certPem,
    keyPem,
    certificate,
    privateKey,
    fingerprint: crypto.createHash('sha256').update(certPem).digest('hex'),
  };
}

function assertConfig(config) {
  if (!config.enabled) throw new Error('ARCA electronic invoicing is disabled in Company settings.');
  if (!config.cuit) throw new Error('ARCA CUIT is not configured.');
  if (!config.pointOfSale || config.pointOfSale < 1) throw new Error('ARCA point of sale is not configured.');
  if (config.certificateCuit && config.certificateCuit !== config.cuit) {
    throw new Error(
      `The ARCA certificate belongs to CUIT ${config.certificateCuit}, but the configured ARCA CUIT is ${config.cuit}.`,
    );
  }
}

async function fetchXml(url, body, soapAction = '') {
  const target = new URL(url);
  const payload = Buffer.from(body, 'utf8');
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        protocol: 'https:',
        hostname: target.hostname,
        port: target.port || 443,
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        // AFIP's WSFE servers still use a 1024-bit DH key, which modern OpenSSL
        // rejects at the default security level. Lowering it is required here.
        ciphers: 'DEFAULT:@SECLEVEL=1',
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          SOAPAction: soapAction,
          'Content-Length': payload.length,
        },
        timeout: 30000,
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { text += chunk; });
        response.on('end', () => {
          const status = response.statusCode || 0;
          const parsed = safeParse(text);
          if (status < 200 || status >= 300) {
            const fault = findKey(parsed, 'faultstring') || findKey(parsed, 'Fault');
            const faultCode = findKey(parsed, 'faultcode');
            const error = new Error(fault || `ARCA responded with HTTP ${status}.`);
            if (faultCode) error.code = String(faultCode).replace(/^ns\d+:/, '');
            reject(error);
            return;
          }
          resolve({ text, parsed });
        });
      },
    );
    request.on('timeout', () => request.destroy(new Error('The ARCA request timed out.')));
    request.on('error', (error) => reject(error));
    request.end(payload);
  });
}

function safeParse(text) {
  try {
    return parseXml(text);
  } catch {
    return {};
  }
}

function createLoginTicket(service = 'wsfe') {
  return `<?xml version="1.0" encoding="UTF-8"?>
<loginTicketRequest version="1.0">
  <header>
    <uniqueId>${crypto.randomInt(1, 2000000000)}</uniqueId>
    <generationTime>${argentinaNow(-5)}</generationTime>
    <expirationTime>${argentinaNow(10)}</expirationTime>
  </header>
  <service>${xmlEscape(service)}</service>
</loginTicketRequest>`;
}

function signLoginTicket(config, tra) {
  const signed = forge.pkcs7.createSignedData();
  signed.content = forge.util.createBuffer(tra, 'utf8');
  signed.addCertificate(config.certificate.certificate);
  signed.addSigner({
    key: config.certificate.privateKey,
    certificate: config.certificate.certificate,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: new Date() },
    ],
  });
  signed.sign({ detached: false });
  return forge.util.encode64(forge.asn1.toDer(signed.toAsn1()).getBytes());
}

async function loginToWsaa(config, service = 'wsfe') {
  const cms = signLoginTicket(config, createLoginTicket(service));
  const envelope = `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:wsaa="${WSAA_NS}"><soapenv:Header/><soapenv:Body><wsaa:loginCms><wsaa:in0>${xmlEscape(cms)}</wsaa:in0></wsaa:loginCms></soapenv:Body></soapenv:Envelope>`;
  let text = '';
  try {
    ({ text } = await fetchXml(config.endpoints.wsaa, envelope));
  } catch (error) {
    if (
      /alreadyAuthenticated/i.test(error.code || '')
      || /ya posee un TA v[aá]lido/i.test(error.message || '')
    ) {
      throw new Error(
        'ARCA still has a valid access ticket for this certificate. It reuses the stored ticket automatically; if none is stored, wait until the previous ticket expires (up to 12 hours).',
      );
    }
    throw error;
  }
  const match = text.match(/<loginCmsReturn[^>]*>([\s\S]*?)<\/loginCmsReturn>/);
  if (!match) {
    const parsed = safeParse(text);
    const fault = findKey(parsed, 'faultstring');
    throw new Error(fault || 'ARCA WSAA did not return a login ticket.');
  }
  const parsed = parseXml(decodeXml(match[1]));
  const ticket = findKey(parsed, 'loginTicketResponse');
  const credentials = findKey(ticket || parsed, 'credentials');
  const expiryRaw = findKey(ticket || parsed, 'expirationTime');
  if (!credentials || !credentials.token || !credentials.sign) {
    throw new Error('ARCA WSAA returned an invalid login ticket.');
  }
  const expiresAt = expiryRaw ? new Date(expiryRaw) : new Date(Date.now() + 11 * 60 * 60 * 1000);
  return {
    token: String(credentials.token),
    sign: String(credentials.sign),
    expiresAt: Number.isNaN(expiresAt.getTime()) ? new Date(Date.now() + 11 * 60 * 60 * 1000) : expiresAt,
  };
}

async function getToken(settings, { refresh = false, service = 'wsfe' } = {}) {
  const config = arcaConfig(settings, { requireEnabled: false });
  if (!config.certPath || !config.keyPath) assertConfig(config);
  const db = getPool();
  if (!refresh) {
    const [rows] = await db.query(
      'SELECT * FROM arca_tokens WHERE environment = ? AND service = ? LIMIT 1',
      [config.environment, service],
    );
    const row = rows[0];
    if (
      row
      && row.cuit === config.cuit
      && row.certificate_fingerprint === config.certificate.fingerprint
    ) {
      const expires = new Date(`${String(row.expires_at).replace(' ', 'T')}Z`);
      if (expires.getTime() - TOKEN_MARGIN_MS > Date.now()) {
        return { token: row.token, sign: row.sign, expiresAt: expires };
      }
    }
  }

  const ticket = await loginToWsaa(config, service);
  const expiresAt = ticket.expiresAt.toISOString().slice(0, 19).replace('T', ' ');
  await db.query(
    `INSERT INTO arca_tokens
       (environment, service, cuit, certificate_fingerprint, token, sign, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       cuit = VALUES(cuit),
       certificate_fingerprint = VALUES(certificate_fingerprint),
       token = VALUES(token),
       sign = VALUES(sign),
       expires_at = VALUES(expires_at)`,
    [config.environment, service, config.cuit, config.certificate.fingerprint, ticket.token, ticket.sign, expiresAt],
  );
  return ticket;
}

function authXml(config, token) {
  return `<ar:Auth><ar:Token>${xmlEscape(token.token)}</ar:Token><ar:Sign>${xmlEscape(token.sign)}</ar:Sign><ar:Cuit>${xmlEscape(config.cuit)}</ar:Cuit></ar:Auth>`;
}

async function wsfeCall(config, token, method, innerXml = '') {
  const envelope = `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ar="${ARCA_NS}"><soapenv:Header/><soapenv:Body><ar:${method}>${authXml(config, token)}${innerXml}</ar:${method}></soapenv:Body></soapenv:Envelope>`;
  const { text, parsed } = await fetchXml(config.endpoints.wsfe, envelope, `${ARCA_NS}${method}`);
  const fault = findKey(parsed, 'faultstring');
  if (fault) throw new Error(fault);
  return { text, parsed };
}

function responseErrors(node) {
  const errors = findKey(node, 'Errors');
  return asArray(findKey(errors, 'Err')).map((error) => `${error.Code || ''}: ${error.Msg || ''}`.trim());
}

function responseObservations(node) {
  const observations = findKey(node, 'Observaciones');
  return asArray(findKey(observations, 'Obs')).map((obs) => `${obs.Code || ''}: ${obs.Msg || ''}`.trim());
}

async function getLastAuthorized(config, token, cbteType) {
  const { parsed } = await wsfeCall(
    config,
    token,
    'FECompUltimoAutorizado',
    `<ar:PtoVta>${config.pointOfSale}</ar:PtoVta><ar:CbteTipo>${cbteType}</ar:CbteTipo>`,
  );
  const result = findKey(parsed, 'FECompUltimoAutorizadoResult') || {};
  const errors = responseErrors(result);
  if (errors.length) throw new Error(errors.join(' '));
  return Number(result.CbteNro || 0);
}

async function getSalesPoints(config, token) {
  const { parsed } = await wsfeCall(config, token, 'FEParamGetPtosVenta');
  const result = findKey(parsed, 'FEParamGetPtosVentaResult') || {};
  const errors = responseErrors(result);
  if (errors.length) throw new Error(errors.join(' '));
  return asArray(findKey(findKey(result, 'ResultGet'), 'PtoVenta')).map((point) => ({
    number: Number(point.Nro),
    type: point.EmisionTipo || '',
    blocked: point.Bloqueado || '',
  }));
}

async function wsfeDummy(config) {
  const envelope = `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ar="${ARCA_NS}"><soapenv:Header/><soapenv:Body><ar:FEDummy/></soapenv:Body></soapenv:Envelope>`;
  const { parsed } = await fetchXml(config.endpoints.wsfe, envelope, `${ARCA_NS}FEDummy`);
  const fault = findKey(parsed, 'faultstring');
  if (fault) throw new Error(fault);
  return findKey(parsed, 'FEDummyResult') || {};
}

function vatIdForRate(rate) {
  const value = Number(rate);
  if (Math.abs(value - 21) < 0.005) return 5;
  if (Math.abs(value - 10.5) < 0.005) return 4;
  if (Math.abs(value - 27) < 0.005) return 6;
  if (Math.abs(value - 0) < 0.005) return 3;
  throw new Error(`VAT rate ${value}% is not supported by ARCA WSFE.`);
}

function customerDocument(customer) {
  const taxId = digits(customer.tax_id);
  if (taxId.length === 11) return { type: 80, number: taxId };
  if (taxId.length === 7 || taxId.length === 8) return { type: 96, number: taxId };
  return { type: 99, number: 0 };
}

function customerVatCondition(customer) {
  if (customer.vat_situation === 'RI') return 1;
  if (customer.vat_situation === 'RM') return 6;
  if (customer.vat_situation === 'EX') return 4;
  return 5;
}

function buildAmounts(invoice, items, cbteType) {
  const groups = new Map();
  let gross = 0;
  for (const item of items) {
    const rate = Number(item.tax_rate) || 0;
    const lineTotal = Number(item.line_total) || 0;
    if (lineTotal <= 0) continue;
    const net = round2(lineTotal / (1 + rate / 100));
    const vat = round2(lineTotal - net);
    const id = vatIdForRate(rate);
    if (!groups.has(id)) groups.set(id, { id, base: 0, amount: 0 });
    const group = groups.get(id);
    group.base = round2(group.base + net);
    group.amount = round2(group.amount + vat);
    gross = round2(gross + lineTotal);
  }

  const total = round2(Number(invoice.total) || 0);
  if (cbteType === 11) {
    return { total, net: total, vat: 0, exempt: 0, other: 0, groups: [] };
  }

  const factor = gross > 0 ? total / gross : 1;
  let net = 0;
  let vat = 0;
  const scaled = [];
  for (const group of groups.values()) {
    const base = round2(group.base * factor);
    const amount = round2(group.amount * factor);
    net = round2(net + base);
    vat = round2(vat + amount);
    scaled.push({ id: group.id, base, amount });
  }
  // Keep ImpNeto + ImpIVA exactly equal to ImpTotal. WSFE validates that the
  // IVA bases add up to ImpNeto, so absorb any rounding difference in a base.
  const delta = round2(total - net - vat);
  if (delta !== 0 && scaled.length) {
    scaled[0].base = round2(scaled[0].base + delta);
    net = round2(net + delta);
  }
  return { total, net, vat, exempt: 0, other: 0, groups: scaled };
}

function buildCaeRequest({ invoice, customer, items, config, cbteNumber }) {
  const cbteType = Number(invoice.document_type_code);
  if (!SUPPORTED_CAE_TYPES.has(cbteType)) {
    throw new Error('Only electronic invoices A, B and C (ARCA types 1, 6 and 11) are supported for CAE requests.');
  }
  const doc = customerDocument(customer);
  const amounts = buildAmounts(invoice, items, cbteType);
  const cbteDate = compactDate(invoice.invoice_date);
  if (!cbteDate) throw new Error('The invoice date is not valid.');

  const ivaXml = amounts.groups.length
    ? `<ar:Iva>${amounts.groups.map((group) => `<ar:AlicIva><ar:Id>${group.id}</ar:Id><ar:BaseImp>${group.base.toFixed(2)}</ar:BaseImp><ar:Importe>${group.amount.toFixed(2)}</ar:Importe></ar:AlicIva>`).join('')}</ar:Iva>`
    : '';

  return `<ar:FeCAEReq><ar:FeCabReq><ar:CantReg>1</ar:CantReg><ar:PtoVta>${config.pointOfSale}</ar:PtoVta><ar:CbteTipo>${cbteType}</ar:CbteTipo></ar:FeCabReq><ar:FeDetReq><ar:FECAEDetRequest><ar:Concepto>1</ar:Concepto><ar:DocTipo>${doc.type}</ar:DocTipo><ar:DocNro>${doc.number}</ar:DocNro><ar:CbteDesde>${cbteNumber}</ar:CbteDesde><ar:CbteHasta>${cbteNumber}</ar:CbteHasta><ar:CbteFch>${cbteDate}</ar:CbteFch><ar:ImpTotal>${amounts.total.toFixed(2)}</ar:ImpTotal><ar:ImpTotConc>${amounts.exempt.toFixed(2)}</ar:ImpTotConc><ar:ImpNeto>${amounts.net.toFixed(2)}</ar:ImpNeto><ar:ImpOpEx>${amounts.other.toFixed(2)}</ar:ImpOpEx><ar:ImpTrib>0.00</ar:ImpTrib><ar:ImpIVA>${amounts.vat.toFixed(2)}</ar:ImpIVA><ar:MonId>${xmlEscape(config.currency)}</ar:MonId><ar:MonCotiz>${config.exchangeRate.toFixed(6)}</ar:MonCotiz><ar:CondicionIVAReceptorId>${customerVatCondition(customer)}</ar:CondicionIVAReceptorId>${ivaXml}</ar:FECAEDetRequest></ar:FeDetReq></ar:FeCAEReq>`;
}

async function requestInvoiceCae(invoiceId, userId = null) {
  const settings = await getSettings(true);
  const config = arcaConfig(settings);
  const invoice = await one(
    `SELECT i.*, c.tax_id AS customer_tax_id, c.vat_situation AS customer_vat_situation,
            c.company_name AS customer_name
       FROM sales_invoices i
       LEFT JOIN customers c ON c.id = i.customer_id
      WHERE i.id = ? LIMIT 1`,
    [invoiceId],
  );
  if (!invoice) throw new Error('Sales invoice not found.');
  if (invoice.status !== 'draft') throw new Error('Only draft sales invoices can request a CAE.');
  if (invoice.cae) throw new Error('This invoice already has a CAE.');
  if (!invoice.customer_tax_id) throw new Error('The customer has no tax ID configured.');

  const items = await query('SELECT * FROM sales_invoice_items WHERE invoice_id = ? ORDER BY id', [invoice.id]);
  if (!items.length) throw new Error('Add at least one line item before requesting a CAE.');

  const lockConnection = await getPool().getConnection();
  let requestXml = '';
  let responseXml = '';
  let cbteNumber = null;
  try {
    const [[lock]] = await lockConnection.query('SELECT GET_LOCK(?, 30) AS locked', ['arca_cae_request']);
    if (Number(lock.locked) !== 1) throw new Error('Another ARCA request is in progress. Try again in a moment.');

    const token = await getToken(settings);
    const cbteType = Number(invoice.document_type_code);
    const lastNumber = await getLastAuthorized(config, token, cbteType);
    cbteNumber = lastNumber + 1;
    const invoiceNo = `${String(config.pointOfSale).padStart(5, '0')}-${String(cbteNumber).padStart(8, '0')}`;
    const conflict = await one('SELECT id FROM sales_invoices WHERE invoice_no = ? AND id <> ? LIMIT 1', [
      invoiceNo,
      invoice.id,
    ]);
    if (conflict) throw new Error(`The ARCA-assigned invoice number ${invoiceNo} is already used locally.`);

    const request = buildCaeRequest({
      invoice,
      customer: { tax_id: invoice.customer_tax_id, vat_situation: invoice.customer_vat_situation },
      items,
      config,
      cbteNumber,
    });
    requestXml = request;
    const callEnvelope = `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ar="${ARCA_NS}"><soapenv:Header/><soapenv:Body><ar:FECAESolicitar>${authXml(config, token)}${request}</ar:FECAESolicitar></soapenv:Body></soapenv:Envelope>`;
    const { text, parsed } = await fetchXml(
      config.endpoints.wsfe,
      callEnvelope,
      `${ARCA_NS}FECAESolicitar`,
    );
    responseXml = text;
    const result = findKey(parsed, 'FECAESolicitarResult') || {};
    const cab = findKey(result, 'FeCabResp') || {};
    const detail = asArray(findKey(findKey(result, 'FeDetResp'), 'FECAEDetResponse'))[0] || {};
    const resultCode = String(detail.Resultado || cab.Resultado || '');
    const errors = responseErrors(result);
    const observations = responseObservations(detail);
    const cae = detail.CAE ? String(detail.CAE) : null;
    const expiry = caeExpiryDate(detail.CAEFchVto);

    if (resultCode === 'A' && cae) {
      await withTransaction(async (conn) => {
        const [update] = await conn.query(
          `UPDATE sales_invoices
              SET invoice_no = ?, cae = ?, cae_expiry_date = ?, status = 'sent'
            WHERE id = ? AND status = 'draft' AND cae IS NULL`,
          [invoiceNo, cae, expiry, invoice.id],
        );
        if (!update.affectedRows) throw new Error('The invoice changed while the CAE was being requested.');
        await conn.query(
          `INSERT INTO arca_invoice_requests
             (invoice_id, environment, point_of_sale, cbte_type, cbte_number, status, result, cae, cae_expiry_date,
              request_xml, response_xml, error_text, created_by)
           VALUES (?, ?, ?, ?, ?, 'success', ?, ?, ?, ?, ?, NULL, ?)`,
          [
            invoice.id,
            config.environment,
            config.pointOfSale,
            cbteType,
            cbteNumber,
            resultCode,
            cae,
            expiry,
            sanitizeRequestXml(requestXml),
            responseXml,
            userId,
          ],
        );
      });
      return { approved: true, cae, expiry, invoiceNo, cbteNumber, observations, errors };
    }

    const errorText = [...errors, ...observations].join(' ') || 'ARCA rejected the invoice.';
    await query(
      `INSERT INTO arca_invoice_requests
         (invoice_id, environment, point_of_sale, cbte_type, cbte_number, status, result, cae, cae_expiry_date,
          request_xml, response_xml, error_text, created_by)
       VALUES (?, ?, ?, ?, ?, 'rejected', ?, NULL, NULL, ?, ?, ?, ?)`,
      [
        invoice.id,
        config.environment,
        config.pointOfSale,
        cbteType,
        cbteNumber,
        resultCode || null,
        sanitizeRequestXml(requestXml),
        responseXml,
        errorText,
        userId,
      ],
    );
    return { approved: false, resultCode, observations, errors, error: errorText };
  } catch (error) {
    try {
      await query(
        `INSERT INTO arca_invoice_requests
           (invoice_id, environment, point_of_sale, cbte_type, cbte_number, status, result, cae, cae_expiry_date,
            request_xml, response_xml, error_text, created_by)
         VALUES (?, ?, ?, ?, ?, 'error', NULL, NULL, NULL, ?, ?, ?, ?)`,
        [
          invoice.id,
          config.environment,
          config.pointOfSale,
          Number(invoice.document_type_code) || null,
          cbteNumber,
          sanitizeRequestXml(requestXml),
          responseXml || null,
          String(error.message || error).slice(0, 2000),
          userId,
        ],
      );
    } catch (logError) {
      console.error('[arca] could not save request error:', logError.message);
    }
    throw error;
  } finally {
    try {
      await lockConnection.query('SELECT RELEASE_LOCK(?)', ['arca_cae_request']);
    } finally {
      lockConnection.release();
    }
  }
}

function sanitizeRequestXml(xml) {
  return String(xml || '')
    .replace(/(<ar:Token>)[^<]*/g, '$1***')
    .replace(/(<ar:Sign>)[^<]*/g, '$1***');
}

async function testConnection() {
  const settings = await getSettings(true);
  const config = arcaConfig(settings, { requireEnabled: false });
  if (!config.enabled) throw new Error('ARCA electronic invoicing is disabled in Company settings.');
  if (!config.cuit) throw new Error('ARCA CUIT is not configured.');
  if (!config.pointOfSale) throw new Error('ARCA point of sale is not configured.');
  if (config.certificateCuit && config.certificateCuit !== config.cuit) {
    throw new Error(
      `The certificate belongs to CUIT ${config.certificateCuit}, but the configured ARCA CUIT is ${config.cuit}.`,
    );
  }

  const dummy = await wsfeDummy(config);
  const token = await getToken(settings);
  const points = await getSalesPoints(config, token);
  return {
    environment: config.environment,
    cuit: config.cuit,
    certificateCuit: config.certificateCuit,
    pointOfSale: config.pointOfSale,
    server: dummy.AppServer || '',
    dbServer: dummy.DbServer || '',
    authServer: dummy.AuthServer || '',
    expiresAt: token.expiresAt,
    points,
  };
}

module.exports = {
  arcaConfig,
  loginToWsaa,
  getToken,
  getLastAuthorized,
  getSalesPoints,
  wsfeDummy,
  buildAmounts,
  buildCaeRequest,
  requestInvoiceCae,
  testConnection,
  digits,
};
