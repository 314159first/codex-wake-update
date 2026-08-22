import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AccountStore } from '../lib/accounts.mjs';
import { readConfig, writeConfig } from '../lib/storage.mjs';
import { cloneDefaultConfig } from '../lib/validation.mjs';
import { createWebServer } from '../server.mjs';

function fakeAuth() {
  const token = 'pool-test-session';
  const csrf = 'pool-test-csrf';
  return {
    token,
    csrf,
    async init() {},
    session(value) { return value === token ? { username: 'admin', csrf, expiresAt: Date.now() + 60_000 } : null; },
    logout() {},
    async changePassword() {}
  };
}

async function createStore(root) {
  const store = new AccountStore({
    root,
    codexBin: '/bin/true',
    versionProvider: async () => '0.149.0-test',
    loginRunner: async ({ codexHome, apiKey }) => {
      await fs.mkdir(codexHome, { recursive: true });
      await fs.writeFile(path.join(codexHome, 'auth.json'), `${JSON.stringify({ OPENAI_API_KEY: apiKey })}\n`, { mode: 0o600 });
    }
  });
  await store.init();
  return store;
}

async function startServer(t, options) {
  const auth = fakeAuth();
  const server = createWebServer({ http: true, authManager: auth, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return async (route, init = {}) => {
    const method = init.method || 'GET';
    const headers = { cookie: `__Host-codex_session=${auth.token}`, ...(init.headers || {}) };
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) headers['x-csrf-token'] = auth.csrf;
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    return fetch(`${origin}${route}`, { ...init, method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  };
}

test('account-pool status is aggregated and shared config restarts running accounts with rollback', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-pool-config-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const accountStore = await createStore(path.join(root, 'accounts'));
  const first = await accountStore.create({ name: '账户 A', baseUrl: 'https://a.example/v1', model: 'gpt-a', apiKey: 'pool-test-secret-a' });
  const second = await accountStore.create({ name: '账户 B', baseUrl: 'https://b.example/v1', model: 'gpt-b', apiKey: 'pool-test-secret-b' });
  const statuses = new Map([
    [first.id, { ActiveState: 'active', SubState: 'running', MainPID: '101', Result: 'success', LoadState: 'loaded', UnitFileState: 'enabled', enabled: true }],
    [second.id, { ActiveState: 'failed', SubState: 'failed', MainPID: '0', Result: 'exit-code', LoadState: 'loaded', UnitFileState: 'enabled', enabled: true }]
  ]);
  await fs.writeFile(accountStore.paths(first.id).status, JSON.stringify({
    phase: 'waiting_interval', nextAction: 'generate', nextActionAt: '2026-07-30T13:00:00Z',
    lastSuccessAt: '2026-07-30T12:00:00Z', revision: 12, updatedAt: '2026-07-30T12:01:00Z',
    recovery: { activeWorkers: 2, concurrencyLimit: 10, launched: 5, maxLaunches: 20, slots: [{ id: 'slot-1', status: 'running', pid: 501 }] }
  }));
  await fs.writeFile(accountStore.paths(second.id).status, JSON.stringify({
    phase: 'client_blocked', lastError: 'client rejected', lastErrorAt: '2026-07-30T12:02:00Z', revision: 9, updatedAt: '2026-07-30T12:02:00Z'
  }));

  const actions = [];
  let failSecondRestart = false;
  const accountSystem = {
    async statuses(ids) { return new Map(ids.map((id) => [id, { ...statuses.get(id) }])); },
    async action(id, action) {
      actions.push(`${id}:${action}`);
      if (id === second.id && action === 'restart' && failSecondRestart) {
        failSecondRestart = false;
        throw Object.assign(new Error('simulated restart failure'), { statusCode: 502 });
      }
    },
    async setEnabled() {},
    async logs() { return ''; }
  };
  const configFile = path.join(root, 'codex-poem.env');
  const original = cloneDefaultConfig();
  await writeConfig(configFile, original);
  let reloads = 0;
  const request = await startServer(t, {
    staticDir: root,
    configFile,
    tasksFile: path.join(root, 'tasks'),
    historyFile: path.join(root, 'legacy-history'),
    statusFile: path.join(root, 'legacy-status'),
    accountStore,
    accountSystem,
    configSystem: {
      async check(file) { assert.equal((await fs.stat(file)).isFile(), true); },
      async reload() { reloads += 1; }
    },
    legacySystem: {
      async status() { throw new Error('legacy status must not be used when accounts exist'); },
      async action() { throw new Error('legacy action must not be used when accounts exist'); },
      async setAutostart() {}
    }
  });

  const statusResponse = await request('/api/status');
  assert.equal(statusResponse.status, 200);
  const statusText = await statusResponse.text();
  assert.doesNotMatch(statusText, /pool-test-secret/u);
  const status = JSON.parse(statusText);
  assert.equal(status.mode, 'account-pool');
  assert.deepEqual(status.pool, {
    accountCount: 2,
    runningCount: 1,
    enabledCount: 2,
    failedCount: 1,
    warningCount: 0,
    activeTui: 2,
    maxActiveTui: 20,
    startsLastMinute: 0,
    maxStartsPerMinute: 60
  });
  assert.equal(status.daemon.phase, 'pool_degraded');
  assert.match(status.lastError, /^账户 B: client rejected$/u);
  assert.equal(status.daemon.recovery.slots[0].accountId, first.id);

  const firstUpdate = structuredClone(original);
  firstUpdate.maxOutputChars += 1;
  let response = await request('/api/config', { method: 'PUT', body: firstUpdate });
  assert.equal(response.status, 200);
  assert.deepEqual(actions, [`${first.id}:restart`]);
  assert.equal((await readConfig(configFile, cloneDefaultConfig())).maxOutputChars, firstUpdate.maxOutputChars);

  statuses.set(second.id, { ...statuses.get(second.id), ActiveState: 'active', SubState: 'running', MainPID: '202' });
  actions.length = 0;
  failSecondRestart = true;
  const rejectedUpdate = structuredClone(firstUpdate);
  rejectedUpdate.maxOutputChars += 1;
  response = await request('/api/config', { method: 'PUT', body: rejectedUpdate });
  assert.equal(response.status, 502);
  const failure = await response.json();
  assert.equal(failure.code, 'CONFIG_APPLY_FAILED_ROLLED_BACK');
  assert.deepEqual(actions, [
    `${first.id}:restart`, `${second.id}:restart`,
    `${first.id}:restart`, `${second.id}:restart`
  ]);
  assert.equal((await readConfig(configFile, cloneDefaultConfig())).maxOutputChars, firstUpdate.maxOutputChars);
  assert.equal(reloads, 3);
});
