'use strict';

const config = require('../config');
const { query, one, getPool } = require('../db');
const { getSettings } = require('./settings');
const { importInboxRows, relinkProducts } = require('./scaleRecords');
const { notifyScaleEmptyLots } = require('./telegram/notifications');

let intervalTimer = null;
let initialTimer = null;
let running = false;

async function loadState(db = getPool()) {
  let [rows] = await db.query('SELECT * FROM scale_ingest_state WHERE id = 1');
  if (!rows.length) {
    await db.query('INSERT IGNORE INTO scale_ingest_state (id) VALUES (1)');
    [rows] = await db.query('SELECT * FROM scale_ingest_state WHERE id = 1');
  }
  return rows[0];
}

async function updateState(db, values) {
  const columns = Object.keys(values);
  if (!columns.length) return;
  await db.query(
    `UPDATE scale_ingest_state SET ${columns.map((column) => `\`${column}\` = ?`).join(', ')} WHERE id = 1`,
    Object.values(values),
  );
}

async function runScaleIngest({ trigger = 'auto', maxBatches = config.scale.ingestMaxBatches } = {}) {
  if (running) return { skipped: true, reason: 'already-running' };
  running = true;
  const db = getPool();
  let totalRows = 0;
  let batches = 0;
  let stockPosted = 0;
  const emptyLots = [];
  try {
    const initialState = await loadState(db);
    let lastInboxId = Number(initialState.last_inbox_id || 0);
    const settings = await getSettings();
    const autoPostStock = String(settings.scale_auto_post_stock) === '1';
    const autoPostSince = String(settings.scale_auto_post_since || '');
    const limit = config.scale.ingestBatchSize;
    const batchLimit = Math.min(100, Math.max(1, Number(maxBatches) || 1));

    await updateState(db, { last_status: 'running', last_error: null });

    while (batches < batchLimit) {
      const rows = await query(
        `SELECT * FROM scale_inbox
          WHERE import_status = 'pending'
          ORDER BY id ASC
          LIMIT ?`,
        [limit],
      );
      if (!rows.length) break;
      const ids = rows.map((row) => Number(row.id));
      lastInboxId = Math.max(lastInboxId, ...ids);
      try {
        const batchResult = await importInboxRows(rows, {
          db,
          autoPostStock,
          autoPostSince,
        });
        stockPosted += batchResult.stockPosted || 0;
        await db.query(
          `UPDATE scale_inbox
              SET import_status = 'processed',
                  processed_at = NOW(),
                  import_attempts = import_attempts + 1,
                  error_message = NULL
            WHERE id IN (${ids.map(() => '?').join(',')})`,
          ids,
        );
        emptyLots.push(...rows.filter((row) => !String(row.batch_number || '').trim()));
        totalRows += rows.length;
        batches += 1;
        await updateState(db, {
          last_inbox_id: lastInboxId,
          last_run_at: new Date(),
          last_status: 'success',
          last_error: null,
          last_run_rows: totalRows,
        });
        await db.query(
          'UPDATE scale_ingest_state SET processed_total = processed_total + ? WHERE id = 1',
          [rows.length],
        );
        if (rows.length < limit) break;
      } catch (batchError) {
        const message = String(batchError.message || batchError).slice(0, 1000);
        await db.query(
          `UPDATE scale_inbox
              SET import_status = IF(import_attempts + 1 >= 5, 'error', 'pending'),
                  import_attempts = import_attempts + 1,
                  error_message = ?
            WHERE id IN (${ids.map(() => '?').join(',')})`,
          [message, ...ids],
        ).catch(() => {});
        throw batchError;
      }
    }

    await relinkProducts(db);
    if (emptyLots.length) {
      const notification = await notifyScaleEmptyLots(emptyLots).catch((error) => {
        console.error('[scale-ingest] could not send empty-lot alert:', error.message);
        return null;
      });
      if (notification && notification.sent) {
        console.log(`[scale-ingest] empty-lot alert sent to ${notification.sent} recipient(s) for ${emptyLots.length} row(s)`);
      }
    }
    await updateState(db, {
      last_inbox_id: lastInboxId,
      last_run_at: new Date(),
      last_status: 'success',
      last_error: null,
      last_run_rows: totalRows,
    });
    return { rows: totalRows, batches, lastInboxId, trigger, stockPosted, emptyLots: emptyLots.length };
  } catch (error) {
    try {
      await updateState(db, {
        last_status: 'error',
        last_run_at: new Date(),
        last_error: String(error.message || error).slice(0, 1000),
        last_run_rows: totalRows,
      });
    } catch (stateError) {
      console.error('[scale-ingest] could not save error state:', stateError.message);
    }
    console.error('[scale-ingest] failed:', error.message);
    return { error: error.message, rows: totalRows, batches, lastInboxId, trigger, stockPosted };
  } finally {
    running = false;
  }
}

function startScaleIngest() {
  if (!config.scale.ingestEnabled) {
    console.log('[scale-ingest] disabled');
    return;
  }
  const run = () => {
    runScaleIngest({ trigger: 'auto' }).catch((error) => {
      console.error('[scale-ingest] unexpected error:', error.message);
    });
  };
  initialTimer = setTimeout(run, 2000);
  initialTimer.unref?.();
  intervalTimer = setInterval(run, config.scale.ingestIntervalMs);
  intervalTimer.unref?.();
  console.log(`[scale-ingest] enabled every ${config.scale.ingestIntervalMs} ms`);
}

function stopScaleIngest() {
  if (initialTimer) clearTimeout(initialTimer);
  if (intervalTimer) clearInterval(intervalTimer);
  initialTimer = null;
  intervalTimer = null;
}

module.exports = {
  runScaleIngest,
  startScaleIngest,
  stopScaleIngest,
  loadState,
};
