#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createCodexTuiRunner,
  defaultSessionsRoot,
  inspectSession,
  newGenerationId
} from './codex_tui_runner.mjs';

export const EXIT = Object.freeze({
  SUCCESS: 0,
  WINDOW_CLOSED: 74,
  ALREADY_COMMITTED: 75,
  CLIENT_FORBIDDEN: 77,
  AUTH_FAILURE: 78,
  POLICY_STOP: 79
});

const ACTIONS = new Set(['refill', 'pause', 'stop']);
const TASK_MODES = new Set(['distinct', 'same']);
const STATE_VERSION = 2;

function randomInteger(min, max) {
  return crypto.randomInt(min, max + 1);
}

function clampText(value, max = 500) {
  const text = String(value || '').trim();
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }));
      return;
    }
    const timer = setTimeout(done, ms);
    function done() { cleanup(); resolve(); }
    function abort() { cleanup(); reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })); }
    function cleanup() { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export function cleanContent(raw) {
  const first = String(raw || '')
    .replace(/\r/gu, '')
    .replace(/\t/gu, ' ')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean) || '';
  return first
    .replace(/^\s*(?:\d+[.)、]|[-*]+)\s*/u, '')
    .replace(/^[\s"'“”‘’「」『』《》]+/u, '')
    .replace(/[\s"'“”‘’「」『』《》]+$/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function isValidContent(content, maxChars) {
  if (!content || [...content].length > maxChars) return false;
  return !/^(```|抱歉|对不起|无法|我不能|不能提供)/u.test(content);
}

export function classifyFailure(logText, { timedOut = false, spawnError = null } = {}) {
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

export function parseTasks(text) {
  const tasks = [];
  const seen = new Set();
  for (const line of String(text || '').split(/\r?\n/u)) {
    if (!line.trim() || /^\s*#/u.test(line)) continue;
    const fields = line.split('|');
    if (fields.length !== 3) throw new Error('invalid task file format');
    const id = Number(fields[0]);
    const name = fields[1].trim();
    const hint = fields[2].trim();
    if (!Number.isInteger(id) || id < 1 || seen.has(id) || !name || !hint || /[\r\n\t|]/u.test(name) || /[\r\n\t|]/u.test(hint)) throw new Error('invalid task entry');
    seen.add(id);
    tasks.push({ id, name, hint });
  }
  if (!tasks.length) throw new Error('no tasks available');
  return tasks;
}

function todayInShanghai(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function parseHistory(text, recentCount, now = new Date()) {
  const today = todayInShanghai(now);
  const rows = String(text || '').split(/\r?\n/u).filter(Boolean);
  const recentContents = new Set();
  const todayTaskIds = new Set();
  for (const line of rows.slice(-recentCount)) {
    const fields = line.split('\t');
    if (fields.length >= 5) recentContents.add(fields.slice(4).join('\t'));
  }
  for (const line of rows) {
    const fields = line.split('\t');
    if (fields.length >= 5 && fields[1] === today) todayTaskIds.add(Number(fields[2]));
  }
  return { recentContents, todayTaskIds };
}

export function historyHasWinner(text, winner) {
  if (!winner) return false;
  return String(text || '').split(/\r?\n/u).some((line) => {
    const fields = line.split('\t');
    return fields.length >= 5
      && Number(fields[2]) === winner.task.id
      && fields[3] === winner.task.name
      && fields.slice(4).join('\t') === winner.content;
  });
}

export function buildPrompt(task, maxOutputChars, now = new Date()) {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(now);
  return `你是一个定时内容生成器。请根据下面的任务类型生成一条内容。\n\n当前日期：${date}\n当前时间：${time}\n任务编号：${task.id}\n任务类型：${task.name}\n任务说明：${task.hint}\n\n硬性要求：\n1. 只输出内容本身，不要解释。\n2. 不要输出任务编号、任务类型、标题或前缀。\n3. 不要使用引号、编号、项目符号或 Markdown。\n4. 只输出一行。\n5. 内容最多 ${maxOutputChars} 个字符。\n6. 除英语学习类任务外，默认使用中文。\n7. 内容要具体，不要泛泛而谈。\n`;
}

function shuffle(values, randomInt) {
  const output = [...values];
  for (let index = output.length - 1; index > 0; index -= 1) {
    const other = randomInt(0, index);
    [output[index], output[other]] = [output[other], output[index]];
  }
  return output;
}

function chooseTasks(tasks, count, { taskMode, avoidTodaySuccessfulTasks }, todayTaskIds, randomInt) {
  let candidates = tasks;
  if (avoidTodaySuccessfulTasks) {
    const unused = tasks.filter((task) => !todayTaskIds.has(task.id));
    if (unused.length >= (taskMode === 'same' ? 1 : count)) candidates = unused;
  }
  const ordered = shuffle(candidates, randomInt);
  if (taskMode === 'same') return Array.from({ length: count }, () => ({ ...ordered[0] }));
  if (ordered.length < count) throw new Error(`not enough distinct task types for ${count} recovery slots`);
  return ordered.slice(0, count).map((task) => ({ ...task }));
}

function newSlot(task, index) {
  return {
    id: `slot-${index + 1}`,
    task: { id: task.id, name: task.name, hint: task.hint },
    status: 'waiting',
    sessionId: null,
    sessionFile: null,
    client: null,
    cliVersion: null,
    pid: null,
    cwd: null,
    launchCount: 0,
    restartCount: 0,
    sessionCreatedAt: null,
    sessionFailureCount: 0,
    sessionRotationCount: 0,
    lastSessionRotationAt: null,
    startedAt: null,
    endedAt: null,
    globalWait: null,
    globalLimits: null,
    lastCategory: null,
    lastError: null
  };
}

function createState(tasks, config, todayTaskIds, randomInt) {
  const selected = chooseTasks(tasks, config.taskMode === 'same' ? config.concurrency : config.concurrency, config, todayTaskIds, randomInt);
  const now = new Date().toISOString();
  return {
    version: STATE_VERSION,
    generationId: newGenerationId(),
    createdAt: now,
    updatedAt: now,
    recoveryLatched: false,
    phase: 'primary_probe',
    totalLaunches: 0,
    launchTimestamps: [],
    batch: { startedAt: Date.now(), launches: 0, pauseUntil: null, pauseCategory: null },
    slots: [newSlot(selected[0], 0)],
    reservedTasks: selected,
    winner: null
  };
}

function normalizeState(saved, tasks, config, todayTaskIds, randomInt) {
  if (!saved) return createState(tasks, config, todayTaskIds, randomInt);
  if (saved.version !== STATE_VERSION || !saved.generationId || !Array.isArray(saved.slots) || !saved.slots.length) {
    throw new Error('saved recovery state has an unsupported format');
  }
  const taskMap = new Map(tasks.map((task) => [task.id, task]));
  for (const slot of saved.slots) {
    if (!taskMap.has(slot.task?.id)) throw new Error(`saved task ${slot.task?.id || 'unknown'} is no longer available`);
    slot.task = { ...taskMap.get(slot.task.id) };
    if (slot.status === 'running') slot.status = 'waiting';
    slot.pid = null;
    slot.sessionCreatedAt = slot.sessionId ? (slot.sessionCreatedAt || slot.startedAt || null) : null;
    slot.sessionFailureCount = Number.isInteger(slot.sessionFailureCount) && slot.sessionFailureCount >= 0 ? slot.sessionFailureCount : 0;
    slot.sessionRotationCount = Number.isInteger(slot.sessionRotationCount) && slot.sessionRotationCount >= 0 ? slot.sessionRotationCount : 0;
    slot.lastSessionRotationAt = slot.lastSessionRotationAt || null;
  }
  saved.launchTimestamps = Array.isArray(saved.launchTimestamps) ? saved.launchTimestamps : [];
  saved.batch = saved.batch || { startedAt: Date.now(), launches: 0, pauseUntil: null, pauseCategory: null };
  if (!Object.hasOwn(saved.batch, 'pauseCategory')) saved.batch.pauseCategory = null;
  saved.totalLaunches = Number(saved.totalLaunches || 0);
  if (!saved.winner) saved.phase = saved.recoveryLatched ? 'recovery_pool' : 'primary_probe';
  if (!Array.isArray(saved.reservedTasks) || saved.reservedTasks.length < config.concurrency) {
    const existingIds = new Set(saved.slots.map((slot) => slot.task.id));
    const candidates = chooseTasks(tasks, config.concurrency, config, todayTaskIds, randomInt);
    saved.reservedTasks = [...saved.slots.map((slot) => slot.task), ...candidates.filter((task) => !existingIds.has(task.id))].slice(0, config.concurrency);
  }
  return saved;
}

export class RecoveryStateStore {
  constructor(file) {
    this.file = file;
    this.queue = Promise.resolve();
  }

  async load() {
    try { return JSON.parse(await fs.readFile(this.file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }

  async save(value) {
    this.queue = this.queue.then(async () => {
      value.updatedAt = new Date().toISOString();
      const dir = path.dirname(this.file);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const temp = path.join(dir, `.${path.basename(this.file)}.${process.pid}.${crypto.randomUUID()}.tmp`);
      try {
        await fs.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
        await fs.rename(temp, this.file);
      } finally {
        await fs.rm(temp, { force: true }).catch(() => {});
      }
    });
    return this.queue;
  }

  async clear() {
    await this.queue;
    await fs.rm(this.file, { force: true });
  }
}

class StatusWriter {
  constructor(file, log) {
    this.file = file;
    this.log = log;
    this.value = {};
    this.queue = Promise.resolve();
    this.revision = 0;
  }

  async init() {
    try { this.value = JSON.parse(await fs.readFile(this.file, 'utf8')); }
    catch { this.value = {}; }
    this.revision = Number(this.value.revision || 0);
  }

  async write(update) {
    this.queue = this.queue.then(async () => {
      this.revision += 1;
      this.value = { ...this.value, ...update, revision: this.revision, updatedAt: new Date().toISOString() };
      const dir = path.dirname(this.file);
      await fs.mkdir(dir, { recursive: true });
      const temp = path.join(dir, `.${path.basename(this.file)}.${process.pid}.${crypto.randomUUID()}.tmp`);
      try {
        await fs.writeFile(temp, `${JSON.stringify(this.value, null, 2)}\n`, { mode: 0o644 });
        await fs.rename(temp, this.file);
      } finally {
        await fs.rm(temp, { force: true }).catch(() => {});
      }
    }).catch((error) => this.log(`unable to update status: ${error.message}`));
    return this.queue;
  }
}

function recoverySnapshot(state, config) {
  const now = Date.now();
  const slots = state.slots.map((slot) => ({
    id: slot.id,
    taskId: slot.task.id,
    taskName: slot.task.name,
    status: slot.status,
    sessionId: slot.sessionId,
    client: slot.client,
    cliVersion: slot.cliVersion,
    pid: slot.pid,
    launchCount: slot.launchCount,
    restartCount: slot.restartCount,
    sessionCreatedAt: slot.sessionCreatedAt,
    sessionAgeSeconds: slot.sessionCreatedAt ? Math.max(0, Math.floor((now - Date.parse(slot.sessionCreatedAt)) / 1000)) : null,
    sessionFailureCount: slot.sessionFailureCount,
    sessionRotationCount: slot.sessionRotationCount,
    lastSessionRotationAt: slot.lastSessionRotationAt,
    startedAt: slot.startedAt,
    endedAt: slot.endedAt,
    globalWait: slot.globalWait || null,
    globalLimits: slot.globalLimits || null,
    elapsedSeconds: slot.startedAt && slot.status === 'running' ? Math.max(0, Math.floor((now - Date.parse(slot.startedAt)) / 1000)) : null,
    lastCategory: slot.lastCategory,
    lastError: slot.lastError
  }));
  return {
    generationId: state.generationId,
    backend: 'codex-tui',
    recoveryLatched: state.recoveryLatched,
    activeWorkers: slots.filter((slot) => slot.status === 'running').length,
    targetWorkers: state.recoveryLatched ? config.concurrency : 1,
    concurrencyLimit: config.concurrency,
    launched: state.batch.launches,
    maxLaunches: config.maxLaunches,
    totalLaunches: state.totalLaunches,
    batchStartedAt: new Date(state.batch.startedAt).toISOString(),
    batchDeadlineAt: new Date(state.batch.startedAt + config.maxSeconds * 1000).toISOString(),
    pauseUntil: state.batch.pauseUntil ? new Date(state.batch.pauseUntil).toISOString() : null,
    pauseCategory: state.batch.pauseCategory || null,
    slots,
    workers: slots
  };
}

function legacyActionFor(category, config) {
  const actions = config.actions || {};
  if (category === 'rate_limit') return actions.rate_limit || 'refill';
  if (category === 'auth') return actions.auth || 'refill';
  if (category === 'client_forbidden') return actions.client_forbidden || 'refill';
  if (category === 'client_mismatch') return actions.local || 'refill';
  if (category === 'local') return actions.local || 'refill';
  if (category === 'session_missing') return 'refill';
  return actions[category] || actions.unknown || 'refill';
}

function actionFor(category, config) {
  if (category === 'session_missing') return 'refill';
  const key = category === 'client_mismatch' ? 'local' : category;
  if (config.pauseEnabled && Object.hasOwn(config.pauseEnabled, key)) {
    return config.pauseEnabled[key] ? 'pause' : 'refill';
  }
  return legacyActionFor(category, config) === 'pause' ? 'pause' : 'refill';
}

function pauseSecondsFor(category, config) {
  const key = category === 'client_mismatch' ? 'local' : category;
  const value = config.pauseSeconds?.[key];
  return Number.isInteger(value) && value > 0 ? value : 0;
}

async function abortWorkers(active) {
  for (const entry of active.values()) entry.controller.abort();
  await Promise.allSettled([...active.values()].map((entry) => entry.promise));
  active.clear();
}

export async function runRecoverySession({
  tasks,
  recentContents = new Set(),
  todayTaskIds = new Set(),
  config,
  runWorker,
  status = async () => {},
  log = () => {},
  signal,
  hardDeadlineMs,
  randomInt = randomInteger,
  stateStore = null,
  initialState = null,
  deleteSession = null
}) {
  let state = normalizeState(initialState || await stateStore?.load(), tasks, config, todayTaskIds, randomInt);
  const active = new Map();
  let terminal = false;

  async function publish(extra = {}) {
    await stateStore?.save(state);
    await status({ phase: state.phase, recovery: recoverySnapshot(state, config), ...extra });
  }

  function fillLatchedSlots() {
    if (!state.recoveryLatched) return;
    while (state.slots.length < config.concurrency) {
      const task = state.reservedTasks[state.slots.length];
      if (!task) throw new Error('saved recovery task reservation is incomplete');
      state.slots.push(newSlot(task, state.slots.length));
    }
  }

  async function resetBatchWindow() {
    state.batch = { startedAt: Date.now(), launches: 0, pauseUntil: null, pauseCategory: null };
    state.phase = state.recoveryLatched ? 'recovery_pool' : 'primary_probe';
    await publish();
    return true;
  }

  async function enterPause(category) {
    const seconds = pauseSecondsFor(category, config);
    if (seconds <= 0) return resetBatchWindow();
    await abortWorkers(active);
    for (const slot of state.slots) {
      if (slot.status === 'running') slot.status = 'waiting';
      slot.pid = null;
    }
    state.phase = 'error_pause';
    state.batch.pauseUntil = Date.now() + seconds * 1000;
    state.batch.pauseCategory = category;
    log(`${category} pause for ${seconds}s; fixed slots and sessions are retained`);
    await publish();
    try { await sleep(Math.min(seconds * 1000, Math.max(0, hardDeadlineMs - Date.now())), signal); }
    catch (error) { if (error.code !== 'ABORT_ERR') throw error; }
    if (signal?.aborted || Date.now() >= hardDeadlineMs) return false;
    state.batch = { startedAt: Date.now(), launches: 0, pauseUntil: null, pauseCategory: null };
    state.phase = state.recoveryLatched ? 'recovery_pool' : 'primary_probe';
    await publish();
    return true;
  }

  function pruneLaunches(now) {
    state.launchTimestamps = state.launchTimestamps.filter((value) => value > now - 60_000);
  }

  function nextLaunchDelay(now) {
    pruneLaunches(now);
    if (state.launchTimestamps.length < config.maxStartsPerMinute) return 0;
    return Math.max(1, state.launchTimestamps[0] + 60_000 - now);
  }

  function sessionNeedsRotation(slot, now = Date.now()) {
    if (!slot.sessionId || !slot.sessionCreatedAt || config.sessionRotationSeconds <= 0) return false;
    const createdAt = Date.parse(slot.sessionCreatedAt);
    return Number.isFinite(createdAt) && now - createdAt >= config.sessionRotationSeconds * 1000;
  }

  async function rotateSessionIfNeeded(slot) {
    if (!sessionNeedsRotation(slot)) return false;
    const oldSessionId = slot.sessionId;
    const oldSessionFile = slot.sessionFile;
    if (typeof deleteSession === 'function') {
      try {
        await deleteSession({ sessionId: oldSessionId, sessionFile: oldSessionFile, generationId: state.generationId, slotId: slot.id });
        log(`${slot.id} rotated stale Codex session ${oldSessionId} after ${config.sessionRotationSeconds}s without a valid result`);
      } catch (error) {
        log(`${slot.id} could not delete stale Codex session ${oldSessionId}: ${clampText(error.message)}`);
      }
    } else {
      log(`${slot.id} rotated stale Codex session ${oldSessionId} without a delete callback`);
    }
    slot.sessionId = null;
    slot.sessionFile = null;
    slot.client = null;
    slot.cliVersion = null;
    slot.sessionCreatedAt = null;
    slot.sessionFailureCount = 0;
    slot.sessionRotationCount += 1;
    slot.lastSessionRotationAt = new Date().toISOString();
    await publish();
    return true;
  }

  async function launch(slot) {
    const now = Date.now();
    const controller = new AbortController();
    const relayAbort = () => controller.abort();
    signal?.addEventListener('abort', relayAbort, { once: true });
    slot.status = 'running';
    slot.pid = null;
    slot.startedAt = new Date(now).toISOString();
    if (slot.sessionId && !slot.sessionCreatedAt) slot.sessionCreatedAt = slot.startedAt;
    slot.endedAt = null;
    slot.globalWait = null;
    slot.lastError = null;
    slot.launchCount += 1;
    slot.restartCount = Math.max(0, slot.launchCount - 1);
    state.batch.launches += 1;
    state.totalLaunches += 1;
    state.launchTimestamps.push(now);
    await publish();
    const task = { ...slot.task, prompt: buildPrompt(slot.task, config.maxOutputChars) };
    const promise = runWorker(task, {
      slotId: slot.id,
      workerId: slot.id,
      generationId: state.generationId,
      sessionId: slot.sessionId,
      sessionFile: slot.sessionFile,
      signal: controller.signal,
      onState: async (update) => {
        const previousSessionId = slot.sessionId;
        Object.assign(slot, update);
        if (slot.sessionId && slot.sessionId !== previousSessionId) {
          slot.sessionCreatedAt = update.sessionCreatedAt || new Date().toISOString();
          slot.sessionFailureCount = 0;
        }
        await publish();
      }
    }).then((result) => ({ slot, result }), (error) => ({
      slot,
      result: { status: 'error', category: 'local', detail: clampText(error.message) }
    })).finally(() => signal?.removeEventListener('abort', relayAbort));
    active.set(slot.id, { controller, promise });
  }

  await publish();
  if (state.winner) return { kind: 'success', generationId: state.generationId, ...state.winner };

  try {
    while (!signal?.aborted && Date.now() < hardDeadlineMs) {
      fillLatchedSlots();
      const now = Date.now();
      const batchExpired = now >= state.batch.startedAt + config.maxSeconds * 1000;
      const launchCapReached = state.batch.launches >= config.maxLaunches;
      if (batchExpired) {
        await resetBatchWindow();
        continue;
      }

      const target = state.recoveryLatched ? config.concurrency : 1;
      let available = state.slots
        .filter((slot) => slot.status === 'waiting' && !active.has(slot.id))
        .sort((left, right) => left.launchCount - right.launchCount || left.id.localeCompare(right.id));
      while (active.size < target && available.length && state.batch.launches < config.maxLaunches) {
        const delay = nextLaunchDelay(Date.now());
        if (delay > 0) break;
        const slot = available.shift();
        if (state.recoveryLatched && state.batch.launches > 0 && config.staggerMaxSeconds > 0) {
          const stagger = randomInt(config.staggerMinSeconds, config.staggerMaxSeconds) * 1000;
          if (Date.now() + stagger >= hardDeadlineMs) break;
          try { await sleep(stagger, signal); }
          catch (error) { if (error.code === 'ABORT_ERR') break; throw error; }
        }
        if (signal?.aborted || Date.now() >= hardDeadlineMs) break;
        await rotateSessionIfNeeded(slot);
        await launch(slot);
      }

      if (!active.size) {
        if (launchCapReached || state.batch.launches >= config.maxLaunches) {
          await resetBatchWindow();
          continue;
        }
        const delay = Math.min(nextLaunchDelay(Date.now()) || 100, Math.max(1, hardDeadlineMs - Date.now()));
        try { await sleep(delay, signal); }
        catch (error) { if (error.code !== 'ABORT_ERR') throw error; }
        continue;
      }

      const outcome = await Promise.race([...active.values()].map((entry) => entry.promise));
      active.delete(outcome.slot.id);
      const { slot, result } = outcome;
      slot.pid = null;
      slot.endedAt = new Date().toISOString();
      slot.globalWait = null;
      const previousSessionId = slot.sessionId;
      if (result.sessionId) slot.sessionId = result.sessionId;
      if (result.sessionFile) slot.sessionFile = result.sessionFile;
      if (slot.sessionId && slot.sessionId !== previousSessionId) {
        slot.sessionCreatedAt = result.sessionCreatedAt || slot.sessionCreatedAt || slot.startedAt || new Date().toISOString();
        slot.sessionFailureCount = 0;
      }

      let category = result.category || 'unknown';
      let content = '';
      if (result.status === 'success') {
        content = cleanContent(result.raw);
        if (!isValidContent(content, config.maxOutputChars)) category = 'invalid_content';
        else if (recentContents.has(content)) category = 'duplicate';
        else {
          terminal = true;
          slot.status = 'success';
          slot.lastCategory = null;
          slot.lastError = null;
          for (const entry of active.values()) entry.controller.abort();
          await Promise.allSettled([...active.values()].map((entry) => entry.promise));
          for (const other of state.slots) {
            if (other.id !== slot.id && other.status === 'running') other.status = 'cancelled';
            other.pid = null;
          }
          active.clear();
          state.phase = 'winner_pending';
          state.winner = { task: { ...slot.task }, content, slotId: slot.id, completedAt: new Date().toISOString() };
          await publish();
          return { kind: 'success', generationId: state.generationId, ...state.winner };
        }
      }

      slot.status = 'waiting';
      slot.sessionFailureCount = Number(slot.sessionFailureCount || 0) + 1;
      slot.lastCategory = category;
      slot.lastError = clampText(result.detail || (category === 'duplicate' ? 'duplicate recent content' : 'invalid generated content'));
      if (category === 'session_missing' || category === 'client_mismatch') {
        slot.sessionId = null;
        slot.sessionFile = null;
        slot.client = null;
        slot.cliVersion = null;
        slot.sessionCreatedAt = null;
        slot.sessionFailureCount = 0;
      }
      const action = actionFor(category, config);
      if (action === 'stop') {
        terminal = true;
        state.phase = category === 'auth' ? 'auth_failure' : category === 'client_forbidden' ? 'client_forbidden' : 'policy_stop';
        await publish({ lastError: slot.lastError });
        const kind = category === 'auth' ? 'auth' : category === 'client_forbidden' ? 'client_forbidden' : 'stop';
        return { kind, category, detail: slot.lastError };
      }

      if (!state.recoveryLatched) {
        state.recoveryLatched = true;
        state.phase = 'recovery_pool';
        fillLatchedSlots();
      }
      await publish({ lastError: slot.lastError });
      if (action === 'pause') {
        if (!await enterPause(category)) break;
      }
    }
  } finally {
    await abortWorkers(active);
    if (!terminal) {
      for (const slot of state.slots) {
        if (slot.status === 'running') slot.status = 'waiting';
        slot.pid = null;
      }
      state.phase = signal?.aborted ? 'stopped' : 'window_closed';
      await publish();
    }
  }
  return { kind: signal?.aborted ? 'stopped' : 'deadline', generationId: state.generationId };
}

function envInteger(name, fallback, min, max) {
  const raw = process.env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return value;
}

function envBoolean(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (raw === '1') return true;
  if (raw === '0') return false;
  throw new Error(`${name} must be 0 or 1`);
}

function envChoice(name, fallback, choices) {
  const value = process.env[name] || fallback;
  if (!choices.has(value)) throw new Error(`${name} has an unsupported value`);
  return value;
}

function loadRuntimeConfig() {
  const pauseEnabled = {
    network: envBoolean('NETWORK_ERROR_PAUSE_ENABLED', false),
    timeout: envBoolean('TIMEOUT_ERROR_PAUSE_ENABLED', false),
    server: envBoolean('SERVER_ERROR_PAUSE_ENABLED', false),
    invalid_content: envBoolean('INVALID_CONTENT_PAUSE_ENABLED', false),
    duplicate: envBoolean('DUPLICATE_CONTENT_PAUSE_ENABLED', false),
    unknown: envBoolean('UNKNOWN_ERROR_PAUSE_ENABLED', false),
    rate_limit: envBoolean('RATE_LIMIT_ERROR_PAUSE_ENABLED', false),
    client_forbidden: envBoolean('CLIENT_FORBIDDEN_ERROR_PAUSE_ENABLED', false),
    auth: envBoolean('AUTH_ERROR_PAUSE_ENABLED', false),
    local: envBoolean('LOCAL_ERROR_PAUSE_ENABLED', false)
  };
  const pauseSeconds = {
    network: envInteger('NETWORK_ERROR_PAUSE_SECONDS', 0, 0, 86400),
    timeout: envInteger('TIMEOUT_ERROR_PAUSE_SECONDS', 0, 0, 86400),
    server: envInteger('SERVER_ERROR_PAUSE_SECONDS', 0, 0, 86400),
    invalid_content: envInteger('INVALID_CONTENT_PAUSE_SECONDS', 0, 0, 86400),
    duplicate: envInteger('DUPLICATE_CONTENT_PAUSE_SECONDS', 0, 0, 86400),
    unknown: envInteger('UNKNOWN_ERROR_PAUSE_SECONDS', 0, 0, 86400),
    rate_limit: envInteger('RATE_LIMIT_ERROR_PAUSE_SECONDS', 0, 0, 86400),
    client_forbidden: envInteger('CLIENT_FORBIDDEN_ERROR_PAUSE_SECONDS', 0, 0, 86400),
    auth: envInteger('AUTH_ERROR_PAUSE_SECONDS', 0, 0, 86400),
    local: envInteger('LOCAL_ERROR_PAUSE_SECONDS', 0, 0, 86400)
  };
  const config = {
    concurrency: envInteger('RECOVERY_CONCURRENCY', 3, 1, 10),
    maxLaunches: envInteger('RECOVERY_MAX_LAUNCHES', 30, 1, 100),
    maxSeconds: envInteger('RECOVERY_MAX_SECONDS', 300, 30, 3600),
    pauseMinSeconds: envInteger('RECOVERY_PAUSE_MIN_SECONDS', 5, 1, 3600),
    pauseMaxSeconds: envInteger('RECOVERY_PAUSE_MAX_SECONDS', 20, 1, 3600),
    staggerMinSeconds: envInteger('WORKER_STAGGER_MIN_SECONDS', 1, 0, 60),
    staggerMaxSeconds: envInteger('WORKER_STAGGER_MAX_SECONDS', 3, 0, 60),
    maxStartsPerMinute: envInteger('MAX_WORKER_STARTS_PER_MINUTE', 10, 1, 600),
    sessionRotationSeconds: envInteger('SESSION_ROTATION_SECONDS', 60, 0, 86400),
    taskMode: envChoice('RECOVERY_TASK_MODE', 'distinct', TASK_MODES),
    avoidTodaySuccessfulTasks: envBoolean('AVOID_TODAY_SUCCESSFUL_TASKS', true),
    maxOutputChars: envInteger('MAX_OUTPUT_CHARS', 80, 1, 10000),
    recentDedupCount: envInteger('RECENT_DEDUP_COUNT', 100, 1, 10000),
    rateLimitPauseMinSeconds: envInteger('RATE_LIMIT_PAUSE_MIN_SECONDS', 60, 1, 3600),
    rateLimitPauseMaxSeconds: envInteger('RATE_LIMIT_PAUSE_MAX_SECONDS', 180, 1, 3600),
    actions: {
      network: envChoice('NETWORK_ERROR_ACTION', 'refill', ACTIONS),
      timeout: envChoice('TIMEOUT_ERROR_ACTION', 'refill', ACTIONS),
      server: envChoice('SERVER_ERROR_ACTION', 'refill', ACTIONS),
      invalid_content: envChoice('INVALID_CONTENT_ACTION', 'refill', ACTIONS),
      duplicate: envChoice('DUPLICATE_CONTENT_ACTION', 'refill', ACTIONS),
      unknown: envChoice('UNKNOWN_ERROR_ACTION', 'pause', ACTIONS),
      rate_limit: envChoice('RATE_LIMIT_ERROR_ACTION', 'pause', ACTIONS),
      client_forbidden: envChoice('CLIENT_FORBIDDEN_ERROR_ACTION', 'stop', ACTIONS),
      auth: envChoice('AUTH_ERROR_ACTION', 'stop', ACTIONS),
      local: envChoice('LOCAL_ERROR_ACTION', 'refill', ACTIONS)
    },
    pauseEnabled,
    pauseSeconds
  };
  if (config.pauseMinSeconds > config.pauseMaxSeconds) throw new Error('recovery pause minimum cannot exceed maximum');
  if (config.rateLimitPauseMinSeconds > config.rateLimitPauseMaxSeconds) throw new Error('rate limit pause minimum cannot exceed maximum');
  if (config.staggerMinSeconds > config.staggerMaxSeconds) throw new Error('worker stagger minimum cannot exceed maximum');
  if (config.maxLaunches < config.concurrency) throw new Error('recovery max launches must allow one complete pool');
  if (config.maxSeconds < envInteger('CODEX_TIMEOUT_SECONDS', 120, 1, 3600)) throw new Error('recovery max seconds cannot be shorter than the worker timeout');
  if (config.maxStartsPerMinute < config.concurrency) throw new Error('worker starts per minute cannot be lower than recovery concurrency');
  return config;
}

async function ownedSessionIds(state, workRoot) {
  const expectedRoot = path.resolve(workRoot, state.generationId);
  const ids = [];
  for (const slot of state.slots) {
    if (!slot.sessionId || !slot.sessionFile) continue;
    const meta = await inspectSession(slot.sessionFile).catch(() => null);
    if (!meta) continue;
    const relative = path.relative(expectedRoot, path.resolve(meta.cwd || ''));
    if (meta.id !== slot.sessionId || meta.originator !== 'codex-tui' || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`refusing to delete unverified Codex session ${slot.sessionId}`);
    }
    ids.push(slot.sessionId);
  }
  return [...new Set(ids)];
}

async function finalizeGeneration({ generationId, stateStore, runner, writer }) {
  const state = await stateStore.load();
  if (!state) return;
  if (state.generationId !== generationId || !state.winner) throw new Error('recovery generation is not ready to finalize');
  const sessionIds = await ownedSessionIds(state, runner.workRoot);
  await runner.deleteSessions(sessionIds);
  await runner.removeGenerationWork(generationId);
  await stateStore.clear();
  await writer.write({ phase: 'success', recovery: null, lastError: null });
}

async function runCli() {
  const log = (message) => process.stderr.write(`[recovery ${new Date().toISOString()}] ${message}\n`);
  const config = loadRuntimeConfig();
  const taskFile = process.env.TASK_FILE || '/root/codex_task_types.txt';
  const historyFile = process.env.HISTORY_FILE || '/root/codex_task_history.tsv';
  const statusFile = process.env.STATUS_FILE || '/run/codex-poem/status.json';
  const stateFile = process.env.RECOVERY_STATE_FILE || '/root/.local/state/codex-poem/recovery.json';
  const tuiWorkRoot = process.env.CODEX_TUI_WORK_DIR || '/root/.local/state/codex-poem/tui';
  const sessionsRoot = process.env.CODEX_SESSIONS_DIR || defaultSessionsRoot();
  const codexBin = process.env.CODEX_BIN || 'codex';
  const timeoutSeconds = envInteger('CODEX_TIMEOUT_SECONDS', 120, 1, 3600);
  const writer = new StatusWriter(statusFile, log);
  const stateStore = new RecoveryStateStore(stateFile);
  await writer.init();
  const runner = createCodexTuiRunner({
    codexBin,
    timeoutSeconds,
    sessionsRoot,
    workRoot: tuiWorkRoot,
    classifyFailure,
    log
  });
  const deleteOwnedSession = async ({ sessionId, sessionFile, generationId }) => {
    const ids = await ownedSessionIds({ generationId, slots: [{ sessionId, sessionFile }] }, runner.workRoot);
    if (!ids.length) throw new Error(`refusing to delete unverified Codex session ${sessionId}`);
    await runner.deleteSession(sessionId);
  };

  if (process.argv[2] === '--finalize') {
    const generationId = process.argv[3];
    if (!generationId) throw new Error('--finalize requires a generation id');
    await finalizeGeneration({ generationId, stateStore, runner, writer });
    return EXIT.SUCCESS;
  }

  const hardDeadlineEpoch = envInteger('RECOVERY_HARD_DEADLINE_EPOCH', Math.floor(Date.now() / 1000) + config.maxSeconds, 1, Number.MAX_SAFE_INTEGER);
  const hardDeadlineMs = hardDeadlineEpoch * 1000;
  const [taskText, historyText] = await Promise.all([
    fs.readFile(taskFile, 'utf8'),
    fs.readFile(historyFile, 'utf8').catch((error) => error.code === 'ENOENT' ? '' : Promise.reject(error))
  ]);
  const tasks = parseTasks(taskText);
  const history = parseHistory(historyText, config.recentDedupCount);
  const saved = await stateStore.load();
  if (saved?.winner) {
    if (historyHasWinner(historyText, saved.winner)) {
      await finalizeGeneration({ generationId: saved.generationId, stateStore, runner, writer });
      return EXIT.ALREADY_COMMITTED;
    }
    process.stdout.write(`${saved.generationId}\t${saved.winner.task.id}\t${saved.winner.task.name}\t${saved.winner.content}\n`);
    return EXIT.SUCCESS;
  }

  const abortController = new AbortController();
  const abort = () => abortController.abort();
  process.once('SIGTERM', abort);
  process.once('SIGINT', abort);
  try {
    const result = await runRecoverySession({
      tasks,
      recentContents: history.recentContents,
      todayTaskIds: history.todayTaskIds,
      config,
      runWorker: runner.run,
      status: (update) => writer.write(update),
      log,
      signal: abortController.signal,
      hardDeadlineMs,
      stateStore,
      initialState: saved,
      deleteSession: deleteOwnedSession
    });
    if (result.kind === 'success') {
      process.stdout.write(`${result.generationId}\t${result.task.id}\t${result.task.name}\t${result.content}\n`);
      return EXIT.SUCCESS;
    }
    if (result.kind === 'client_forbidden') return EXIT.CLIENT_FORBIDDEN;
    if (result.kind === 'auth') return EXIT.AUTH_FAILURE;
    if (result.kind === 'stop') return EXIT.POLICY_STOP;
    return EXIT.WINDOW_CLOSED;
  } finally {
    process.removeListener('SIGTERM', abort);
    process.removeListener('SIGINT', abort);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await runCli(); }
  catch (error) {
    process.stderr.write(`[recovery ${new Date().toISOString()}] fatal: ${error.stack || error.message}\n`);
    process.exitCode = 1;
  }
}
