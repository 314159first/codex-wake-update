import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

async function waitFor(check, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('timed out waiting for daemon output');
}

test('daemon commits one TUI winner and finalizes its recovery generation', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-daemon-recovery-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const fakeCodex = path.join(dir, 'fake-codex.mjs');
  const marker = path.join(dir, 'first-call');
  const taskFile = path.join(dir, 'tasks.txt');
  const historyFile = path.join(dir, 'history.tsv');
  const statusFile = path.join(dir, 'status.json');
  const stateFile = path.join(dir, 'recovery.json');
  const sessionsRoot = path.join(dir, 'sessions');
  const tuiWorkRoot = path.join(dir, 'tui');
  const configFile = path.join(dir, 'config.env');
  const lockFile = path.join(dir, 'daemon.lock');
  const daemon = path.resolve('bin/codex_poem_daemon.sh');
  const helper = path.resolve('bin/codex_recovery_pool.mjs');
  const tuiRunner = path.resolve('bin/codex_tui_runner.mjs');

  await fs.writeFile(fakeCodex, `#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const root = process.env.FAKE_SESSIONS;
function files(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
}
function sessionFile(id) { return files(root).find((file) => file.includes(id) && file.endsWith('.jsonl')); }
if (args[0] === 'delete') {
  const file = sessionFile(args.at(-1));
  if (file) fs.rmSync(file, { force: true });
  process.exit(0);
}
const resume = args[0] === 'resume';
const cwd = args[args.indexOf('-C') + 1];
const prompt = args.at(-1);
const taskId = /任务编号：(\\d+)/u.exec(prompt)?.[1] || '0';
let id;
let file;
if (resume) {
  id = args.find((value) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/iu.test(value));
  file = sessionFile(id);
} else {
  id = crypto.randomUUID();
  const folder = path.join(root, '2026', '07', '27');
  fs.mkdirSync(folder, { recursive: true });
  file = path.join(folder, 'rollout-daemon-' + id + '.jsonl');
  fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id, cwd, originator: 'codex-tui', cli_version: 'fake' } }) + '\\n');
}
let message = 'daemon winner ' + taskId;
if (!resume) {
  try { fs.openSync(process.env.FAKE_MARKER, 'wx'); message = 'unexpected status 503 Service Unavailable'; } catch {}
}
setTimeout(() => fs.appendFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: message } }) + '\\n'), 30);
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  await fs.writeFile(taskFile, '1|task one|first hint\n2|task two|second hint\n3|task three|third hint\n');
  await fs.mkdir(sessionsRoot, { recursive: true });
  await fs.writeFile(configFile, `CODEX_BIN=${fakeCodex}
NODE_BIN=${process.execPath}
RECOVERY_HELPER=${helper}
TUI_RUNNER=${tuiRunner}
RECOVERY_STATE_FILE=${stateFile}
CODEX_TUI_WORK_DIR=${tuiWorkRoot}
CODEX_SESSIONS_DIR=${sessionsRoot}
POEM_FILE=
POEM_DIR=${dir}
POEM_FILE_PREFIX=result
LOCK_FILE=${lockFile}
TASK_FILE=${taskFile}
HISTORY_FILE=${historyFile}
STATUS_FILE=${statusFile}
ALLOWED_WINDOWS=00:00-24:00
MIN_WAIT_SECONDS=60
MAX_WAIT_SECONDS=60
START_JITTER_MAX_SECONDS=0
ERROR_WAIT_SECONDS=10
MAX_GENERATION_ATTEMPTS=3
CODEX_TIMEOUT_SECONDS=5
RECENT_DEDUP_COUNT=100
MAX_OUTPUT_CHARS=80
RECOVERY_ENABLED=1
RECOVERY_CONCURRENCY=2
RECOVERY_MAX_LAUNCHES=6
RECOVERY_MAX_SECONDS=30
RECOVERY_PAUSE_MIN_SECONDS=1
RECOVERY_PAUSE_MAX_SECONDS=1
RATE_LIMIT_PAUSE_MIN_SECONDS=1
RATE_LIMIT_PAUSE_MAX_SECONDS=1
WORKER_STAGGER_MIN_SECONDS=0
WORKER_STAGGER_MAX_SECONDS=0
MAX_WORKER_STARTS_PER_MINUTE=10
RECOVERY_TASK_MODE=distinct
AVOID_TODAY_SUCCESSFUL_TASKS=0
NETWORK_ERROR_ACTION=refill
TIMEOUT_ERROR_ACTION=refill
SERVER_ERROR_ACTION=refill
INVALID_CONTENT_ACTION=refill
DUPLICATE_CONTENT_ACTION=refill
UNKNOWN_ERROR_ACTION=pause
`);

  let stderr = '';
  const child = spawn('bash', [daemon], {
    detached: true,
    env: { ...process.env, CONFIG_FILE: configFile, FAKE_MARKER: marker, FAKE_SESSIONS: sessionsRoot },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });

  const history = await waitFor(async () => {
    const value = await fs.readFile(historyFile, 'utf8').catch(() => '');
    const stateExists = await fs.access(stateFile).then(() => true, () => false);
    const status = await fs.readFile(statusFile, 'utf8').then(JSON.parse, () => null);
    return value.trim() && !stateExists && status?.recovery === null ? value : null;
  }, 20000);
  process.kill(-child.pid, 'SIGTERM');
  await new Promise((resolve) => child.once('close', resolve));

  const lines = history.trim().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\ttask (one|two|three)\tdaemon winner [1-3]$/u);
  assert.match(stderr, /generated by recovery winner/u);
  const status = JSON.parse(await fs.readFile(statusFile, 'utf8'));
  assert.equal(status.phase, 'stopped');
  assert.equal(status.recovery, null);
});
