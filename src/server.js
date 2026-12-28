'use strict';

const config = require('./config');
const { initDb, closeDb } = require('./db');
const { createApp } = require('./app');
const { startTelegramBot, stopTelegramBot } = require('./lib/telegram');
const {
  startTelegramNotifications,
  stopTelegramNotifications,
} = require('./lib/telegram/notifications');
const { startScaleSync, stopScaleSync } = require('./lib/scaleSync');
const { startScaleIngest, stopScaleIngest } = require('./lib/scaleIngest');
const { markInterruptedRuns, startPosSync, stopPosSync, stopPosImport } = require('./lib/posImport');

async function start() {
  try {
    console.log('[startup] connecting to database…');
    await initDb();
    console.log('[startup] database ready');
    await markInterruptedRuns().catch((error) => {
      console.error('[pos-import] could not mark interrupted runs:', error.message);
    });

    const app = await createApp();

    const server = app.listen(config.port, () => {
      console.log(`\n  WerpWeb ERP running at http://localhost:${config.port}`);
      console.log(`  Environment: ${config.env}\n`);
    });

    startTelegramBot().catch((error) => {
      console.error('[telegram] could not start:', error.message);
    });
    startTelegramNotifications();
    startScaleSync();
    startScaleIngest();
    startPosSync();

    const shutdown = async (signal) => {
      console.log(`\n[shutdown] ${signal} received, closing…`);
      await stopTelegramBot().catch(() => {});
      stopTelegramNotifications();
      await stopScaleSync().catch(() => {});
      stopScaleIngest();
      stopPosSync();
      await stopPosImport().catch(() => {});
      server.close(async () => {
        await closeDb();
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 5000).unref();
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));

    return server;
  } catch (err) {
    console.error('\n[startup] failed:', err.message);
    if (err.message.includes('MySQL')) {
      console.error('Check the database settings in your .env file. For SSH tunnels, verify the SSH_HOST / SSH_USER settings.');
    }
    process.exit(1);
  }
}

start();
