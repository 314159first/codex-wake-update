import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AccountHistoryStore } from '../lib/history.mjs';

test('structured account history migrates TSV and keeps edits, trash, output, and compatibility projection in sync', async (t) => {
  const accountRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-history-'));
  t.after(() => fs.rm(accountRoot, { recursive: true, force: true }));
  const account = {
    id: '11111111-1111-4111-8111-111111111111', name: '账户 A', keyFingerprint: 'abcdef123456',
    baseUrl: 'https://relay.example', model: 'gpt-test', cliVersion: '0.149.0'
  };
  await fs.writeFile(path.join(accountRoot, 'history.tsv'), '1785343302\t2026-07-30\t297\tDNS 知识\t递归查询示例\n');
  const store = new AccountHistoryStore({
    accountRoot, account,
    now: () => new Date('2026-07-30T12:30:00.000Z'),
    randomUUID: () => '22222222-2222-4222-8222-222222222222'
  });
  await store.init();
  const migrated = await store.list();
  assert.equal(migrated.total, 1);
  assert.equal(migrated.items[0].accountName, '账户 A');
  assert.match(migrated.items[0].id, /^legacy-/u);

  const created = await store.append({ taskId: 8, taskName: '孟子一句', content: '见善则迁，有过则改。', generationId: '33333333-3333-4333-8333-333333333333', mode: 'recovery' });
  assert.equal(created.keyFingerprint, 'abcdef123456');
  assert.equal((await store.stats()).todayCount, 2);
  assert.equal((await fs.readFile(path.join(accountRoot, 'history.tsv'), 'utf8')).trim().split('\n').length, 2);

  const updated = await store.update(created.id, { taskId: 9, taskName: '论语一句', content: '过而不改，是谓过矣。' }, { actor: 'admin', expectedRevision: 1 });
  assert.equal(updated.revision, 2);
  assert.equal(updated.edited, true);
  assert.match(await fs.readFile(path.join(accountRoot, 'output', 'codex-daily-2026-07-30.txt'), 'utf8'), /过而不改/u);
  await assert.rejects(store.update(created.id, { taskId: 9, taskName: '论语一句', content: '冲突内容' }, { expectedRevision: 1 }), { apiCode: 'HISTORY_REVISION_CONFLICT' });

  await store.remove(created.id, { actor: 'admin' });
  assert.equal((await store.list()).total, 1);
  assert.equal((await store.list({ trash: true })).total, 1);
  await store.restore(created.id, { actor: 'admin' });
  assert.equal((await store.list()).total, 2);
  assert.equal((await store.list({ trash: true })).total, 0);
  assert.match(await fs.readFile(path.join(accountRoot, 'history', 'audit.jsonl'), 'utf8'), /"action":"restored"/u);
});

test('batch deletion validates every id before writing and expired trash is purged', async (t) => {
  const accountRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-history-batch-'));
  t.after(() => fs.rm(accountRoot, { recursive: true, force: true }));
  const account = {
    id: '33333333-3333-4333-8333-333333333333', name: '账户 B', keyFingerprint: '123456abcdef',
    baseUrl: 'https://relay.example', model: 'gpt-test', cliVersion: '0.149.0'
  };
  let now = new Date('2026-06-01T00:00:00.000Z');
  let sequence = 0;
  const ids = ['44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555'];
  const store = new AccountHistoryStore({ accountRoot, account, now: () => now, randomUUID: () => ids[sequence++] });
  await store.init();
  const first = await store.append({ taskId: 1, taskName: '任务一', content: '内容一' });
  const second = await store.append({ taskId: 2, taskName: '任务二', content: '内容二' });
  await assert.rejects(store.removeMany([first.id, 'missing-record-id'], { actor: 'admin' }), { apiCode: 'HISTORY_NOT_FOUND' });
  assert.equal((await store.list()).total, 2);
  const removed = await store.removeMany([first.id, second.id], { actor: 'admin' });
  assert.equal(removed.length, 2);
  assert.equal((await store.list({ trash: true })).total, 2);
  now = new Date('2026-07-02T00:00:01.000Z');
  assert.equal((await store.list({ trash: true })).total, 0);
  assert.match(await fs.readFile(path.join(accountRoot, 'history', 'audit.jsonl'), 'utf8'), /"action":"trash-expired"/u);
});

test('batch restore and purge validate all selected records across multiple dates', async (t) => {
  const accountRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-history-batch-restore-'));
  t.after(() => fs.rm(accountRoot, { recursive: true, force: true }));
  const account = {
    id: '66666666-6666-4666-8666-666666666666', name: '账户 C', keyFingerprint: 'abcdef654321',
    baseUrl: 'https://relay.example', model: 'gpt-test', cliVersion: '0.149.0'
  };
  const ids = ['77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888'];
  let sequence = 0;
  const store = new AccountHistoryStore({
    accountRoot, account,
    now: () => new Date('2026-06-03T00:00:00.000Z'),
    randomUUID: () => ids[sequence++]
  });
  await store.init();
  const first = await store.append({ taskId: 1, taskName: '任务一', content: '第一天内容', createdAt: '2026-06-01T00:00:00.000Z' });
  const second = await store.append({ taskId: 2, taskName: '任务二', content: '第二天内容', createdAt: '2026-06-02T00:00:00.000Z' });
  await store.removeMany([first.id, second.id], { actor: 'admin' });

  await assert.rejects(store.restoreMany([first.id, 'missing-record-id'], { actor: 'admin' }), { apiCode: 'HISTORY_NOT_FOUND' });
  assert.equal((await store.list()).total, 0);
  assert.equal((await store.list({ trash: true })).total, 2);

  const restored = await store.restoreMany([first.id, second.id], { actor: 'admin' });
  assert.equal(restored.length, 2);
  assert.ok(restored.every((record) => record.revision === 2 && !Object.hasOwn(record, 'deletedAt')));
  assert.equal((await store.list()).total, 2);
  assert.equal((await store.list({ trash: true })).total, 0);
  assert.match(await fs.readFile(path.join(accountRoot, 'history.tsv'), 'utf8'), /第一天内容/u);
  assert.match(await fs.readFile(path.join(accountRoot, 'output', 'codex-daily-2026-06-01.txt'), 'utf8'), /第一天内容/u);
  assert.match(await fs.readFile(path.join(accountRoot, 'output', 'codex-daily-2026-06-02.txt'), 'utf8'), /第二天内容/u);

  await store.removeMany([first.id, second.id], { actor: 'admin' });
  await assert.rejects(store.purgeMany([first.id, 'missing-record-id'], { actor: 'admin' }), { apiCode: 'HISTORY_NOT_FOUND' });
  assert.equal((await store.list({ trash: true })).total, 2);
  const purged = await store.purgeMany([first.id, second.id], { actor: 'admin' });
  assert.deepEqual(purged, [{ id: first.id }, { id: second.id }]);
  assert.equal((await store.list({ trash: true })).total, 0);
  const audit = await fs.readFile(path.join(accountRoot, 'history', 'audit.jsonl'), 'utf8');
  assert.match(audit, /"action":"batch-restored"/u);
  assert.match(audit, /"action":"batch-purged"/u);
});

test('batch restore detects an active ID conflict before changing the trash', async (t) => {
  const accountRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-history-batch-conflict-'));
  t.after(() => fs.rm(accountRoot, { recursive: true, force: true }));
  const account = {
    id: '99999999-9999-4999-8999-999999999999', name: '账户 D', keyFingerprint: 'abcdef987654',
    baseUrl: 'https://relay.example', model: 'gpt-test', cliVersion: '0.149.0'
  };
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const store = new AccountHistoryStore({ accountRoot, account, randomUUID: () => id });
  await store.init();
  const record = await store.append({ taskId: 1, taskName: '冲突任务', content: '冲突内容' });
  await store.remove(record.id, { actor: 'admin' });
  const trashFile = path.join(accountRoot, 'history', 'trash', `${record.date}.jsonl`);
  const activeFile = path.join(accountRoot, 'history', 'records', `${record.date}.jsonl`);
  const [trashed] = (await fs.readFile(trashFile, 'utf8')).trim().split('\n').map(JSON.parse);
  await fs.writeFile(activeFile, `${JSON.stringify({ ...trashed, deletedAt: undefined, deletedBy: undefined })}\n`);

  await assert.rejects(store.restoreMany([record.id], { actor: 'admin' }), { apiCode: 'HISTORY_ALREADY_EXISTS' });
  assert.equal((await store.list({ trash: true })).total, 1);
  assert.equal((await store.list()).total, 1);
});
