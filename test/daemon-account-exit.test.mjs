import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

async function startDaemon(configFile, env = {}) {
  const daemon = path.resolve('bin/codex_poem_daemon.sh');
  const child = spawn('bash', [daemon], { env: { ...process.env, CONFIG_FILE: configFile, ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  return { child, get stderr() { return stderr; } };
}

async function waitForStatus(file, predicate = () => true, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = JSON.parse(await fs.readFile(file, 'utf8'));
      if (value.phase && predicate(value)) return value;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('timed out waiting for daemon status');
}

test('authentication errors keep both account and legacy daemons alive until manually stopped', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-daemon-account-exit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const fakeRunner = path.join(dir, 'fake-runner.sh');
  const taskFile = path.join(dir, 'tasks.txt');
  const historyFile = path.join(dir, 'history.tsv');
  const configFile = path.join(dir, 'config.env');
  await fs.writeFile(fakeRunner, '#!/bin/sh\nprintf "INVALID_API_KEY\\n" >&2\nexit 78\n', { mode: 0o755 });
  await fs.writeFile(taskFile, '1|test|test hint\n');
  await fs.writeFile(configFile, `CODEX_BIN=/bin/true
NODE_BIN=/bin/bash
RECOVERY_HELPER=${path.resolve('bin/codex_recovery_pool.mjs')}
TUI_RUNNER=${fakeRunner}
RECOVERY_STATE_FILE=${path.join(dir, 'recovery.json')}
CODEX_TUI_WORK_DIR=${path.join(dir, 'tui')}
CODEX_SESSIONS_DIR=${path.join(dir, 'sessions')}
POEM_FILE=
POEM_DIR=${dir}
POEM_FILE_PREFIX=result
LOCK_FILE=${path.join(dir, 'daemon.lock')}
TASK_FILE=${taskFile}
HISTORY_FILE=${historyFile}
STATUS_FILE=${path.join(dir, 'status.json')}
ALLOWED_WINDOWS=00:00-24:00
MIN_WAIT_SECONDS=60
MAX_WAIT_SECONDS=60
START_JITTER_MAX_SECONDS=0
ERROR_WAIT_SECONDS=1
MAX_GENERATION_ATTEMPTS=1
CODEX_TIMEOUT_SECONDS=5
RECENT_DEDUP_COUNT=10
MAX_OUTPUT_CHARS=80
RECOVERY_ENABLED=0
RECOVERY_CONCURRENCY=1
RECOVERY_MAX_LAUNCHES=1
RECOVERY_MAX_SECONDS=30
RECOVERY_PAUSE_MIN_SECONDS=1
RECOVERY_PAUSE_MAX_SECONDS=1
RATE_LIMIT_PAUSE_MIN_SECONDS=1
RATE_LIMIT_PAUSE_MAX_SECONDS=1
WORKER_STAGGER_MIN_SECONDS=0
WORKER_STAGGER_MAX_SECONDS=0
MAX_WORKER_STARTS_PER_MINUTE=1
RECOVERY_TASK_MODE=distinct
AVOID_TODAY_SUCCESSFUL_TASKS=0
NETWORK_ERROR_ACTION=refill
TIMEOUT_ERROR_ACTION=refill
SERVER_ERROR_ACTION=refill
INVALID_CONTENT_ACTION=refill
DUPLICATE_CONTENT_ACTION=refill
UNKNOWN_ERROR_ACTION=pause
`);
  const statusFile = path.join(dir, 'status.json');
  const account = await startDaemon(configFile, {
    CODEX_ACCOUNT_ID: '11111111-1111-4111-8111-111111111111',
    AUTH_ERROR_PAUSE_ENABLED: '1',
    AUTH_ERROR_PAUSE_SECONDS: '1'
  });
  await waitForStatus(statusFile, (value) => value.phase === 'error_pause');
  account.child.kill('SIGTERM');
  const accountExit = await new Promise((resolve) => account.child.once('close', resolve));
  assert.equal(accountExit, 0, account.stderr);

  const legacy = await startDaemon(configFile, {
    AUTH_ERROR_PAUSE_ENABLED: '0',
    AUTH_ERROR_PAUSE_SECONDS: '0'
  });
  await waitForStatus(statusFile, (value) => value.phase === 'retrying');
  legacy.child.kill('SIGTERM');
  const legacyExit = await new Promise((resolve) => legacy.child.once('close', resolve));
  assert.equal(legacyExit, 0, legacy.stderr);
});
