import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

async function runDaemon(configFile, env = {}) {
  const daemon = path.resolve('bin/codex_poem_daemon.sh');
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [daemon], { env: { ...process.env, CONFIG_FILE: configFile, ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stderr }));
  });
}

test('account daemon exposes terminal auth status while the legacy daemon still exits cleanly', async (t) => {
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
  const account = await runDaemon(configFile, { CODEX_ACCOUNT_ID: '11111111-1111-4111-8111-111111111111' });
  assert.equal(account.code, 78, account.stderr);
  const legacy = await runDaemon(configFile);
  assert.equal(legacy.code, 0, legacy.stderr);
});
