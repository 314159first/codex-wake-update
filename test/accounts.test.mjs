import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AccountStore, DEFAULT_ACCOUNT_SETTINGS, accountPaths, parseLegacyCodexConfig, renderCodexConfig, validateAccountSettings } from '../lib/accounts.mjs';

const IDS = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222'
];

async function createStore(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-wake-accounts-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let idIndex = 0;
  const store = new AccountStore({
    root: path.join(root, 'accounts'),
    codexBin: '/bin/true',
    randomUUID: () => IDS[idIndex++],
    versionProvider: async () => '0.149.0-test',
    loginRunner: async ({ codexHome, apiKey }) => {
      await fs.mkdir(codexHome, { recursive: true });
      await fs.writeFile(path.join(codexHome, 'auth.json'), `${JSON.stringify({ OPENAI_API_KEY: apiKey })}\n`, { mode: 0o600 });
    }
  });
  await store.init();
  return store;
}

test('accounts use separate UUID homes and never expose API keys', async (t) => {
  const store = await createStore(t);
  const first = await store.create({ name: '中转站 A', baseUrl: 'https://relay-a.example/v1', model: 'gpt-5.6-sol', apiKey: 'secret-key-a' });
  const second = await store.create({ name: '中转站 B', baseUrl: 'https://relay-b.example/v1/', model: 'gpt-5.5', apiKey: 'secret-key-b' });
  assert.equal(first.id, IDS[0]);
  assert.equal(second.id, IDS[1]);
  assert.notEqual(first.keyFingerprint, second.keyFingerprint);
  assert.equal('apiKey' in first, false);
  assert.equal(first.baseUrl, 'https://relay-a.example/v1');
  const firstPaths = accountPaths(store.root, first.id);
  const secondPaths = accountPaths(store.root, second.id);
  assert.notEqual(firstPaths.codexHome, secondPaths.codexHome);
  const firstMetadata = await fs.readFile(firstPaths.metadata, 'utf8');
  const firstConfig = await fs.readFile(firstPaths.codexConfig, 'utf8');
  assert.doesNotMatch(firstMetadata, /secret-key-a/u);
  assert.doesNotMatch(firstConfig, /secret-key-a/u);
  assert.deepEqual(JSON.parse(await fs.readFile(firstPaths.codexAuth, 'utf8')), { OPENAI_API_KEY: 'secret-key-a' });
  assert.deepEqual(JSON.parse(await fs.readFile(secondPaths.codexAuth, 'utf8')), { OPENAI_API_KEY: 'secret-key-b' });
  assert.equal((await store.list()).length, 2);
});

test('key replacement and provider updates invalidate only the selected account runtime', async (t) => {
  const store = await createStore(t);
  const first = await store.create({ name: 'A', baseUrl: 'https://a.example/v1', model: 'gpt-a', apiKey: 'old-secret-a' });
  const second = await store.create({ name: 'B', baseUrl: 'https://b.example/v1', model: 'gpt-b', apiKey: 'secret-bbb' });
  const firstPaths = store.paths(first.id);
  const secondPaths = store.paths(second.id);
  await fs.writeFile(firstPaths.recovery, '{}\n');
  await fs.writeFile(firstPaths.status, '{}\n');
  await fs.writeFile(path.join(firstPaths.sessions, 'old.jsonl'), '{}\n');
  await fs.writeFile(path.join(secondPaths.sessions, 'keep.jsonl'), '{}\n');
  const changed = await store.replaceKey(first.id, 'new-secret-a');
  assert.notEqual(changed.keyFingerprint, first.keyFingerprint);
  assert.deepEqual(JSON.parse(await fs.readFile(firstPaths.codexAuth, 'utf8')), { OPENAI_API_KEY: 'new-secret-a' });
  await assert.rejects(fs.access(firstPaths.recovery));
  await assert.rejects(fs.access(firstPaths.status));
  await assert.rejects(fs.access(path.join(firstPaths.sessions, 'old.jsonl')));
  await fs.access(path.join(secondPaths.sessions, 'keep.jsonl'));
  const updated = await store.update(first.id, { name: 'A2', baseUrl: 'https://a2.example/responses', model: 'gpt-a2' });
  assert.equal(updated.name, 'A2');
  assert.match(await fs.readFile(firstPaths.codexConfig, 'utf8'), /base_url = "https:\/\/a2\.example\/responses"/u);
});

test('account config and global limits use strict validated formats', () => {
  const config = renderCodexConfig({ name: 'Relay', baseUrl: 'https://relay.example/v1', model: 'gpt-5.6-sol' });
  assert.match(config, /^model_provider = "codex_wake"$/mu);
  assert.match(config, /^wire_api = "responses"$/mu);
  assert.match(config, /^requires_openai_auth = true$/mu);
  assert.deepEqual(validateAccountSettings(DEFAULT_ACCOUNT_SETTINGS), DEFAULT_ACCOUNT_SETTINGS);
  assert.throws(() => validateAccountSettings({ ...DEFAULT_ACCOUNT_SETTINGS, extra: 1 }));
  assert.throws(() => validateAccountSettings({ ...DEFAULT_ACCOUNT_SETTINGS, globalMaxActiveTui: 0 }));
});

test('account removal is recoverable because it archives the complete account directory', async (t) => {
  const store = await createStore(t);
  const account = await store.create({ name: 'Archive', baseUrl: 'https://archive.example/v1', model: 'gpt-test', apiKey: 'archive-key' });
  const result = await store.archive(account.id);
  await assert.rejects(store.get(account.id), { apiCode: 'ACCOUNT_NOT_FOUND' });
  assert.match(result.archivedAt, new RegExp(account.id, 'u'));
  await fs.access(path.join(result.archivedAt, 'codex-home', 'auth.json'));
});

test('successful real TUI test records the currently pinned CLI version', async (t) => {
  const store = await createStore(t);
  const account = await store.create({ name: 'Upgrade', baseUrl: 'https://upgrade.example/v1', model: 'gpt-test', apiKey: 'upgrade-key' });
  const paths = store.paths(account.id);
  const metadata = JSON.parse(await fs.readFile(paths.metadata, 'utf8'));
  metadata.cliVersion = '0.148.0';
  await fs.writeFile(paths.metadata, `${JSON.stringify(metadata, null, 2)}\n`);

  const fakeNode = path.join(path.dirname(store.root), 'fake-node.sh');
  await fs.writeFile(fakeNode, '#!/bin/sh\ncat >/dev/null\nprintf "OK\\n"\n', { mode: 0o755 });
  const result = await store.testConnection(account.id, { nodeBin: fakeNode, tuiRunner: '/ignored', timeoutSeconds: 1 });
  assert.deepEqual(result, { ok: true, client: 'codex-tui', cliVersion: '0.149.0-test' });
  assert.equal((await store.get(account.id)).cliVersion, '0.149.0-test');
});

test('account metadata versions can be synchronized after a pinned CLI upgrade', async (t) => {
  const store = await createStore(t);
  const account = await store.create({ name: 'Startup sync', baseUrl: 'https://sync.example/v1', model: 'gpt-test', apiKey: 'sync-key' });
  const paths = store.paths(account.id);
  const metadata = JSON.parse(await fs.readFile(paths.metadata, 'utf8'));
  metadata.cliVersion = '0.148.0';
  await fs.writeFile(paths.metadata, `${JSON.stringify(metadata, null, 2)}\n`);

  assert.deepEqual(await store.syncCliVersions(), { available: true, version: '0.149.0-test', updated: 1 });
  assert.equal((await store.get(account.id)).cliVersion, '0.149.0-test');
  assert.deepEqual(await store.syncCliVersions(), { available: true, version: '0.149.0-test', updated: 0 });
});

test('legacy interactive identity is copied into an isolated account without changing the source files', async (t) => {
  const store = await createStore(t);
  const source = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-legacy-'));
  t.after(() => fs.rm(source, { recursive: true, force: true }));
  const configFile = path.join(source, 'config.toml');
  const authFile = path.join(source, 'auth.json');
  const historyFile = path.join(source, 'history.tsv');
  await fs.writeFile(configFile, 'model_provider = "custom"\nmodel = "gpt-test"\n\n[model_providers.custom]\nname = "Relay"\nbase_url = "https://relay.example"\n');
  await fs.writeFile(authFile, '{"OPENAI_API_KEY":"legacy-secret-key"}\n');
  await fs.writeFile(historyFile, '1\t2026-07-30\t1\t测试\t内容\n');
  await fs.writeFile(path.join(source, 'codex-daily-2026-07-30.txt'), '历史每日输出\n');
  const parsed = parseLegacyCodexConfig(await fs.readFile(configFile, 'utf8'));
  assert.deepEqual(parsed, { name: 'Relay', baseUrl: 'https://relay.example', model: 'gpt-test' });
  const account = await store.importLegacy({ configFile, authFile, historyFile, outputDir: source });
  assert.equal(account.origin, 'legacy-import');
  assert.equal((await store.inspectLegacy({ configFile, authFile })).importedAccountId, account.id);
  assert.deepEqual(JSON.parse(await fs.readFile(authFile, 'utf8')), { OPENAI_API_KEY: 'legacy-secret-key' });
  assert.equal(await fs.readFile(store.paths(account.id).history, 'utf8'), '1\t2026-07-30\t1\t测试\t内容\n');
  const metadata = JSON.parse(await fs.readFile(store.paths(account.id).metadata, 'utf8'));
  await fs.access(path.join(metadata.migrationBackup, 'auth.json'));
  assert.equal(await fs.readFile(path.join(metadata.migrationBackup, 'output', 'codex-daily-2026-07-30.txt'), 'utf8'), '历史每日输出\n');
});
