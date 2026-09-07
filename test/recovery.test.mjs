import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import {
  RecoveryStateStore,
  classifyFailure,
  cleanContent,
  isValidContent,
  runRecoverySession
} from '../bin/codex_recovery_pool.mjs';

const execFileAsync = promisify(execFile);

function execWithInput(file, args, { env, input, timeout = 10000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('child process timed out')); }, timeout);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }); });
    child.stdin.end(input);
  });
}

function baseConfig(overrides = {}) {
  const defaults = {
    concurrency: 3,
    maxLaunches: 20,
    maxSeconds: 2,
    pauseMinSeconds: 1,
    pauseMaxSeconds: 1,
    staggerMinSeconds: 0,
    staggerMaxSeconds: 0,
    maxStartsPerMinute: 100,
    taskMode: 'distinct',
    avoidTodaySuccessfulTasks: false,
    maxOutputChars: 80,
    recentDedupCount: 100,
    rateLimitPauseMinSeconds: 1,
    rateLimitPauseMaxSeconds: 1,
    pauseEnabled: {
      network: false, timeout: false, server: false, invalid_content: false, duplicate: false,
      unknown: false, rate_limit: false, client_forbidden: false, auth: false, local: false
    },
    pauseSeconds: {
      network: 0, timeout: 0, server: 0, invalid_content: 0, duplicate: 0,
      unknown: 0, rate_limit: 0, client_forbidden: 0, auth: 0, local: 0
    },
    ...overrides,
    actions: { ...{
      network: 'refill', timeout: 'refill', server: 'refill',
      invalid_content: 'refill', duplicate: 'refill', unknown: 'refill',
      rate_limit: 'refill', client_forbidden: 'refill', auth: 'refill', local: 'refill'
    }, ...(overrides.actions || {}) }
  };
  return defaults;
}

function tasks(count = 8) {
  return Array.from({ length: count }, (_, index) => ({ id: index + 1, name: `task-${index + 1}`, hint: `hint-${index + 1}` }));
}

function delayedResult(result, delayMs, signal, counters = null) {
  if (counters) {
    counters.active += 1;
    counters.maxActive = Math.max(counters.maxActive, counters.active);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (counters) counters.active -= 1;
      resolve(value);
    };
    const timer = setTimeout(() => finish(result), delayMs);
    const abort = () => {
      if (counters) counters.canceled += 1;
      finish({ status: 'error', category: 'cancelled' });
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

test('one probe latches into fixed distinct slots and the first winner cancels peers', async () => {
  const calls = [];
  const perSlot = new Map();
  const taskBySlot = new Map();
  const sessionBySlot = new Map();
  const counters = { active: 0, maxActive: 0, canceled: 0 };
  const runner = (task, options) => {
    const count = (perSlot.get(options.slotId) || 0) + 1;
    perSlot.set(options.slotId, count);
    calls.push({ slot: options.slotId, task: task.id, sessionId: options.sessionId });
    if (taskBySlot.has(options.slotId)) assert.equal(task.id, taskBySlot.get(options.slotId));
    else taskBySlot.set(options.slotId, task.id);
    const assignedSession = sessionBySlot.get(options.slotId) || `00000000-0000-4000-8000-${String(task.id).padStart(12, '0')}`;
    if (options.sessionId) assert.equal(options.sessionId, assignedSession);
    sessionBySlot.set(options.slotId, assignedSession);
    if (options.slotId === 'slot-1' && count === 2) {
      return delayedResult({ status: 'success', raw: 'fixed slot winner', sessionId: assignedSession }, 20, options.signal, counters);
    }
    return delayedResult({ status: 'error', category: 'server', detail: '503', sessionId: assignedSession }, count === 1 ? 5 : 80, options.signal, counters);
  };
  const statuses = [];
  const result = await runRecoverySession({
    tasks: tasks(),
    config: baseConfig(),
    runWorker: runner,
    status: async (value) => statuses.push(structuredClone(value)),
    hardDeadlineMs: Date.now() + 2000,
    randomInt: (min) => min
  });

  assert.equal(result.kind, 'success');
  assert.equal(result.content, 'fixed slot winner');
  assert.equal(calls[0].slot, 'slot-1');
  assert.equal(calls[0].sessionId, null);
  assert.equal(taskBySlot.size, 3);
  assert.equal(new Set(taskBySlot.values()).size, 3);
  assert.ok(counters.maxActive <= 3);
  assert.ok(counters.canceled >= 1);
  assert.ok(statuses.some((value) => value.phase === 'primary_probe' && value.recovery.slots.length === 1));
  assert.ok(statuses.some((value) => value.phase === 'recovery_pool' && value.recovery.recoveryLatched && value.recovery.slots.length === 3));
});

test('latched state survives a window boundary and resumes the full pool without probing again', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-recovery-state-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new RecoveryStateStore(path.join(dir, 'recovery.json'));
  const firstCalls = [];
  const first = await runRecoverySession({
    tasks: tasks(),
    config: baseConfig({ maxLaunches: 3 }),
    stateStore: store,
    runWorker: (task, options) => {
      firstCalls.push({ slot: options.slotId, task: task.id });
      return delayedResult({ status: 'error', category: 'server', detail: '503' }, 3, options.signal);
    },
    hardDeadlineMs: Date.now() + 500,
    randomInt: (min) => min
  });
  assert.equal(first.kind, 'deadline');
  const saved = await store.load();
  assert.equal(saved.recoveryLatched, true);
  assert.equal(saved.slots.length, 3);
  const fixedTasks = saved.slots.map((slot) => slot.task.id);

  const secondCalls = [];
  const statuses = [];
  const second = await runRecoverySession({
    tasks: tasks(),
    config: baseConfig(),
    stateStore: store,
    initialState: saved,
    runWorker: async (task, options) => {
      secondCalls.push({ slot: options.slotId, task: task.id });
      return { status: 'error', category: 'auth', detail: '401' };
    },
    status: async (value) => statuses.push(structuredClone(value)),
    hardDeadlineMs: Date.now() + 1000,
    randomInt: (min) => min
  });
  assert.equal(second.kind, 'deadline');
  assert.equal(statuses[0].phase, 'recovery_pool');
  assert.equal(statuses[0].recovery.slots.length, 3);
  assert.ok(!statuses.some((value) => value.phase === 'primary_probe'));
  const resumedTaskIds = new Set(secondCalls.map((call) => call.task));
  assert.deepEqual([...resumedTaskIds].sort((a, b) => a - b), [...fixedTasks].sort((a, b) => a - b));
  assert.deepEqual(new Set(secondCalls.map((call) => call.slot)), new Set(saved.slots.map((slot) => slot.id)));
});

test('duplicate output is rejected and the same logical slots continue', async () => {
  let calls = 0;
  const slotTasks = new Map();
  const result = await runRecoverySession({
    tasks: tasks(),
    recentContents: new Set(['already seen']),
    config: baseConfig({ concurrency: 2 }),
    runWorker: (task, options) => {
      calls += 1;
      if (slotTasks.has(options.slotId)) assert.equal(slotTasks.get(options.slotId), task.id);
      else slotTasks.set(options.slotId, task.id);
      if (calls === 1) return delayedResult({ status: 'error', category: 'timeout' }, 1, options.signal);
      if (calls === 2) return delayedResult({ status: 'success', raw: 'already seen' }, 2, options.signal);
      return delayedResult({ status: 'success', raw: 'new result' }, 8, options.signal);
    },
    hardDeadlineMs: Date.now() + 2000,
    randomInt: (min) => min
  });
  assert.equal(result.kind, 'success');
  assert.equal(result.content, 'new result');
  assert.ok(calls >= 3);
});

test('stale failed sessions are deleted and the same slot task starts a fresh session', async () => {
  const calls = [];
  const deleted = [];
  const sessionId = '00000000-0000-4000-8000-000000000001';
  const result = await runRecoverySession({
    tasks: tasks(),
    config: baseConfig({ concurrency: 1, maxLaunches: 6, sessionRotationSeconds: 0.01 }),
    runWorker: (task, options) => {
      calls.push({ task: task.id, sessionId: options.sessionId });
      if (calls.length < 3) return delayedResult({ status: 'error', category: 'server', detail: '503', sessionId }, calls.length === 1 ? 1 : 20, options.signal);
      return delayedResult({ status: 'success', raw: 'fresh session result' }, 1, options.signal);
    },
    deleteSession: async (value) => { deleted.push(value); },
    hardDeadlineMs: Date.now() + 2000,
    randomInt: (min) => min
  });
  assert.equal(result.kind, 'success');
  assert.equal(calls[0].sessionId, null);
  assert.equal(calls[1].sessionId, sessionId);
  assert.equal(calls[2].sessionId, null);
  assert.equal(calls[0].task, calls[1].task);
  assert.equal(calls[1].task, calls[2].task);
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].sessionId, sessionId);
});

test('authentication and relay client rejection continue without a local pause by default', async () => {
  for (const [category, kind] of [['auth', 'auth'], ['client_forbidden', 'client_forbidden']]) {
    const calls = [];
    const result = await runRecoverySession({
      tasks: tasks(),
      config: baseConfig({ maxLaunches: 2, concurrency: 2 }),
      runWorker: async (task, options) => {
        calls.push(options.slotId);
        return { status: 'error', category, detail: category };
      },
      hardDeadlineMs: Date.now() + 250,
      randomInt: (min) => min
    });
    assert.equal(result.kind, 'deadline');
    assert.ok(calls.length >= 2);
    assert.ok(calls.includes('slot-1'));
  }
});

test('special error categories use fixed pause toggles without stopping the service', async () => {
  const categories = [
    ['rate_limit', 'rate_limit'],
    ['client_forbidden', 'client_forbidden'],
    ['auth', 'auth'],
    ['local', 'local']
  ];
  for (const [category, actionKey] of categories) {
    const refillCalls = [];
    const refill = await runRecoverySession({
      tasks: tasks(),
      config: baseConfig({ maxLaunches: 2, concurrency: 2 }),
      runWorker: async (task, options) => {
        refillCalls.push(options.slotId);
        return { status: 'error', category, detail: category };
      },
      hardDeadlineMs: Date.now() + 250,
      randomInt: (min) => min
    });
    assert.equal(refill.kind, 'deadline');
    assert.ok(refillCalls.length >= 2);
    assert.deepEqual(new Set(refillCalls), new Set(['slot-1', 'slot-2']));

    const pausePhases = [];
    const pause = await runRecoverySession({
      tasks: tasks(),
      config: baseConfig({
        pauseEnabled: { ...baseConfig().pauseEnabled, [actionKey]: true },
        pauseSeconds: { ...baseConfig().pauseSeconds, [actionKey]: 1 }
      }),
      runWorker: async () => ({ status: 'error', category, detail: category }),
      status: async (value) => pausePhases.push(value.phase),
      hardDeadlineMs: Date.now() + 250,
      randomInt: (min) => min
    });
    assert.equal(pause.kind, 'deadline');
    assert.ok(pausePhases.includes('error_pause'));
  }
});

test('session originator mismatch is retried without stopping the account', async () => {
  const result = await runRecoverySession({
    tasks: tasks(),
    config: baseConfig({ maxLaunches: 2, concurrency: 2 }),
    runWorker: async () => ({ status: 'error', category: 'client_mismatch', detail: 'unexpected originator' }),
    hardDeadlineMs: Date.now() + 20,
    randomInt: (min) => min
  });
  assert.equal(result.kind, 'deadline');
});

test('content cleanup and error classification include the exact forbidden-client response', () => {
  assert.equal(cleanContent('  1. “生成结果”\n第二行  '), '生成结果');
  assert.equal(isValidContent('有效内容', 80), true);
  assert.equal(isValidContent('抱歉，无法生成', 80), false);
  assert.equal(classifyFailure('unexpected status 503 Service Unavailable'), 'server');
  assert.equal(classifyFailure('unexpected status 520 Web Server Returned an Unknown Error'), 'server');
  assert.equal(classifyFailure('429 Too Many Requests'), 'rate_limit');
  assert.equal(classifyFailure('401 Unauthorized'), 'auth');
  assert.equal(classifyFailure('Access forbidden (403): This channel does not allow the current client (detected: codex_exec/0.149.0)'), 'client_forbidden');
  assert.equal(classifyFailure('request timed out while waiting for response'), 'timeout');
  assert.equal(classifyFailure('stream disconnected before completion'), 'network');
  assert.equal(classifyFailure('', { timedOut: true }), 'timeout');
});

test('CLI uses a real PTY TUI, resumes the same sessions, and finalizes owned UUIDs', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tui-cli-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const fakeCodex = path.join(dir, 'fake-codex.mjs');
  const callsFile = path.join(dir, 'calls.jsonl');
  const taskFile = path.join(dir, 'tasks.txt');
  const historyFile = path.join(dir, 'history.tsv');
  const statusFile = path.join(dir, 'status.json');
  const stateFile = path.join(dir, 'recovery.json');
  const sessionsRoot = path.join(dir, 'sessions');
  const workRoot = path.join(dir, 'tui');
  await fs.writeFile(fakeCodex, `#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const root = process.env.FAKE_SESSIONS;
const calls = process.env.FAKE_CALLS;
function files(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
}
function sessionFile(id) { return files(root).find((file) => file.includes(id) && file.endsWith('.jsonl')); }
if (args[0] === 'delete') {
  const id = args.at(-1);
  const file = sessionFile(id);
  if (file) fs.rmSync(file, { force: true });
  fs.appendFileSync(calls, JSON.stringify({ mode: 'delete', id, args }) + '\\n');
  process.exit(0);
}
const mode = args[0] === 'resume' ? 'resume' : 'initial';
const cwd = args[args.indexOf('-C') + 1];
const prompt = args.at(-1);
const taskId = Number(/任务编号：(\\d+)/u.exec(prompt)?.[1] || 0);
let id;
let file;
if (mode === 'resume') {
  id = args.find((value) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/iu.test(value));
  file = sessionFile(id);
  if (!file) process.exit(2);
} else {
  id = crypto.randomUUID();
  const folder = path.join(root, '2026', '07', '27');
  fs.mkdirSync(folder, { recursive: true });
  file = path.join(folder, 'rollout-test-' + id + '.jsonl');
  fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id, cwd, originator: 'codex-tui', cli_version: 'fake-0.149.0' } }) + '\\n');
}
fs.appendFileSync(calls, JSON.stringify({ mode, id, taskId, cwd, args, hasExec: args.includes('exec'), term: process.env.TERM }) + '\\n');
const message = process.env.FAKE_ONCE === '1' ? 'serial TUI result' : mode === 'resume' ? 'TUI resumed task ' + taskId : 'unexpected status 503 Service Unavailable';
if (process.env.FAKE_STALE_TRANSCRIPT === '1') console.log('Unexpected status 503 Service Unavailable');
const taskStartDelayMs = Number(process.env.FAKE_TASK_START_DELAY_MS || 1);
const taskCompleteDelayMs = Number(process.env.FAKE_TASK_COMPLETE_DELAY_MS || 40);
setTimeout(() => {
  const turnId = crypto.randomUUID();
  fs.appendFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: turnId } }) + '\\n');
  setTimeout(() => fs.appendFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: turnId, last_agent_message: message } }) + '\\n'), taskCompleteDelayMs);
}, taskStartDelayMs);
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  await fs.writeFile(taskFile, '1|task one|first hint\n2|task two|second hint\n3|task three|third hint\n');
  await fs.writeFile(historyFile, '');
  await fs.writeFile(statusFile, '{}\n');
  await fs.mkdir(sessionsRoot, { recursive: true });

  const helper = path.resolve('bin/codex_recovery_pool.mjs');
  const env = {
    ...process.env,
    CODEX_BIN: fakeCodex,
    TASK_FILE: taskFile,
    HISTORY_FILE: historyFile,
    STATUS_FILE: statusFile,
    RECOVERY_STATE_FILE: stateFile,
    CODEX_TUI_WORK_DIR: workRoot,
    CODEX_SESSIONS_DIR: sessionsRoot,
    FAKE_SESSIONS: sessionsRoot,
    FAKE_CALLS: callsFile,
    FAKE_STALE_TRANSCRIPT: '1',
    CODEX_TIMEOUT_SECONDS: '5',
    MAX_OUTPUT_CHARS: '80',
    RECENT_DEDUP_COUNT: '100',
    RECOVERY_CONCURRENCY: '2',
    RECOVERY_MAX_LAUNCHES: '8',
    RECOVERY_MAX_SECONDS: '30',
    RECOVERY_PAUSE_MIN_SECONDS: '1',
    RECOVERY_PAUSE_MAX_SECONDS: '1',
    RATE_LIMIT_PAUSE_MIN_SECONDS: '1',
    RATE_LIMIT_PAUSE_MAX_SECONDS: '1',
    WORKER_STAGGER_MIN_SECONDS: '0',
    WORKER_STAGGER_MAX_SECONDS: '0',
    MAX_WORKER_STARTS_PER_MINUTE: '20',
    RECOVERY_TASK_MODE: 'distinct',
    AVOID_TODAY_SUCCESSFUL_TASKS: '0',
    NETWORK_ERROR_ACTION: 'refill',
    TIMEOUT_ERROR_ACTION: 'refill',
    SERVER_ERROR_ACTION: 'refill',
    INVALID_CONTENT_ACTION: 'refill',
    DUPLICATE_CONTENT_ACTION: 'refill',
    UNKNOWN_ERROR_ACTION: 'pause',
    RECOVERY_HARD_DEADLINE_EPOCH: String(Math.floor(Date.now() / 1000) + 15)
  };
  const { stdout } = await execFileAsync(process.execPath, [helper], { env, timeout: 20_000 });
  const fields = stdout.trim().split('\t');
  assert.equal(fields.length, 4);
  assert.match(fields[0], /^[0-9a-f-]{36}$/iu);
  assert.match(fields[1], /^[1-3]$/u);
  assert.equal(fields[3], `TUI resumed task ${fields[1]}`);

  const calls = (await fs.readFile(callsFile, 'utf8')).trim().split('\n').map(JSON.parse);
  const runs = calls.filter((call) => call.mode !== 'delete');
  assert.ok(runs.some((call) => call.mode === 'initial'));
  assert.ok(runs.some((call) => call.mode === 'resume'));
  assert.ok(runs.every((call) => call.hasExec === false));
  assert.ok(runs.every((call) => call.term === 'xterm-256color'));
  assert.ok(runs.every((call) => call.args.includes('-p')));
  assert.ok(runs.every((call) => call.args.some((arg) => arg.startsWith('codex-wake-'))));
  const resumed = runs.find((call) => call.mode === 'resume');
  assert.ok(runs.some((call) => call.mode === 'initial' && call.id === resumed.id && call.taskId === resumed.taskId));
  const state = JSON.parse(await fs.readFile(stateFile, 'utf8'));
  assert.equal(state.winner.content, fields[3]);
  assert.ok(state.slots.every((slot) => !slot.client || slot.client === 'codex-tui'));
  assert.deepEqual((await fs.readdir(dir)).filter((name) => name.startsWith('codex-wake-') && name.endsWith('.config.toml')), []);

  await execFileAsync(process.execPath, [helper, '--finalize', fields[0]], { env, timeout: 10_000 });
  await assert.rejects(fs.access(stateFile));
  const remainingSessions = await fs.readdir(path.join(sessionsRoot, '2026', '07', '27'));
  assert.equal(remainingSessions.length, 0);
  const afterFinalize = (await fs.readFile(callsFile, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(afterFinalize.filter((call) => call.mode === 'delete').length, new Set(runs.map((call) => call.id)).size);

  const once = await execWithInput(process.execPath, [path.resolve('bin/codex_tui_runner.mjs'), '--once'], {
    env: { ...env, FAKE_ONCE: '1', CODEX_TUI_WORK_DIR: path.join(dir, 'serial-tui') },
    input: 'serial prompt',
    timeout: 10000
  });
  assert.equal(once.code, 0, once.stderr);
  assert.equal(once.stdout.trim(), 'serial TUI result');
  const finalCalls = (await fs.readFile(callsFile, 'utf8')).trim().split('\n').map(JSON.parse);
  const serialRun = finalCalls.filter((call) => call.mode === 'initial').at(-1);
  assert.equal(serialRun.hasExec, false);
  assert.equal(serialRun.term, 'xterm-256color');
  assert.ok(finalCalls.some((call) => call.mode === 'delete' && call.id === serialRun.id));

  const delayedStart = await execWithInput(process.execPath, [path.resolve('bin/codex_tui_runner.mjs'), '--once'], {
    env: {
      ...env,
      FAKE_ONCE: '1',
      FAKE_TASK_START_DELAY_MS: '1200',
      FAKE_TASK_COMPLETE_DELAY_MS: '100',
      CODEX_TIMEOUT_SECONDS: '1',
      CODEX_TUI_WORK_DIR: path.join(dir, 'delayed-start-tui')
    },
    input: 'serial prompt',
    timeout: 10000
  });
  assert.equal(delayedStart.code, 0, delayedStart.stderr);
  assert.equal(delayedStart.stdout.trim(), 'serial TUI result');
});
