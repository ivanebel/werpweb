'use strict';

const path = require('node:path');
const fs = require('node:fs');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

const root = path.join(__dirname, '..');

const config = {
  root,
  env: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  port: int(process.env.PORT, 3000),
  sessionSecret: process.env.SESSION_SECRET || 'werp-dev-secret-change-me',
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: int(process.env.DB_PORT, 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'werp_erp',
    ssl: bool(process.env.DB_SSL),
    ssh: {
      enabled: bool(process.env.DB_SSH_ENABLED),
      host: process.env.SSH_HOST || '',
      port: int(process.env.SSH_PORT, 22),
      user: process.env.SSH_USER || '',
      password: process.env.SSH_PASSWORD || '',
      privateKeyPath: process.env.SSH_PRIVATE_KEY_PATH || '',
      passphrase: process.env.SSH_PRIVATE_KEY_PASSPHRASE || '',
      remoteHost: process.env.DB_REMOTE_HOST || '127.0.0.1',
      remotePort: int(process.env.DB_REMOTE_PORT, 3306),
    },
  },
  scale: {
    enabled: bool(process.env.SCALE_SYNC_ENABLED),
    ingestEnabled: bool(process.env.SCALE_INGEST_ENABLED),
    ingestIntervalMs: Math.max(5000, int(process.env.SCALE_INGEST_INTERVAL_MS, 15000)),
    ingestBatchSize: Math.min(1000, Math.max(10, int(process.env.SCALE_INGEST_BATCH_SIZE, 200))),
    ingestMaxBatches: Math.min(100, Math.max(1, int(process.env.SCALE_INGEST_MAX_BATCHES, 20))),
    host: process.env.SCALE_DB_HOST || process.env.DB_HOST || '127.0.0.1',
    port: int(process.env.SCALE_DB_PORT, int(process.env.DB_PORT, 3306)),
    user: process.env.SCALE_DB_USER || process.env.DB_USER || 'root',
    password: process.env.SCALE_DB_PASSWORD || process.env.DB_PASSWORD || '',
    database: process.env.SCALE_DB_NAME || 'workingdb',
    table: process.env.SCALE_DB_TABLE || 'produccion_balanza',
    ssl: bool(process.env.SCALE_DB_SSL),
    intervalMs: int(process.env.SCALE_SYNC_INTERVAL_MS, 60000),
    batchSize: Math.min(2000, Math.max(50, int(process.env.SCALE_SYNC_BATCH_SIZE, 500))),
    maxBatches: Math.min(200, Math.max(1, int(process.env.SCALE_SYNC_MAX_BATCHES, 20))),
    overlap: Math.max(0, int(process.env.SCALE_SYNC_OVERLAP, 50)),
    startAt: process.env.SCALE_SYNC_START_AT || '2026-11-01 00:00:00',
  },
  posImport: {
    maxDays: Math.min(366, Math.max(1, int(process.env.POS_IMPORT_MAX_DAYS, 31))),
    batchSize: Math.min(500, Math.max(10, int(process.env.POS_IMPORT_BATCH_SIZE, 100))),
    salesTable: process.env.POS_IMPORT_SALES_TABLE || 'pos_movimiento',
    linesTable: process.env.POS_IMPORT_LINES_TABLE || 'pos_linea',
    lineSaleColumn: process.env.POS_IMPORT_LINE_SALE_COLUMN || 'pos_movimiento',
  },
  posSync: {
    enabled: bool(process.env.POS_SYNC_ENABLED),
    intervalMs: Math.max(10000, int(process.env.POS_SYNC_INTERVAL_MS, 60000)),
    startLegacyId: process.env.POS_SYNC_START_LEGACY_ID === undefined
      || process.env.POS_SYNC_START_LEGACY_ID === ''
      ? null
      : int(process.env.POS_SYNC_START_LEGACY_ID, 0),
  },
  posApi: {
    token: String(process.env.POS_API_TOKEN || '').trim(),
    origins: String(process.env.POS_API_ORIGINS || 'http://127.0.0.1:8124,http://localhost:8124')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  },
  cot: {
    user: String(process.env.COT_USER || '').trim(),
    password: String(process.env.COT_PASSWORD || ''),
    endpoint: String(process.env.COT_ENDPOINT || 'https://cot.arba.gov.ar/TransporteBienes/SeguridadCliente/presentarRemitos.do').trim(),
    timeoutMs: Math.max(5000, int(process.env.COT_TIMEOUT_MS, 60000)),
  },
  telegram: {
    enabled: bool(process.env.TELEGRAM_ENABLED),
    token: String(process.env.TELEGRAM_BOT_TOKEN || '').trim(),
    username: String(process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, ''),
    appPublicUrl: String(process.env.APP_PUBLIC_URL || '').trim().replace(/\/+$/, ''),
    pollTimeoutSeconds: int(process.env.TELEGRAM_POLL_TIMEOUT, 25),
  },
  game: {
    url: String(process.env.GAME_URL || '').trim().replace(/\/+$/, ''),
  },
};

// Read the private key once so the tunnel can reconnect without disk access.
if (config.db.ssh.enabled && config.db.ssh.privateKeyPath) {
  const keyPath = path.isAbsolute(config.db.ssh.privateKeyPath)
    ? config.db.ssh.privateKeyPath
    : path.join(root, config.db.ssh.privateKeyPath);
  if (fs.existsSync(keyPath)) {
    config.db.ssh.privateKey = fs.readFileSync(keyPath);
  } else {
    console.warn(`[config] SSH private key not found: ${keyPath}`);
  }
}

module.exports = config;
