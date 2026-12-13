import fs from 'node:fs/promises';
import path from 'node:path';
import { buildConfig } from '../src/config.js';
import { buildRealOperationsMigration } from '../src/migrations/real-operations.js';

const config = buildConfig();
const dataDir = config.dataDir;
const apply = process.argv.includes('--apply');
const dbFile = path.join(dataDir, 'db.json');
const metricsFile = path.join(dataDir, 'metrics.json');

try {
  const lockPid = Number((await fs.readFile(path.join(dataDir, '.lock'), 'utf8')).trim());
  if (Number.isInteger(lockPid) && lockPid > 0 && lockPid !== process.pid) {
    try {
      process.kill(lockPid, 0);
      console.error(`Refusing migration: MOAUM appears to be running with PID ${lockPid}. Stop Site A first.`);
      process.exit(1);
    } catch (error) {
      if (error.code === 'EPERM') {
        console.error(`Refusing migration: cannot verify whether PID ${lockPid} is still running.`);
        process.exit(1);
      }
    }
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

const data = await readJson(dbFile, null);
if (!data) {
  console.error(`Cannot migrate: ${dbFile} does not exist.`);
  process.exit(1);
}
const metrics = await readJson(metricsFile, {});
const result = buildRealOperationsMigration(data, metrics);
console.log('MOAUM real-operations migration preview');
console.log(JSON.stringify({ dataDir, mode: apply ? 'APPLY' : 'DRY RUN', counts: result.counts, demoAssetIds: result.demoAssetIds }, null, 2));
if (!apply) {
  console.log('\nNo files changed. Review the preview, then rerun with --apply to commit.');
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupDir = path.join(path.dirname(dataDir), `${path.basename(dataDir)}-pre-real-ops-${stamp}`);
await fs.cp(dataDir, backupDir, { recursive: true, errorOnExist: true });
console.log(`Full data-directory backup created: ${backupDir}`);

const writeAtomic = async (file, value) => {
  const tmp = `${file}.real-ops-tmp`;
  await fs.writeFile(tmp, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, file);
};
await writeAtomic(dbFile, result.data);
if (Object.keys(metrics).length) await writeAtomic(metricsFile, result.metrics);
console.log('Migration applied. School portal records, users, audit logs, encryption keys and backup payload directories were not modified.');
