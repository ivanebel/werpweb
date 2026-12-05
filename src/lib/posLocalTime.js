'use strict';

const AGENT_TIMEZONE = 'America/Argentina/Buenos_Aires';

/**
 * Agent payloads carry local wall-clock timestamps. The ERP reporting tables
 * store local DATETIME values (like the legacy POS import), so keep the wall
 * clock that came in the payload instead of shifting it to UTC.
 */
function asLocalDateTime(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/);
  if (match && !/[zZ]$/.test(raw)) {
    return `${match[1]} ${match[2]}`;
  }

  const date = match ? new Date(raw) : new Date();
  if (Number.isNaN(date.getTime())) {
    return match ? `${match[1]} ${match[2]}` : new Date().toISOString().slice(0, 19).replace('T', ' ');
  }

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: AGENT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const part = (type) => parts.find((item) => item.type === type)?.value || '00';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')}`;
}

module.exports = { asLocalDateTime };
