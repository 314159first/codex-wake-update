import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GlobalTuiLimiter } from '../bin/codex_global_limiter.mjs';

test('global limiter shares active and per-minute limits across accounts', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-global-limiter-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const settingsFile = path.join(dir, 'settings.json');
  const stateFile = path.join(dir, 'state.json');
  await fs.writeFile(settingsFile, '{"globalMaxActiveTui":1,"globalMaxStartsPerMinute":2}\n');
  const firstLimiter = new GlobalTuiLimiter({ settingsFile, stateFile, accountId: 'first' });
  const secondLimiter = new GlobalTuiLimiter({ settingsFile, stateFile, accountId: 'second' });
  const first = await firstLimiter.acquire({ ttlMs: 10_000 });
  let waitingReason = null;
  let secondAcquired = false;
  const secondPromise = secondLimiter.acquire({ ttlMs: 10_000, onWait: async ({ reason }) => { waitingReason = reason; } }).then((lease) => { secondAcquired = true; return lease; });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(secondAcquired, false);
  assert.equal(waitingReason, 'capacity');
  await first.release();
  const second = await secondPromise;
  assert.equal(secondAcquired, true);
  const snapshot = await secondLimiter.snapshot();
  assert.equal(snapshot.active, 1);
  assert.equal(snapshot.startsLastMinute, 2);
  await second.release();
});

test('global limiter cleans leases owned by dead processes', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-global-limiter-stale-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const settingsFile = path.join(dir, 'settings.json');
  const stateFile = path.join(dir, 'state.json');
  await fs.writeFile(settingsFile, '{"globalMaxActiveTui":1,"globalMaxStartsPerMinute":10}\n');
  await fs.writeFile(stateFile, JSON.stringify({ version: 1, active: [{ token: 'stale', pid: 99999999, accountId: 'old', acquiredAt: Date.now(), expiresAt: Date.now() + 60_000 }], starts: [] }));
  const limiter = new GlobalTuiLimiter({ settingsFile, stateFile, accountId: 'new' });
  const lease = await limiter.acquire({ ttlMs: 10_000 });
  assert.equal((await limiter.snapshot()).active, 1);
  await lease.release();
});
