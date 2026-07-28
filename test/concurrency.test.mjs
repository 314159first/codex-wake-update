import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AuthManager } from '../lib/auth.mjs';
import { SerialQueue } from '../lib/serial.mjs';

test('concurrent failed logins cannot bypass limits or exceed four scrypt checks', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-poem-auth-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const auth = new AuthManager({ file: path.join(dir, 'auth.json'), username: 'admin', initialPassword: 'a-strong-test-password' });
  await auth.init();
  const results = await Promise.all(Array.from({ length: 8 }, () => auth.login('203.0.113.10', 'admin', 'wrong-password').then(() => 200, (error) => error.statusCode)));
  assert.equal(results.filter((status) => status === 401).length, 4);
  assert.equal(results.filter((status) => status === 429).length, 4);
  assert.equal(await auth.login('203.0.113.10', 'admin', 'wrong-password').then(() => 200, (error) => error.statusCode), 401);
  assert.equal(await auth.login('203.0.113.10', 'admin', 'wrong-password').then(() => 200, (error) => error.statusCode), 429);
});

test('serial queue prevents overlapping config-style mutations', async () => {
  const queue = new SerialQueue(); const events = [];
  const first = queue.run(async () => { events.push('first-start'); await new Promise((resolve) => setTimeout(resolve, 20)); events.push('first-end'); });
  const second = queue.run(async () => { events.push('second-start'); events.push('second-end'); });
  await Promise.all([first, second]);
  assert.deepEqual(events, ['first-start', 'first-end', 'second-start', 'second-end']);
});
