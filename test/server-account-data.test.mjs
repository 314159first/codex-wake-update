import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AccountStore } from '../lib/accounts.mjs';
import { AccountHistoryStore } from '../lib/history.mjs';
import { createWebServer } from '../server.mjs';

function fakeAuth() {
  const token = 'test-session-token';
  const csrf = 'test-csrf-token';
  return {
    token,
    csrf,
    async init() {},
    async login() { return { token, csrf, username: 'admin' }; },
    session(value) { return value === token ? { username: 'admin', csrf, expiresAt: Date.now() + 60_000 } : null; },
    logout() {},
    async changePassword() {}
  };
}

async function createAccountStore(root) {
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

function inactiveAccountSystem() {
  return {
    async statuses(ids) {
      return new Map(ids.map((id) => [id, {
        ActiveState: 'inactive', SubState: 'dead', MainPID: '0', Result: 'success',
        LoadState: 'loaded', UnitFileState: 'disabled', enabled: false
      }]));
    },
    async action() {},
    async setEnabled() {},
    async logs() { return ''; }
  };
}

async function startServer(t, options) {
  const auth = fakeAuth();
  const server = createWebServer({ http: true, authManager: auth, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (route, init = {}) => {
    const method = init.method || 'GET';
    const headers = { cookie: `__Host-codex_session=${auth.token}`, ...(init.headers || {}) };
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) headers['x-csrf-token'] = auth.csrf;
    if (init.body && !headers['content-type']) headers['content-type'] = 'application/json';
    return fetch(`${origin}${route}`, { ...init, headers, body: init.body && typeof init.body !== 'string' ? JSON.stringify(init.body) : init.body });
  };
  return { request };
}

test('account data APIs isolate history and logs while supporting edits, trash, download, and clearing', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-server-data-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const accountStore = await createAccountStore(path.join(root, 'accounts'));
  const first = await accountStore.create({ name: '账户 A', baseUrl: 'https://a.example/v1', model: 'gpt-a', apiKey: 'unusual-secret-key-a' });
  const second = await accountStore.create({ name: '账户 B', baseUrl: 'https://b.example/v1', model: 'gpt-b', apiKey: 'unusual-secret-key-b' });
  const firstHistory = new AccountHistoryStore({ accountRoot: accountStore.paths(first.id).root, account: first });
  const secondHistory = new AccountHistoryStore({ accountRoot: accountStore.paths(second.id).root, account: second });
  await Promise.all([firstHistory.init(), secondHistory.init()]);
  const firstRecord = await firstHistory.append({ taskId: 1, taskName: '唐诗', content: '第一条内容' });
  const secondRecord = await firstHistory.append({ taskId: 2, taskName: '歌词', content: '第二条内容' });
  await secondHistory.append({ taskId: 3, taskName: '宋词', content: '第三条内容' });
  await fs.appendFile(accountStore.paths(first.id).runtimeLog, `first started\nunusual-secret-key-a\n`);
  await fs.appendFile(accountStore.paths(second.id).runtimeLog, 'second started\n');

  const { request } = await startServer(t, {
    staticDir: root,
    configFile: path.join(root, 'config'), tasksFile: path.join(root, 'tasks'), historyFile: path.join(root, 'legacy-history'), statusFile: path.join(root, 'status'),
    accountStore, accountSystem: inactiveAccountSystem(),
    statusProvider: async () => ({ ActiveState: 'inactive', SubState: 'dead', MainPID: '0', Result: 'success', enabled: false })
  });

  const detailResponse = await request(`/api/accounts/${first.id}`);
  assert.equal(detailResponse.status, 200);
  const detailText = await detailResponse.text();
  assert.doesNotMatch(detailText, /unusual-secret-key-a/u);
  assert.equal(JSON.parse(detailText).account.id, first.id);

  const globalResponse = await request('/api/history?accountId=all&limit=20');
  const globalHistory = await globalResponse.json();
  assert.equal(globalHistory.total, 3);
  assert.deepEqual(new Set(globalHistory.items.map((item) => item.accountName)), new Set(['账户 A', '账户 B']));
  const accountHistory = await (await request(`/api/accounts/${first.id}/history?limit=20`)).json();
  assert.equal(accountHistory.total, 2);
  assert.ok(accountHistory.items.every((item) => item.accountId === first.id));

  const updatedResponse = await request(`/api/accounts/${first.id}/history/${firstRecord.id}`, {
    method: 'PATCH', body: { taskId: 10, taskName: '编辑后的唐诗', content: '修改后的内容', revision: firstRecord.revision }
  });
  assert.equal(updatedResponse.status, 200);
  assert.equal((await updatedResponse.json()).record.content, '修改后的内容');
  assert.equal((await request(`/api/accounts/${first.id}/history/${firstRecord.id}`, { method: 'DELETE' })).status, 200);
  let trash = await (await request(`/api/accounts/${first.id}/history-trash?limit=20`)).json();
  assert.equal(trash.total, 1);
  assert.equal((await request(`/api/accounts/${first.id}/history/${firstRecord.id}/restore`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await request(`/api/accounts/${first.id}/history/${firstRecord.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await request(`/api/accounts/${first.id}/history/${firstRecord.id}/purge`, { method: 'DELETE' })).status, 200);
  trash = await (await request(`/api/accounts/${first.id}/history-trash?limit=20`)).json();
  assert.equal(trash.total, 0);

  const thirdRecord = await firstHistory.append({ taskId: 4, taskName: '知识', content: '第四条内容' });
  const batchResponse = await request(`/api/accounts/${first.id}/history/batch-delete`, { method: 'POST', body: { ids: [secondRecord.id, thirdRecord.id] } });
  assert.equal(batchResponse.status, 200);
  assert.equal((await batchResponse.json()).removed.length, 2);
  const batchRestoreResponse = await request(`/api/accounts/${first.id}/history/batch-restore`, { method: 'POST', body: { ids: [secondRecord.id, thirdRecord.id] } });
  assert.equal(batchRestoreResponse.status, 200);
  assert.equal((await batchRestoreResponse.json()).restored.length, 2);
  assert.equal((await request(`/api/accounts/${first.id}/history/batch-delete`, { method: 'POST', body: { ids: [secondRecord.id, thirdRecord.id] } })).status, 200);
  const batchPurgeResponse = await request(`/api/accounts/${first.id}/history/batch-purge`, { method: 'DELETE', body: { ids: [secondRecord.id, thirdRecord.id] } });
  assert.equal(batchPurgeResponse.status, 200);
  assert.equal((await batchPurgeResponse.json()).purged.length, 2);
  assert.equal((await (await request(`/api/accounts/${first.id}/history-trash?limit=20`)).json()).total, 0);

  await firstHistory.append({ taskId: 5, taskName: '整批操作目标', content: '账户 A 待处理' });
  await secondHistory.append({ taskId: 6, taskName: '整批操作目标', content: '账户 B 待处理' });
  await firstHistory.append({ taskId: 7, taskName: '应当保留', content: '筛选后仍在历史中' });
  const deleteAllResponse = await request('/api/history/delete-all', { method: 'POST', body: { accountId: 'all', date: '', query: '整批操作目标' } });
  assert.equal(deleteAllResponse.status, 200);
  const deleteAll = await deleteAllResponse.json();
  assert.equal(deleteAll.count, 2);
  assert.deepEqual(deleteAll.failures, []);
  assert.equal((await firstHistory.list({ query: '整批操作目标' })).total, 0);
  assert.equal((await secondHistory.list({ query: '整批操作目标' })).total, 0);

  const restoreAllResponse = await request(`/api/accounts/${first.id}/history/restore-all`, { method: 'POST', body: { date: '', query: '整批操作目标' } });
  assert.equal(restoreAllResponse.status, 200);
  assert.equal((await restoreAllResponse.json()).count, 1);
  assert.equal((await firstHistory.list({ query: '整批操作目标' })).total, 1);
  const accountDeleteAllResponse = await request(`/api/accounts/${first.id}/history/delete-all`, { method: 'POST', body: { date: '', query: '整批操作目标' } });
  assert.equal(accountDeleteAllResponse.status, 200);
  assert.equal((await accountDeleteAllResponse.json()).count, 1);
  const purgeAllResponse = await request(`/api/accounts/${first.id}/history/purge-all`, { method: 'DELETE', body: { date: '', query: '整批操作目标' } });
  assert.equal(purgeAllResponse.status, 200);
  assert.equal((await purgeAllResponse.json()).count, 1);
  assert.equal((await firstHistory.list({ trash: true, query: '整批操作目标' })).total, 0);
  assert.equal((await firstHistory.list({ query: '应当保留' })).total, 1);

  const globalLogs = await (await request('/api/logs?accountId=all&limit=100')).json();
  assert.deepEqual(new Set(globalLogs.items.map((item) => item.accountName)), new Set(['账户 A', '账户 B']));
  assert.doesNotMatch(globalLogs.logs, /unusual-secret-key-a/u);
  const files = await (await request(`/api/accounts/${first.id}/logs/files`)).json();
  assert.equal(files.files[0].id, 'runtime.log');
  const download = await request(`/api/accounts/${first.id}/logs/download?file=runtime.log`);
  assert.match(download.headers.get('content-disposition'), /^attachment;/u);
  assert.doesNotMatch(await download.text(), /unusual-secret-key-a/u);
  const clearResponse = await request(`/api/accounts/${first.id}/logs`, { method: 'DELETE', body: { scope: 'file', fileId: 'runtime.log' } });
  assert.equal(clearResponse.status, 200);
  assert.equal(await fs.readFile(accountStore.paths(first.id).runtimeLog, 'utf8'), '');
});

test('legacy import restores the old scheduler on failure and disables it only after a successful isolated test', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-server-legacy-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const accountStore = await createAccountStore(path.join(root, 'accounts'));
  const configFile = path.join(root, 'config.toml');
  const authFile = path.join(root, 'auth.json');
  const historyFile = path.join(root, 'history.tsv');
  await fs.writeFile(configFile, 'model_provider = "relay"\nmodel = "gpt-test"\n\n[model_providers.relay]\nbase_url = "https://relay.example/v1"\n');
  await fs.writeFile(authFile, '{"OPENAI_API_KEY":"legacy-key-that-must-stay"}\n');
  await fs.writeFile(historyFile, '1\t2026-07-30\t1\t测试\t旧内容\n');
  accountStore.testConnection = async () => ({ ok: true, client: 'codex-tui' });

  let service = { ActiveState: 'active', enabled: true };
  const legacyCalls = [];
  const legacySystem = {
    async status() { return { ...service }; },
    async action(action) { legacyCalls.push(action); service.ActiveState = action === 'stop' ? 'inactive' : 'active'; },
    async setAutostart(enabled) { legacyCalls.push(`autostart:${enabled}`); service.enabled = enabled; }
  };
  let failActivation = true;
  const accountSystem = {
    ...inactiveAccountSystem(),
    async setEnabled(id, enabled) {
      assert.match(id, /^[0-9a-f-]+$/u);
      if (enabled && failActivation) throw Object.assign(new Error('simulated activation failure'), { statusCode: 502 });
    }
  };
  const { request } = await startServer(t, {
    staticDir: root, configFile: path.join(root, 'panel-config'), tasksFile: path.join(root, 'tasks'), historyFile, statusFile: path.join(root, 'status'),
    legacyConfigFile: configFile, legacyAuthFile: authFile, legacyOutputDir: root,
    accountStore, accountSystem, legacySystem,
    statusProvider: async () => ({ ActiveState: 'inactive', enabled: false })
  });

  const previewText = await (await request('/api/legacy-account')).text();
  assert.match(previewText, /"available":true/u);
  assert.doesNotMatch(previewText, /legacy-key-that-must-stay/u);
  const failed = await request('/api/legacy-account/import', { method: 'POST', body: { name: '服务器原账号', activate: true } });
  assert.equal(failed.status, 502);
  assert.deepEqual(legacyCalls, ['stop', 'autostart:false', 'autostart:true', 'start']);
  assert.equal((await accountStore.list()).length, 0);
  assert.equal(await fs.readFile(authFile, 'utf8'), '{"OPENAI_API_KEY":"legacy-key-that-must-stay"}\n');

  failActivation = false;
  legacyCalls.length = 0;
  const succeeded = await request('/api/legacy-account/import', { method: 'POST', body: { name: '服务器原账号', activate: false } });
  assert.equal(succeeded.status, 201);
  const resultText = await succeeded.text();
  assert.doesNotMatch(resultText, /legacy-key-that-must-stay/u);
  assert.equal(JSON.parse(resultText).account.origin, 'legacy-import');
  assert.deepEqual(legacyCalls, ['stop', 'autostart:false']);
  assert.equal((await accountStore.list()).length, 1);
  assert.equal(await fs.readFile(authFile, 'utf8'), '{"OPENAI_API_KEY":"legacy-key-that-must-stay"}\n');
});
