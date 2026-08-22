import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function run(file, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('minimal installed runtime can append structured account history', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-runtime-package-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const runtime = path.join(temp, 'runtime');
  const accountRoot = path.join(temp, 'account');
  await Promise.all([fs.mkdir(path.join(runtime, 'bin'), { recursive: true }), fs.mkdir(path.join(runtime, 'lib'), { recursive: true }), fs.mkdir(accountRoot, { recursive: true })]);
  await Promise.all([
    fs.copyFile(path.join(ROOT, 'bin', 'codex_history_store.mjs'), path.join(runtime, 'bin', 'codex_history_store.mjs')),
    ...['history.mjs', 'storage.mjs', 'validation.mjs'].map((name) => fs.copyFile(path.join(ROOT, 'lib', name), path.join(runtime, 'lib', name)))
  ]);
  const account = {
    id: '11111111-1111-4111-8111-111111111111', name: 'Runtime', baseUrl: 'https://relay.example',
    model: 'gpt-test', keyFingerprint: 'abcdef123456', cliVersion: '0.149.0'
  };
  await fs.writeFile(path.join(accountRoot, 'account.json'), `${JSON.stringify(account)}\n`);
  const result = await run(process.execPath, [path.join(runtime, 'bin', 'codex_history_store.mjs'), 'append', '7', '运行时测试', '写入成功', 'generation-test', 'recovery'], {
    ...process.env, CODEX_ACCOUNT_ROOT: accountRoot, CODEX_ACCOUNT_ID: account.id
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(await fs.readFile(path.join(accountRoot, 'history.tsv'), 'utf8'), /运行时测试\t写入成功/u);
  const recordFiles = await fs.readdir(path.join(accountRoot, 'history', 'records'));
  assert.equal(recordFiles.length, 1);
  assert.match(await fs.readFile(path.join(accountRoot, 'history', 'records', recordFiles[0]), 'utf8'), /"generationId":"generation-test"/u);
  assert.match(await fs.readFile(path.join(accountRoot, 'output', `codex-daily-${recordFiles[0].replace(/\.jsonl$/u, '')}.txt`), 'utf8'), /写入成功/u);
});
