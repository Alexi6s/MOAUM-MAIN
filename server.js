#!/usr/bin/env node
// CampusResilience entry point.
import { createPlatform } from './src/app.js';
import { log } from './src/log.js';

let platform;
try {
  platform = await createPlatform();
  await platform.start();
} catch (err) {
  log.error(err.message || err);
  process.exit(1);
}

let stopping = false;
const shutdown = async (sig) => {
  if (stopping) return;
  stopping = true;
  log.info(`${sig} received, shutting down...`);
  const force = setTimeout(() => process.exit(1), 15000);
  force.unref();
  try { await platform.stop(); } catch (e) { log.error('shutdown error', e); }
  process.exit(0);
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (e) => log.error('unhandledRejection', e));
process.on('uncaughtException', (e) => { log.error('uncaughtException', e); shutdown('uncaughtException'); });
