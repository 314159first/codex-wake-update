import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

test('account wrapper exports isolated paths without using the interactive Codex home', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-account-wrapper-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const id = '11111111-1111-4111-8111-111111111111';
  const root = path.join(dir, 'accounts');
  const accountRoot = path.join(root, id);
  const codexHome = path.join(accountRoot, 'codex-home');
  const fakeDaemon = path.join(dir, 'fake-daemon.sh');
  const sharedConfig = path.join(dir, 'shared.env');
  const taskFile = path.join(dir, 'tasks.txt');
  await fs.mkdir(codexHome, { recursive: true });
  await fs.writeFile(path.join(accountRoot, 'account.json'), '{}\n');
  await fs.writeFile(path.join(codexHome, 'config.toml'), 'model = "test"\n');
  await fs.writeFile(path.join(codexHome, 'auth.json'), '{}\n');
  await fs.writeFile(sharedConfig, '# test\n');
  await fs.writeFile(taskFile, '1|test|test\n');
  await fs.writeFile(fakeDaemon, '#!/bin/sh\nprintf "%s\\n" "$CODEX_HOME" "$CODEX_SESSIONS_DIR" "$RECOVERY_STATE_FILE" "$HISTORY_FILE" "$CODEX_BIN" "$CONFIG_FILE" "$TASK_FILE" "$CODEX_ACCOUNT_ID" "$1"\n', { mode: 0o755 });
  const wrapper = path.resolve('bin/codex_wake_account.sh');
  const output = await new Promise((resolve, reject) => {
    const child = spawn('bash', [wrapper, id, '--check-config'], {
      env: {
        ...process.env,
        CODEX_ACCOUNTS_ROOT: root,
        CODEX_WAKE_DAEMON: fakeDaemon,
        CODEX_WAKE_CODEX_BIN: '/opt/codex-wake/cli/0.170.0/codex',
        CODEX_SHARED_CONFIG_FILE: sharedConfig,
        CODEX_SHARED_TASK_FILE: taskFile
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr || `wrapper exited ${code}`)));
  });
  const lines = output.trim().split('\n');
  assert.equal(lines[0], codexHome);
  assert.equal(lines[1], path.join(codexHome, 'sessions'));
  assert.equal(lines[2], path.join(accountRoot, 'recovery.json'));
  assert.equal(lines[3], path.join(accountRoot, 'history.tsv'));
  assert.equal(lines[4], '/opt/codex-wake/cli/0.170.0/codex');
  assert.equal(lines[5], sharedConfig);
  assert.equal(lines[6], taskFile);
  assert.equal(lines[7], id);
  assert.equal(lines[8], '--check-config');
  assert.doesNotMatch(output, /\/root\/\.codex/u);
});
