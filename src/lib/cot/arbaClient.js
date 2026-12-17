'use strict';

const { XMLParser } = require('fast-xml-parser');
const config = require('../../config');

const xmlParser = new XMLParser({
  removeNSPrefix: true,
  parseTagValue: false,
  processEntities: true,
  ignoreAttributes: true,
  trimValues: true,
});

function asArray(value) {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function textValue(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    if (Object.prototype.hasOwnProperty.call(value, '#text')) return String(value['#text'] || '').trim();
    return '';
  }
  return String(value).trim();
}

function normalizeNumeroUnico(value) {
  return String(value || '').replace(/\s+/g, '').trim();
}

function isConfigured() {
  return Boolean(config.cot && config.cot.user && config.cot.password && config.cot.endpoint);
}

function decodeResponse(bytes, contentType = '') {
  const buffer = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
  if (!buffer || !buffer.byteLength) return '';
  const charsetMatch = String(contentType || '').match(/charset\s*=\s*["']?([^;"'\s]+)/i);
  const charset = charsetMatch ? charsetMatch[1].toLowerCase() : '';
  if (['iso-8859-1', 'latin1', 'latin-1', 'windows-1252'].includes(charset)) {
    return new TextDecoder('windows-1252').decode(buffer);
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return text.replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

function parseCotResponse(xml) {
  const source = String(xml || '').replace(/^\uFEFF/, '').trim();
  if (!source) {
    return {
      kind: 'unknown',
      generalError: null,
      remitos: [],
      parseError: 'ARBA returned an empty response.',
      raw: source,
    };
  }

  let parsed;
  try {
    parsed = xmlParser.parse(source);
  } catch (error) {
    return {
      kind: 'unknown',
      generalError: null,
      remitos: [],
      parseError: `Could not parse ARBA XML response: ${error.message}`,
      raw: source,
    };
  }

  const errorRoot = parsed && parsed.TBError;
  if (errorRoot || (parsed && parsed.tipoError)) {
    const node = errorRoot || parsed;
    return {
      kind: 'error',
      generalError: {
        tipoError: textValue(node.tipoError),
        codigoError: textValue(node.codigoError),
        mensajeError: textValue(node.mensajeError) || 'ARBA returned an unspecified error.',
      },
      remitos: [],
      parseError: null,
      raw: source,
    };
  }

  const root = parsed && (parsed.TBCOMPROBANTE || parsed);
  if (!root || typeof root !== 'object') {
    return {
      kind: 'unknown',
      generalError: null,
      remitos: [],
      parseError: 'ARBA response did not contain TBCOMPROBANTE or TBError.',
      raw: source,
    };
  }

  const validaciones = root.validacionesRemitos;
  const rawRemitos = asArray(validaciones && validaciones.remito);
  const remitos = rawRemitos.map((row) => {
    const procesado = textValue(row.procesado).toUpperCase();
    const cot = textValue(row.cot);
    const errors = asArray(row.errores && row.errores.error)
      .map((error) => ({
        codigo: textValue(error && error.codigo),
        descripcion: textValue(error && error.descripcion),
      }))
      .filter((error) => error.codigo || error.descripcion);
    return {
      numeroUnico: normalizeNumeroUnico(textValue(row.numeroUnico)),
      procesado,
      cot: procesado === 'SI' && cot ? cot : '',
      errors,
    };
  });

  if (!remitos.length) {
    return {
      kind: 'unknown',
      generalError: null,
      remitos: [],
      parseError: 'ARBA response did not include any remito validation.',
      raw: source,
    };
  }

  return {
    kind: 'success',
    generalError: null,
    cuitEmpresa: textValue(root.cuitEmpresa),
    numeroComprobante: textValue(root.numeroComprobante),
    nombreArchivo: textValue(root.nombreArchivo),
    codigoIntegridad: textValue(root.codigoIntegridad),
    remitos,
    parseError: null,
    raw: source,
  };
}

async function sendFile({ filename, content }) {
  if (!isConfigured()) {
    return { ok: false, reason: 'not-configured', xml: '', httpStatus: null, contentType: '' };
  }

  const form = new FormData();
  form.append('user', config.cot.user);
  form.append('password', config.cot.password);
  form.append('file', new Blob([String(content || '')], { type: 'text/plain' }), filename);

  let response;
  try {
    response = await fetch(config.cot.endpoint, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(config.cot.timeoutMs),
    });
  } catch (error) {
    const timeout = error && (error.name === 'TimeoutError' || error.code === 'ABORT_ERR');
    return {
      ok: false,
      reason: timeout ? 'timeout' : 'network-error',
      error: error && error.message ? error.message : 'Network error while contacting ARBA.',
      xml: '',
      httpStatus: null,
      contentType: '',
    };
  }

  const contentType = response.headers.get('content-type') || '';
  const bytes = new Uint8Array(await response.arrayBuffer());
  const xml = decodeResponse(bytes, contentType);
  return {
    ok: response.ok,
    reason: response.ok ? null : `http-${response.status}`,
    httpStatus: response.status,
    contentType,
    xml,
  };
}

module.exports = {
  isConfigured,
  decodeResponse,
  normalizeNumeroUnico,
  parseCotResponse,
  sendFile,
};
