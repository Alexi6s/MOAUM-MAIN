// Durable JSON document store: atomic writes, rolling .bak copy, single-instance lock.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { log } from './log.js';

export class Store {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'db.json');
    this.metricsFile = path.join(dir, 'metrics.json');
    this.lockFile = path.join(dir, '.lock');
    this.data = null;
    this.isNew = false;
    this._timer = null;
    this._chain = Promise.resolve();
    this._lockHeld = false;
  }

  acquireLock() {
    fs.mkdirSync(this.dir, { recursive: true });
    let existing = 0;
    try { existing = Number(fs.readFileSync(this.lockFile, 'utf8')); } catch { /* no lock yet */ }
    if (existing && existing !== process.pid) {
      let alive;
      try { process.kill(existing, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
      if (alive) {
        throw new Error(`Data directory ${this.dir} is in use by another instance (pid ${existing}). Only one instance may run per data directory. If that process is gone, delete ${this.lockFile}.`);
      }
    }
    fs.writeFileSync(this.lockFile, String(process.pid));
    this._lockHeld = true;
  }

  releaseLock() {
    if (!this._lockHeld) return;
    try { fs.unlinkSync(this.lockFile); } catch { /* ignore */ }
    this._lockHeld = false;
  }

  /** Loads db.json (falls back to db.json.bak). Sets this.isNew when nothing exists. */
  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    for (const f of [this.file, `${this.file}.bak`]) {
      if (!fs.existsSync(f)) continue;
      try {
        this.data = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (f !== this.file) log.warn(`db.json unreadable, recovered from ${path.basename(f)}`);
        return this.data;
      } catch (err) {
        log.error(`Could not parse ${f}: ${err.message}`);
        try { fs.renameSync(f, `${f}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      }
    }
    this.isNew = true;
    this.data = {};
    return this.data;
  }

  loadMetrics() {
    try { return JSON.parse(fs.readFileSync(this.metricsFile, 'utf8')); } catch { return {}; }
  }

  /** Debounced save of db.json. */
  save(delay = 250) {
    if (this._timer) return;
    this._timer = setTimeout(() => { this._timer = null; this.flush().catch((e) => log.error('flush failed', e)); }, delay);
    this._timer.unref?.();
  }

  async _atomicWrite(file, text, keepBak) {
    const tmp = `${file}.tmp`;
    const fh = await fsp.open(tmp, 'w', 0o600);
    try { await fh.writeFile(text); await fh.sync(); } finally { await fh.close(); }
    if (keepBak) { try { await fsp.copyFile(file, `${file}.bak`); } catch { /* first write */ } }
    await fsp.rename(tmp, file);
  }

  flush() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    const text = JSON.stringify(this.data);
    this._chain = this._chain.then(() => this._atomicWrite(this.file, text, true));
    return this._chain;
  }

  writeMetrics(obj) {
    const text = JSON.stringify(obj);
    this._chain = this._chain.then(() => this._atomicWrite(this.metricsFile, text, false));
    return this._chain;
  }

  /** Snapshot for backups (excludes volatile session data). */
  snapshot() {
    const { sessions, ...rest } = this.data;
    return JSON.stringify(rest);
  }
}
