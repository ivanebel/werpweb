'use strict';

const express = require('express');
const crypto = require('node:crypto');
const config = require('../config');
const { buildSnapshot } = require('../lib/posCatalogSnapshot');
const { processEvents } = require('../lib/posAgentEventIngest');

const router = express.Router();

function isLoopback(req) {
  const address = String(req.socket.remoteAddress || '');
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function tokenMatches(value) {
  const expected = config.posApi.token;
  if (!expected) return false;
  const left = Buffer.from(String(value || ''));
  const right = Buffer.from(expected);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function authorized(req) {
  if (config.posApi.token) {
    const header = String(req.headers.authorization || '');
    return header.startsWith('Bearer ') && tokenMatches(header.slice(7));
  }
  return isLoopback(req);
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (!config.posApi.origins.includes(origin)) return false;

  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, If-None-Match');
  res.setHeader('Access-Control-Expose-Headers', 'ETag, X-Catalog-Version');
  return true;
}

router.options('/agent/catalog', (req, res) => {
  if (!applyCors(req, res)) {
    res.status(403).json({ code: 'ORIGIN_NOT_ALLOWED', message: 'Origin not allowed.', retryable: false });
    return;
  }
  res.status(204).end();
});

router.options('/agent/events/batch', (req, res) => {
  if (!applyCors(req, res)) {
    res.status(403).json({ code: 'ORIGIN_NOT_ALLOWED', message: 'Origin not allowed.', retryable: false });
    return;
  }
  res.status(204).end();
});

router.get('/agent/catalog', async (req, res) => {
  try {
    if (!applyCors(req, res)) {
      res.status(403).json({ code: 'ORIGIN_NOT_ALLOWED', message: 'Origin not allowed.', retryable: false });
      return;
    }

    if (!authorized(req)) {
      res.status(401).json({ code: 'AUTH_INVALID', message: 'Invalid or missing device token.', retryable: false });
      return;
    }

    const locationCode = String(req.query.locationCode || req.query.location || '')
      .trim()
      .slice(0, 20);
    const snapshot = await buildSnapshot({ locationCode });
    const etag = `"${snapshot.catalogVersion}"`;
    res.setHeader('ETag', etag);
    res.setHeader('X-Catalog-Version', snapshot.catalogVersion);
    res.setHeader('Cache-Control', 'private, max-age=15');

    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }

    res.json(snapshot);
  } catch (error) {
    if (error.code === 'POS_LOCATION_NOT_FOUND') {
      res.status(409).json({
        code: 'LOCATION_NOT_FOUND',
        message: error.message,
        retryable: false,
      });
      return;
    }
    console.error('[pos-catalog] failed:', error);
    res.status(500).json({
      code: 'CATALOG_BUILD_FAILED',
      message: 'Could not build the POS catalog snapshot.',
      retryable: true,
    });
  }
});

router.post('/agent/events/batch', async (req, res) => {
  try {
    if (!applyCors(req, res)) {
      res.status(403).json({ code: 'ORIGIN_NOT_ALLOWED', message: 'Origin not allowed.', retryable: false });
      return;
    }

    if (!authorized(req)) {
      res.status(401).json({ code: 'AUTH_INVALID', message: 'Invalid or missing device token.', retryable: false });
      return;
    }

    const stationId = String(req.body?.stationId || '').trim().slice(0, 60) || 'LOCAL';
    const batchId = String(req.body?.batchId || '').trim().slice(0, 64) || null;
    const events = Array.isArray(req.body?.events) ? req.body.events : [];
    if (!events.length) {
      res.status(400).json({
        code: 'EVENTS_REQUIRED',
        message: 'At least one event is required.',
        retryable: false,
      });
      return;
    }
    if (events.length > 100) {
      res.status(400).json({
        code: 'BATCH_TOO_LARGE',
        message: 'A batch can contain at most 100 events.',
        retryable: false,
      });
      return;
    }

    const results = await processEvents(stationId, events);
    res.json({ batchId, results });
  } catch (error) {
    console.error('[pos-agent] event batch failed:', error);
    res.status(500).json({
      code: 'EVENT_BATCH_FAILED',
      message: 'Could not process the event batch.',
      retryable: true,
    });
  }
});

module.exports = router;
