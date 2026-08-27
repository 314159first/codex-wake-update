import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createGlobalLimiterFromEnv } from './codex_global_limiter.mjs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function clampText(value, max = 500) {
  const text = String(value || '').trim();
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function appendBounded(current, chunk, maxBytes = 128 * 1024) {
  const next = current + chunk.toString('utf8');
  return next.length > maxBytes ? next.slice(-maxBytes) : next;
}

function lastLogLines(text, count = 8) {
  return String(text || '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).slice(-count).join(' | ');
}

function shellQuote(value) {
  return `'${String(value).replace(/'/gu, `'\\''`)}'`;
}

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })); return; }
    const timer = setTimeout(done, ms);
    function done() { cleanup(); resolve(); }
    function abort() { cleanup(); reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })); }
    function cleanup() { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

async function listJsonlFiles(root) {
  const output = [];
  async function visit(dir) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    await Promise.all(entries.map(async (entry) => {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(target);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) output.push(target);
    }));
  }
  await visit(root);
  return output;
}

async function readFirstJsonLine(file, maxBytes = 1024 * 1024) {
  const handle = await fs.open(file, 'r');
  try {
    const chunks = [];
    let offset = 0;
    while (offset < maxBytes) {
      const buffer = Buffer.alloc(Math.min(16 * 1024, maxBytes - offset));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (!bytesRead) break;
      chunks.push(buffer.subarray(0, bytesRead));
      offset += bytesRead;
      const text = Buffer.concat(chunks).toString('utf8');
      const newline = text.indexOf('\n');
      if (newline >= 0) return JSON.parse(text.slice(0, newline));
    }
    const text = Buffer.concat(chunks).toString('utf8').trim();
    return text ? JSON.parse(text) : null;
  } finally {
    await handle.close();
  }
}

async function sessionMetadata(file) {
  try {
    const row = await readFirstJsonLine(file);
    if (row?.type !== 'session_meta' || !row.payload) return null;
    return {
      id: row.payload.session_id || row.payload.id || null,
      cwd: row.payload.cwd || null,
      originator: row.payload.originator || null,
      source: row.payload.source || null,
      cliVersion: row.payload.cli_version || null
    };
  } catch {
    return null;
  }
}

async function discoverSession({ sessionsRoot, cwd, previousFiles, childClosed, deadlineMs, signal, pollIntervalMs }) {
  while (Date.now() < deadlineMs) {
    const candidate = await findNewSession({ sessionsRoot, cwd, previousFiles });
    if (candidate) return candidate;
    if (childClosed()) break;
    await sleep(pollIntervalMs, signal);
  }
  return null;
}

async function findNewSession({ sessionsRoot, cwd, previousFiles }) {
  const files = await listJsonlFiles(sessionsRoot);
  const candidates = [];
  for (const file of files) {
    if (previousFiles.has(file)) continue;
    const meta = await sessionMetadata(file);
    if (meta?.cwd === cwd && meta.id) candidates.push({ file, meta });
  }
  candidates.sort((left, right) => left.file.localeCompare(right.file));
  return candidates.at(-1) || null;
}

async function resolveSessionFile(sessionsRoot, sessionId) {
  if (!UUID_PATTERN.test(String(sessionId || ''))) return null;
  const files = await listJsonlFiles(sessionsRoot);
  return files.find((file) => path.basename(file).includes(sessionId)) || null;
}

function parseNewEvents(text, carry = '') {
  const joined = carry + text;
  const lines = joined.split('\n');
  const remainder = lines.pop() || '';
  const events = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch {}
  }
  return { events, remainder };
}

function eventErrorText(error) {
  if (!error) return '';
  if (typeof error === 'string') return error;
  if (typeof error === 'object') {
    if (error.message) return String(error.message);
    try { return JSON.stringify(error); } catch {}
  }
  return String(error);
}

async function waitForTaskComplete({
  sessionFile,
  initialOffset,
  childClosed,
  startupDeadlineMs,
  taskTimeoutMs,
  signal,
  pollIntervalMs
}) {
  let offset = initialOffset;
  let carry = '';
  let lastError = '';
  let taskStartedAt = null;
  let taskTurnId = null;

  async function readNewEvents() {
    let buffer;
    try { buffer = await fs.readFile(sessionFile); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      buffer = Buffer.alloc(0);
    }
    if (buffer.length < offset) { offset = 0; carry = ''; }
    if (buffer.length > offset) {
      const parsed = parseNewEvents(buffer.subarray(offset).toString('utf8'), carry);
      offset = buffer.length;
      carry = parsed.remainder;
      for (const row of parsed.events) {
        if (row?.type !== 'event_msg' || !row.payload) continue;
        if (row.payload.type === 'task_started' && taskStartedAt === null) {
          // The TUI has accepted this turn. The configured timeout applies from here.
          taskStartedAt = Date.now();
          taskTurnId = row.payload.turn_id || null;
        }
        if (row.payload.type === 'task_complete') {
          return {
            completed: true,
            raw: String(row.payload.last_agent_message || ''),
            error: eventErrorText(row.payload.error),
            turnId: row.payload.turn_id || taskTurnId,
            taskStartedAt
          };
        }
        if (row.payload.type === 'error') lastError = eventErrorText(row.payload.message || row.payload.error || 'Codex reported an error');
      }
    }
    return null;
  }

  while (true) {
    const completed = await readNewEvents();
    if (completed) return completed;

    const deadlineMs = taskStartedAt === null ? startupDeadlineMs : taskStartedAt + taskTimeoutMs;
    if (Date.now() >= deadlineMs) {
      // Read once more at the boundary so a completion already written to JSONL wins.
      const finalCompletion = await readNewEvents();
      if (finalCompletion) return finalCompletion;
      return {
        completed: false,
        timedOut: true,
        timeoutStage: taskStartedAt === null ? 'startup' : 'task',
        taskStartedAt,
        error: lastError
      };
    }
    if (childClosed()) return { completed: false, error: lastError, taskStartedAt };
    await sleep(Math.min(pollIntervalMs, Math.max(1, deadlineMs - Date.now())), signal);
  }
}

function makeTuiCommand({ codexBin, cwd, prompt, sessionId, profileName }) {
  const common = ['-p', profileName, '-a', 'never', '-s', 'read-only', '-C', cwd, '--no-alt-screen'];
  const args = sessionId
    ? ['resume', ...common, sessionId, prompt]
    : [...common, prompt];
  return `exec env TERM=xterm-256color COLUMNS=120 LINES=40 ${[codexBin, ...args].map(shellQuote).join(' ')}`;
}

function runProcess(file, args, { env = process.env, maxBytes = 128 * 1024 } = {}) {
  return new Promise((resolve) => {
    let child;
    let output = '';
    let spawnError = null;
    try { child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], env }); }
    catch (error) { resolve({ code: null, signal: null, output: '', spawnError: error }); return; }
    child.stdout.on('data', (chunk) => { output = appendBounded(output, chunk, maxBytes); });
    child.stderr.on('data', (chunk) => { output = appendBounded(output, chunk, maxBytes); });
    child.once('error', (error) => { spawnError = error; });
    child.once('close', (code, signal) => resolve({ code, signal, output, spawnError }));
  });
}

export function defaultSessionsRoot(env = process.env) {
  const codexHome = env.CODEX_HOME || path.join(env.HOME || os.homedir(), '.codex');
  return path.join(codexHome, 'sessions');
}

export function isSchedulerSessionId(value) {
  return UUID_PATTERN.test(String(value || ''));
}

export function defaultClassifyFailure(logText, { timedOut = false, spawnError = null } = {}) {
  const text = String(logText || '');
  if (spawnError) return 'local';
  if (/this channel does not allow the current client|current client (?:is )?not allowed|detected:\s*codex_exec|client[_ -]?forbidden/iu.test(text)) return 'client_forbidden';
  if (/INVALID_API_KEY|401\s+Unauthorized|authentication (?:failed|required)|not logged in|unexpected status\s+401(?:\D|$)|HTTP\S*\s+401(?:\D|$)/iu.test(text)) return 'auth';
  if (/403\s+Forbidden|Access forbidden|unexpected status\s+403(?:\D|$)|HTTP\S*\s+403(?:\D|$)/iu.test(text)) return 'auth';
  if (/429\s+Too Many Requests|unexpected status\s+429(?:\D|$)|rate[ -]?limit|too many requests/iu.test(text)) return 'rate_limit';
  if (/current model .*load .*(?:limit|上限)|模型.*负载.*(?:上限|达到)|负载已经达到上限|model .*overload|high demand|capacity .*reached|server exited unexpectedly|unexpected status\s+5\d{2}(?:\D|$)|HTTP\S*\s+5\d{2}(?:\D|$)|(?:status(?: code)?|response)\s*[:=]?\s*5\d{2}(?:\D|$)|\b5\d{2}\s+(?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout|Web Server Returned)/iu.test(text)) return 'server';
  if (/database is locked|sqlite.*locked|SQLITE_BUSY/iu.test(text)) return 'local';
  if (timedOut) return 'timeout';
  if (/request timed out|operation timed out|deadline exceeded|context deadline exceeded/iu.test(text)) return 'timeout';
  if (/ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|connection (?:reset|refused|closed|error)|network (?:error|unreachable)|socket hang up|timed out connecting|error sending request|failed to send request|stream disconnected|TLS (?:error|handshake)|DNS (?:error|failure)/iu.test(text)) return 'network';
  return 'unknown';
}

export function createCodexTuiRunner({
  codexBin = 'codex',
  timeoutSeconds = 120,
  sessionsRoot = defaultSessionsRoot(),
  codexHome = path.dirname(sessionsRoot),
  workRoot,
  tmuxBin = '/usr/bin/tmux',
  tmuxSocket = `codex-wake-${crypto.createHash('sha256').update(String(workRoot || '')).digest('hex').slice(0, 12)}`,
  pollIntervalMs = 150,
  classifyFailure = defaultClassifyFailure,
  environment = process.env,
  limiter = createGlobalLimiterFromEnv(environment),
  log = () => {}
}) {
  if (!workRoot) throw new Error('workRoot is required for the Codex TUI runner');
  if (typeof classifyFailure !== 'function') throw new Error('classifyFailure is required for the Codex TUI runner');

  async function run(task, { slotId, generationId, sessionId = null, sessionFile = null, signal, onState = async () => {} }) {
    const safeSlot = String(slotId || '').replace(/[^a-zA-Z0-9_-]/gu, '');
    const safeGeneration = String(generationId || '').replace(/[^a-zA-Z0-9_-]/gu, '');
    if (!safeSlot || !safeGeneration) return { status: 'error', category: 'local', detail: 'invalid scheduler slot identity' };
    const cwd = path.join(workRoot, safeGeneration, safeSlot);
    await fs.mkdir(cwd, { recursive: true, mode: 0o700 });

    if (sessionId && !isSchedulerSessionId(sessionId)) return { status: 'error', category: 'local', detail: 'invalid saved Codex session id' };
    if (sessionId && !sessionFile) sessionFile = await resolveSessionFile(sessionsRoot, sessionId);
    if (sessionId && !sessionFile) return { status: 'error', category: 'session_missing', detail: 'saved Codex session file no longer exists', sessionId };

    let globalLease = null;
    const releaseGlobalLease = async () => {
      if (!globalLease) return;
      const lease = globalLease;
      globalLease = null;
      await lease.release().catch((error) => log(`unable to release global TUI lease: ${error.message}`));
    };
    if (limiter) {
      try {
        globalLease = await limiter.acquire({
          ttlMs: (timeoutSeconds + 120) * 1000,
          signal,
          onWait: async (waiting) => onState({ globalWait: waiting.reason, globalLimits: waiting })
        });
        await onState({ globalWait: null, globalLimits: globalLease.snapshot });
      } catch (error) {
        if (error.code === 'ABORT_ERR') return { status: 'error', category: 'cancelled', detail: 'worker canceled while waiting for global capacity', sessionId, sessionFile };
        return { status: 'error', category: 'local', detail: clampText(`global TUI limiter failed: ${error.message}`), sessionId, sessionFile };
      }
    }

    const previousFiles = sessionId ? new Set() : new Set(await listJsonlFiles(sessionsRoot));
    const initialOffset = sessionFile ? (await fs.stat(sessionFile).catch(() => ({ size: 0 }))).size : 0;
    const prompt = String(task.prompt || '');
    const startedAt = Date.now();
    const startupTimeoutSeconds = Math.max(60, timeoutSeconds);
    const startupDeadlineMs = startedAt + startupTimeoutSeconds * 1000;
    const suffix = crypto.randomBytes(4).toString('hex');
    const profileName = `codex-wake-${safeGeneration.slice(0, 8)}-${safeSlot.slice(0, 20)}-${suffix}`;
    const profileFile = path.join(codexHome, `${profileName}.config.toml`);
    const profileRelative = path.relative(path.resolve(codexHome), path.resolve(profileFile));
    if (!profileRelative || profileRelative.startsWith('..') || path.isAbsolute(profileRelative)) {
      return { status: 'error', category: 'local', detail: 'invalid Codex profile path', sessionId, sessionFile };
    }
    try {
      await fs.mkdir(codexHome, { recursive: true, mode: 0o700 });
      await fs.writeFile(profileFile, `[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"\n`, { mode: 0o600, flag: 'wx' });
    } catch (error) {
      await releaseGlobalLease();
      return { status: 'error', category: 'local', detail: clampText(`unable to create scoped Codex profile: ${error.message}`), sessionId, sessionFile };
    }
    const command = makeTuiCommand({ codexBin, cwd, prompt, sessionId, profileName });
    const tmuxSession = `cw-${safeGeneration.slice(0, 8)}-${safeSlot.slice(0, 20)}-${suffix}`;
    const runnerEnvironment = { ...environment, CODEX_HOME: codexHome };
    const tmux = (...args) => runProcess(tmuxBin, ['-L', tmuxSocket, '-f', '/dev/null', ...args], { env: runnerEnvironment });
    const target = `${tmuxSession}:0.0`;
    let closed = false;
    let closeCode = null;
    let transcript = '';
    let spawnError = null;
    let canceled = false;
    let terminalPid = null;
    let pollBusy = false;
    let terminatePromise = null;

    const created = await tmux('new-session', '-d', '-s', tmuxSession, '-x', '120', '-y', '40');
    if (created.code !== 0) {
      await fs.rm(profileFile, { force: true });
      await releaseGlobalLease();
      const detail = created.spawnError?.message || lastLogLines(created.output) || `tmux exited with ${created.code ?? created.signal ?? 'unknown status'}`;
      return { status: 'error', category: 'local', detail: clampText(detail), sessionId, sessionFile };
    }
    const configured = await tmux('set-option', '-t', tmuxSession, 'remain-on-exit', 'on');
    if (configured.code !== 0) {
      await tmux('kill-session', '-t', tmuxSession);
      await fs.rm(profileFile, { force: true });
      await releaseGlobalLease();
      return { status: 'error', category: 'local', detail: clampText(lastLogLines(configured.output) || 'unable to configure tmux session'), sessionId, sessionFile };
    }
    const started = await tmux('respawn-pane', '-k', '-t', target, command);
    if (started.code !== 0) {
      await tmux('kill-session', '-t', tmuxSession);
      await fs.rm(profileFile, { force: true });
      await releaseGlobalLease();
      return { status: 'error', category: 'local', detail: clampText(lastLogLines(started.output) || 'unable to start Codex in tmux'), sessionId, sessionFile };
    }
    const pane = await tmux('display-message', '-p', '-t', target, '#{pane_pid}');
    terminalPid = Number(pane.output.trim()) || null;
    await onState({ pid: terminalPid, startedAt: new Date(startedAt).toISOString(), sessionId, sessionFile, cwd });

    async function refreshTerminal() {
      if (pollBusy || closed) return;
      pollBusy = true;
      try {
        const [dead, captured] = await Promise.all([
          tmux('display-message', '-p', '-t', target, '#{pane_dead}:#{pane_dead_status}'),
          tmux('capture-pane', '-p', '-S', '-200', '-t', target)
        ]);
        if (captured.code === 0) transcript = captured.output;
        if (dead.code !== 0) closed = true;
        else {
          const [isDead, statusValue] = dead.output.trim().split(':');
          if (isDead === '1') {
            closed = true;
            closeCode = Number(statusValue);
          }
        }
      } finally { pollBusy = false; }
    }
    const terminalPoll = setInterval(() => { void refreshTerminal(); }, Math.max(200, pollIntervalMs));
    terminalPoll.unref?.();
    const terminate = () => {
      if (!terminatePromise) terminatePromise = tmux('kill-session', '-t', tmuxSession).catch(() => null);
      return terminatePromise;
    };
    const onAbort = () => { canceled = true; terminate(); };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      if (!sessionFile) {
        const found = await discoverSession({
          sessionsRoot, cwd, previousFiles, childClosed: () => closed, deadlineMs: startupDeadlineMs, signal, pollIntervalMs
        });
        if (found) {
          sessionFile = found.file;
          sessionId = found.meta.id;
          await onState({ pid: terminalPid, sessionId, sessionFile, client: found.meta.originator, cliVersion: found.meta.cliVersion, cwd });
          if (found.meta.originator !== 'codex-tui') {
            terminate();
            return { status: 'error', category: 'client_mismatch', detail: `Codex session originator was ${found.meta.originator || 'unknown'}, expected codex-tui`, sessionId, sessionFile };
          }
        }
      }

      if (canceled) return { status: 'error', category: 'cancelled', detail: 'worker canceled', sessionId, sessionFile };
      if (!sessionFile) {
        terminate();
        await refreshTerminal();
        const detail = spawnError?.message || lastLogLines(transcript) || `Codex TUI exited before creating a session (${closeCode ?? 'unknown'})`;
        return { status: 'error', category: classifyFailure(transcript, { spawnError }), detail: clampText(detail), sessionId, sessionFile };
      }

      const completed = await waitForTaskComplete({
        sessionFile,
        initialOffset: sessionId && initialOffset ? initialOffset : 0,
        childClosed: () => closed,
        startupDeadlineMs,
        taskTimeoutMs: timeoutSeconds * 1000,
        signal,
        pollIntervalMs
      });
      if (canceled) return { status: 'error', category: 'cancelled', detail: 'worker canceled', sessionId, sessionFile };
      if (completed.completed) {
        // A resumed session's terminal pane contains older turns and their 429/503
        // messages. Only the current structured completion or its raw output can
        // determine this turn's result.
        const strongFailure = classifyFailure(completed.error || completed.raw, {});
        if (strongFailure !== 'unknown') {
          return { status: 'error', category: strongFailure, detail: clampText(completed.error || lastLogLines(completed.raw)), sessionId, sessionFile };
        }
        return { status: 'success', raw: completed.raw, sessionId, sessionFile, turnId: completed.turnId };
      }
      const timedOut = completed.timedOut;
      await refreshTerminal();
      const category = classifyFailure(`${completed.error || ''}\n${transcript}`, { timedOut, spawnError });
      const timeoutDetail = completed.timeoutStage === 'startup'
        ? `Codex TUI did not start a task within ${startupTimeoutSeconds} seconds`
        : `Codex TUI task exceeded the ${timeoutSeconds}-second timeout after task_started`;
      const detail = completed.error
        || spawnError?.message
        || (timedOut && category === 'timeout' ? timeoutDetail : lastLogLines(transcript))
        || `Codex TUI exited with ${closeCode ?? 'unknown status'}`;
      log(`${slotId} task ${task.id} failed (${category}): ${clampText(detail)}`);
      return { status: 'error', category, detail: clampText(detail), sessionId, sessionFile };
    } catch (error) {
      if (error.code === 'ABORT_ERR') return { status: 'error', category: 'cancelled', detail: 'worker canceled', sessionId, sessionFile };
      return { status: 'error', category: 'local', detail: clampText(error.message), sessionId, sessionFile };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      clearInterval(terminalPoll);
      await terminate();
      if (!sessionFile) {
        const found = await findNewSession({ sessionsRoot, cwd, previousFiles }).catch(() => null);
        if (found) {
          sessionFile = found.file;
          sessionId = found.meta.id;
          await onState({ pid: null, sessionId, sessionFile, client: found.meta.originator, cliVersion: found.meta.cliVersion, cwd });
        }
      }
      await fs.rm(profileFile, { force: true });
      await releaseGlobalLease();
    }
  }

  async function deleteSession(sessionId) {
    if (!isSchedulerSessionId(sessionId)) throw new Error(`refusing to delete invalid Codex session id: ${sessionId}`);
    const child = spawn(codexBin, ['delete', '--force', sessionId], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...environment, CODEX_HOME: codexHome } });
    let output = '';
    child.stdout.on('data', (chunk) => { output = appendBounded(output, chunk, 16 * 1024); });
    child.stderr.on('data', (chunk) => { output = appendBounded(output, chunk, 16 * 1024); });
    const result = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    if (result.code !== 0) throw new Error(`unable to delete Codex session ${sessionId}: ${lastLogLines(output) || result.signal || result.code}`);
  }

  async function deleteSessions(sessionIds) {
    const unique = [...new Set(sessionIds.filter(Boolean))];
    for (const sessionId of unique) await deleteSession(sessionId);
  }

  async function removeGenerationWork(generationId) {
    const safeGeneration = String(generationId || '').replace(/[^a-zA-Z0-9_-]/gu, '');
    if (!safeGeneration || safeGeneration !== generationId) throw new Error('refusing to remove an invalid generation work directory');
    const target = path.join(workRoot, safeGeneration);
    const relative = path.relative(path.resolve(workRoot), path.resolve(target));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('refusing to remove a work directory outside the TUI root');
    await fs.rm(target, { recursive: true, force: true });
  }

  return { run, deleteSession, deleteSessions, removeGenerationWork, sessionsRoot, workRoot };
}

export async function inspectSession(file) {
  const meta = await sessionMetadata(file);
  if (!meta) return null;
  const stat = await fs.stat(file);
  return { ...meta, file, size: stat.size };
}

export function newGenerationId() {
  return crypto.randomUUID();
}

export function sessionFileExists(file) {
  return Boolean(file && fsSync.existsSync(file));
}

async function readStandardInput() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function runOnceCli() {
  const rawTimeout = Number(process.env.CODEX_TIMEOUT_SECONDS || 120);
  if (!Number.isInteger(rawTimeout) || rawTimeout < 1 || rawTimeout > 3600) throw new Error('CODEX_TIMEOUT_SECONDS must be an integer from 1 to 3600');
  const sessionsRoot = process.env.CODEX_SESSIONS_DIR || defaultSessionsRoot();
  const workRoot = path.join(process.env.CODEX_TUI_WORK_DIR || '/root/.local/state/codex-poem/tui', 'serial');
  const generationId = newGenerationId();
  const runner = createCodexTuiRunner({
    codexBin: process.env.CODEX_BIN || 'codex',
    timeoutSeconds: rawTimeout,
    sessionsRoot,
    workRoot,
    log: (message) => process.stderr.write(`[tui-once] ${message}\n`)
  });
  const prompt = await readStandardInput();
  let live = {};
  let result;
  try {
    result = await runner.run({ id: 0, prompt }, {
      slotId: 'serial',
      generationId,
      onState: async (update) => { live = { ...live, ...update }; }
    });
    if (result.status === 'success') {
      process.stdout.write(String(result.raw || ''));
      if (!String(result.raw || '').endsWith('\n')) process.stdout.write('\n');
      return 0;
    }
    process.stderr.write(`[tui-once] ${result.category || 'unknown'}: ${result.detail || 'Codex TUI failed'}\n`);
    if (result.category === 'client_forbidden') return 77;
    if (result.category === 'auth') return 78;
    return 1;
  } finally {
    const sessionId = result?.sessionId || live.sessionId;
    if (sessionId) await runner.deleteSession(sessionId);
    await runner.removeGenerationWork(generationId);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === '--once') {
  try { process.exitCode = await runOnceCli(); }
  catch (error) {
    process.stderr.write(`[tui-once] fatal: ${error.stack || error.message}\n`);
    process.exitCode = 1;
  }
}
