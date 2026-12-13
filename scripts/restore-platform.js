#!/usr/bin/env node
// Decrypts a platform backup (.crb) into a plain JSON database file.
//   node scripts/restore-platform.js <backup.crb> [output.json]
// Key: BACKUP_ENCRYPTION_KEY env var, or <DATA_DIR>/.backup.key.
// To restore: stop the server, then copy the output over data/db.json and start again.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [file, out = 'restored-db.json'] = process.argv.slice(2);
if (!file) { console.error('Usage: node scripts/restore-platform.js <backup.crb> [output.json]'); process.exit(2); }

let pass = process.env.BACKUP_ENCRYPTION_KEY;
if (!pass) {
  const dataDir = path.resolve(root, process.env.DATA_DIR || 'data');
  try { pass = fs.readFileSync(path.join(dataDir, '.backup.key'), 'utf8').trim(); } catch { /* none */ }
}
if (!pass) { console.error('No encryption key found. Set BACKUP_ENCRYPTION_KEY or provide data/.backup.key.'); process.exit(2); }

const buf = fs.readFileSync(file);
if (buf.length < 49 || buf.subarray(0, 4).toString() !== 'CRB1') { console.error('Not a CampusResilience backup file.'); process.exit(1); }
const key = crypto.scryptSync(pass, buf.subarray(4, 20), 32);
const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(20, 32));
decipher.setAuthTag(buf.subarray(buf.length - 16));
try {
  const gz = Buffer.concat([decipher.update(buf.subarray(32, buf.length - 16)), decipher.final()]);
  const json = zlib.gunzipSync(gz);
  JSON.parse(json.toString('utf8')); // sanity check
  fs.writeFileSync(out, json, { mode: 0o600 });
  console.log(`Backup verified and decrypted: ${path.resolve(out)} (${json.length} bytes)`);
} catch (e) {
  console.error(`Restore failed: ${/authenticate|Unsupported state/i.test(e.message) ? 'wrong key or corrupted backup' : e.message}`);
  process.exit(1);
}
