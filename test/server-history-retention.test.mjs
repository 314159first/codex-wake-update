import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AccountHistoryStore, historyPaths } from '../lib/history.mjs';
import { HISTORY_TRASH_RETENTION_INTERVAL_MS, createHistoryTrashRetention, createWebServer } from '../server.mjs';

function fakeAuth() {
  return { async init() {}, session() { return null; } };
}

test('history trash retention schedules daily scans, isolates account failures, and releases its timer', async () => {
  let callback;
  let interval;
  let cleared = null;
  let unrefed = false;
  let attempts = 0;
  const timer = { unref() { unrefed = true; } };
  const retention = createHistoryTrashRetention({
    accountStore: { async list() { return [{ id: 'account-one' }, { id: 'account-two' }]; } },
    historyStoreFactory(account) {
      return {
        async pruneExpiredTrash() {
          attempts += 1;
          if (account.id === 'account-one') throw new Error('simulated history failure');
          return ['removed-record'];
        }
      };
    },
    logger: { error() {}, info() {} },
    timerApi: {
      setInterval(next, milliseconds) { callback = next; interval = milliseconds; return timer; },
      clearInterval(handle) { cleared = handle; }
    }
  });

  const initial = await retention.start();
  assert.equal(interval, HISTORY_TRASH_RETENTION_INTERVAL_MS);
  assert.equal(unrefed, true);
  assert.deepEqual(initial, {
    accounts: 2,
    purged: 1,
    failures: [{ accountId: 'account-one', error: 'simulated history failure' }]
  });
  assert.equal(attempts, 2);

  callback();
  await retention.waitForIdle();
  assert.equal(attempts, 4);
  retention.stop();
  assert.equal(cleared, timer);
  assert.equal(retention.active, false);
});

test('web server removes expired trash immediately after it begins listening', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-history-retention-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const account = {
    id: '77777777-7777-4777-8777-777777777777',
    name: '保留期测试账户',
    keyFingerprint: '123456abcdef',
    baseUrl: 'https://relay.example',
    model: 'gpt-test',
    cliVersion: '0.149.0'
  };
  const accountRoot = path.join(root, account.id);
  const oldNow = new Date('2026-01-01T00:00:00.000Z');
  const history = new AccountHistoryStore({ accountRoot, account, now: () => oldNow });
  await history.init();
  const record = await history.append({ taskId: 1, taskName: '过期回收站测试', content: '这条记录应由后台任务清理。' });
  await history.remove(record.id, { actor: 'tester' });

  const accountStore = {
    async init() {},
    async syncCliVersions() {},
    async list() { return [account]; },
    paths(id) {
      assert.equal(id, account.id);
      return { root: accountRoot };
    }
  };
  const server = createWebServer({
    http: true,
    authManager: fakeAuth(),
    staticDir: root,
    accountStore,
    historyRetention: true
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await server.historyTrashRetention.waitForIdle();

  const paths = historyPaths(accountRoot);
  assert.equal((await fs.readFile(path.join(paths.trash, '2026-01-01.jsonl'), 'utf8')).trim(), '');
  const audit = await fs.readFile(paths.audit, 'utf8');
  assert.match(audit, /"action":"trash-expired"/u);
  assert.match(audit, /"actor":"retention-policy"/u);
});
