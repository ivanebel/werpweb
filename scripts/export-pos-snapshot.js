'use strict';

/**
 * Exports the normalized POS catalog snapshot from the current WerpWeb database.
 *
 * Usage:
 *   node scripts/export-pos-snapshot.js [output.json]
 *
 * The output is the same JSON returned by GET /api/pos/v1/agent/catalog.
 * It is a read-only export: this script does not modify the database.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const { initDb, closeDb } = require('../src/db');
const { buildSnapshot } = require('../src/lib/posCatalogSnapshot');

async function main() {
  const output = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.resolve(process.cwd(), 'pos-snapshot.json');

  await initDb();
  try {
    const snapshot = await buildSnapshot();
    await fs.writeFile(output, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    console.log(`[pos-snapshot] wrote ${output}`);
    console.log(`[pos-snapshot] version=${snapshot.catalogVersion} products=${snapshot.products.length} customers=${snapshot.customers.length} sales=${snapshot.recentSales.length}`);
  } finally {
    await closeDb();
  }
}

main().catch((error) => {
  console.error('[pos-snapshot] failed:', error.message);
  process.exitCode = 1;
});
