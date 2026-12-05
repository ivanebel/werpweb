'use strict';

const express = require('express');
const crypto = require('node:crypto');
const config = require('../config');
const { buildSnapshot } = require('../lib/posCatalogSnapshot');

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

    const snapshot = await buildSnapshot();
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
    console.error('[pos-catalog] failed:', error);
    res.status(500).json({
      code: 'CATALOG_BUILD_FAILED',
      message: 'Could not build the POS catalog snapshot.',
      retryable: true,
    });
  }
});

module.exports = router;
