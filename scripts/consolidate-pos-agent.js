'use strict';

/**
 * Backfills the ERP reporting tables (pos_sales / pos_sale_items) from the
 * sales already received in pos_agent_sales. Safe to run several times.
 *
 * Usage:
 *   npm run pos:consolidate
 */

const { initDb, closeDb } = require('../src/db');
const { consolidateAll } = require('../src/lib/posAgentConsolidation');

async function main() {
  await initDb();
  try {
    const result = await consolidateAll({ limit: 5000 });
    console.log(
      `[pos-consolidate] sales=${result.total} consolidated=${result.consolidated} skipped=${result.skipped}`
        + ` cashSessions=${result.cashSessions} cashMovements=${result.cashMovements}`,
    );
  } finally {
    await closeDb();
  }
}

main().catch((error) => {
  console.error('[pos-consolidate] failed:', error.message);
  process.exitCode = 1;
});
