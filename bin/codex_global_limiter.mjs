import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const STATE_VERSION = 1;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })); return; }
    const timer = setTimeout(done, ms);
    function done() { cleanup(); resolve(); }
    function abort() { cleanup(); reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })); }
    function cleanup() { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

async function atomicWrite(file, value) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  try {
    await fs.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

function cleanState(value, now) {
  const state = value && value.version === STATE_VERSION ? value : { version: STATE_VERSION, active: [], starts: [] };
  state.active = Array.isArray(state.active)
    ? state.active.filter((lease) => lease && lease.token && Number(lease.expiresAt) > now && processAlive(Number(lease.pid)))
    : [];
  state.starts = Array.isArray(state.starts) ? state.starts.map(Number).filter((time) => Number.isFinite(time) && time > now - 60_000).sort((a, b) => a - b) : [];
  return state;
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function acquireLock(lockDir, signal) {
  while (true) {
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { code: 'ABORT_ERR' });
    try {
      await fs.mkdir(lockDir, { mode: 0o700 });
      return async () => fs.rmdir(lockDir).catch(() => {});
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const stat = await fs.stat(lockDir).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > 10_000) await fs.rm(lockDir, { recursive: true, force: true }).catch(() => {});
      await sleep(25, signal);
    }
  }
}

function validateSettings(value) {
  const active = Number(value?.globalMaxActiveTui);
  const starts = Number(value?.globalMaxStartsPerMinute);
  if (!Number.isInteger(active) || active < 1 || active > 200 || !Number.isInteger(starts) || starts < 1 || starts > 2000) {
    throw new Error('global Codex TUI limiter settings are invalid');
  }
  return { globalMaxActiveTui: active, globalMaxStartsPerMinute: starts };
}

export class GlobalTuiLimiter {
  constructor({ settingsFile, stateFile, accountId = 'unknown', pid = process.pid, now = () => Date.now() }) {
    if (!settingsFile || !stateFile) throw new Error('global limiter settings and state files are required');
    this.settingsFile = settingsFile;
    this.stateFile = stateFile;
    this.lockDir = `${stateFile}.lock`;
    this.accountId = String(accountId || 'unknown').slice(0, 80);
    this.pid = pid;
    this.now = now;
  }

  async acquire({ ttlMs, signal, onWait = async () => {} } = {}) {
    if (!Number.isFinite(ttlMs) || ttlMs < 1_000) throw new Error('global limiter lease TTL is invalid');
    while (true) {
      const releaseLock = await acquireLock(this.lockDir, signal);
      let waitReason = null;
      let waitMs = 200;
      let snapshot;
      try {
        const now = this.now();
        const settings = validateSettings(await readJson(this.settingsFile, null));
        const state = cleanState(await readJson(this.stateFile, null), now);
        const activeFull = state.active.length >= settings.globalMaxActiveTui;
        const startsFull = state.starts.length >= settings.globalMaxStartsPerMinute;
        snapshot = {
          active: state.active.length,
          maxActive: settings.globalMaxActiveTui,
          startsLastMinute: state.starts.length,
          maxStartsPerMinute: settings.globalMaxStartsPerMinute
        };
        if (!activeFull && !startsFull) {
          const token = crypto.randomUUID();
          state.active.push({ token, pid: this.pid, accountId: this.accountId, acquiredAt: now, expiresAt: now + ttlMs });
          state.starts.push(now);
          await atomicWrite(this.stateFile, state);
          let released = false;
          return {
            token,
            snapshot: { ...snapshot, active: snapshot.active + 1, startsLastMinute: snapshot.startsLastMinute + 1 },
            release: async () => {
              if (released) return;
              released = true;
              await this.release(token);
            }
          };
        }
        if (startsFull) {
          waitReason = 'rate';
          waitMs = Math.max(25, state.starts[0] + 60_000 - now);
        } else {
          waitReason = 'capacity';
        }
        await atomicWrite(this.stateFile, state);
      } finally {
        await releaseLock();
      }
      await onWait({ reason: waitReason, waitMs, ...snapshot });
      await sleep(Math.min(Math.max(waitMs, 50), 1000), signal);
    }
  }

  async release(token) {
    const releaseLock = await acquireLock(this.lockDir);
    try {
      const now = this.now();
      const state = cleanState(await readJson(this.stateFile, null), now);
      state.active = state.active.filter((lease) => lease.token !== token);
      await atomicWrite(this.stateFile, state);
    } finally {
      await releaseLock();
    }
  }

  async snapshot() {
    const releaseLock = await acquireLock(this.lockDir);
    try {
      const now = this.now();
      const settings = validateSettings(await readJson(this.settingsFile, null));
      const state = cleanState(await readJson(this.stateFile, null), now);
      await atomicWrite(this.stateFile, state);
      return {
        active: state.active.length,
        maxActive: settings.globalMaxActiveTui,
        startsLastMinute: state.starts.length,
        maxStartsPerMinute: settings.globalMaxStartsPerMinute
      };
    } finally {
      await releaseLock();
    }
  }
}

export function createGlobalLimiterFromEnv(env = process.env) {
  if (env.CODEX_WAKE_GLOBAL_LIMITS !== '1') return null;
  return new GlobalTuiLimiter({
    settingsFile: env.CODEX_WAKE_GLOBAL_SETTINGS_FILE,
    stateFile: env.CODEX_WAKE_GLOBAL_LIMIT_STATE_FILE,
    accountId: env.CODEX_ACCOUNT_ID || 'unknown'
  });
}
