import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite, readText } from './storage.mjs';

const RECORD_VERSION = 1;
const LOCK_STALE_MS = 120_000;
const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function apiError(message, statusCode = 400, apiCode = 'INVALID_HISTORY') {
  return Object.assign(new Error(message), { statusCode, apiCode });
}

export function validHistoryDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(String(value || ''))) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function shanghaiParts(value) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(value);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

function shanghaiDate(value) {
  const parts = shanghaiParts(value);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function shanghaiTimestamp(value) {
  const parts = shanghaiParts(value);
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

function cleanLine(value, field, max = 10_000) {
  if (typeof value !== 'string') throw apiError(`${field} must be a string`);
  const text = value.trim().replace(/[\t\r\n]+/gu, ' ');
  if (!text || text.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) throw apiError(`${field} is invalid`);
  return text;
}

function normalizeTaskId(value) {
  const taskId = Number(value);
  if (!Number.isSafeInteger(taskId) || taskId < 1 || taskId > 1_000_000_000) throw apiError('taskId is invalid');
  return taskId;
}

function selectedHistoryIds(ids) {
  const unique = [...new Set(Array.isArray(ids) ? ids : [])];
  if (!unique.length || unique.length > 500) throw apiError('select 1 to 500 history records');
  if (unique.some((id) => !/^[a-zA-Z0-9-]{8,100}$/u.test(String(id || '')))) throw apiError('record id is invalid');
  return unique;
}

function normalizeHistoryFilter({ date = '', query = '' } = {}) {
  const normalizedDate = String(date || '').trim();
  if (normalizedDate && !validHistoryDate(normalizedDate)) throw apiError('date must use YYYY-MM-DD format');
  const normalizedQuery = String(query || '').trim().toLocaleLowerCase('zh-CN');
  if (normalizedQuery.length > 200) throw apiError('history query is too long');
  return { date: normalizedDate, query: normalizedQuery };
}

function historyRecordMatches(record, query) {
  if (!query) return true;
  const haystack = `${record.taskId}\n${record.taskName}\n${record.content}\n${record.accountName}\n${record.model}`.toLocaleLowerCase('zh-CN');
  return haystack.includes(query);
}

function recordFileName(date) {
  if (!validHistoryDate(date)) throw apiError('date must use YYYY-MM-DD format');
  return `${date}.jsonl`;
}

export function historyPaths(accountRoot) {
  const root = path.join(accountRoot, 'history');
  return Object.freeze({
    root,
    records: path.join(root, 'records'),
    trash: path.join(root, 'trash'),
    audit: path.join(root, 'audit.jsonl'),
    migration: path.join(root, 'migration.json'),
    lock: path.join(root, '.lock'),
    legacy: path.join(accountRoot, 'history.tsv'),
    output: path.join(accountRoot, 'output')
  });
}

async function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

async function acquireLock(lock, timeoutMs = 15_000) {
  const started = Date.now();
  while (true) {
    try {
      await fs.mkdir(lock, { mode: 0o700 });
      await fs.writeFile(path.join(lock, 'owner.json'), `${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })}\n`, { mode: 0o600 });
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let stale = false;
      try {
        const [owner, stats] = await Promise.all([
          fs.readFile(path.join(lock, 'owner.json'), 'utf8').then(JSON.parse).catch(() => ({})),
          fs.stat(lock)
        ]);
        stale = Date.now() - stats.mtimeMs > LOCK_STALE_MS && !(await processAlive(Number(owner.pid)));
      } catch { stale = true; }
      if (stale) { await fs.rm(lock, { recursive: true, force: true }); continue; }
      if (Date.now() - started >= timeoutMs) throw apiError('history is busy, retry shortly', 409, 'HISTORY_BUSY');
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  }
}

async function withLock(lock, task) {
  await acquireLock(lock);
  try { return await task(); }
  finally { await fs.rm(lock, { recursive: true, force: true }); }
}

async function readJsonLines(file) {
  const text = await readText(file);
  if (!text.trim()) return [];
  return text.split(/\r?\n/u).filter(Boolean).map((line, index) => {
    try { return JSON.parse(line); }
    catch { throw apiError(`history file is invalid at line ${index + 1}`, 500, 'HISTORY_CORRUPT'); }
  });
}

async function writeJsonLines(file, values) {
  const text = values.length ? `${values.map((value) => JSON.stringify(value)).join('\n')}\n` : '';
  await atomicWrite(file, text, 0o600);
}

async function listJsonFiles(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error) => error.code === 'ENOENT' ? [] : Promise.reject(error));
  return entries.filter((entry) => entry.isFile() && /^\d{4}-\d{2}-\d{2}\.jsonl$/u.test(entry.name)).map((entry) => path.join(directory, entry.name)).sort();
}

function snapshotAccount(account) {
  return {
    accountId: account.id,
    accountName: account.name,
    keyFingerprint: account.keyFingerprint || null,
    baseUrl: account.baseUrl,
    model: account.model,
    cliVersion: account.cliVersion || null
  };
}

function deterministicLegacyId(accountId, line, index) {
  return `legacy-${crypto.createHash('sha256').update(`${accountId}\0${index}\0${line}`).digest('hex').slice(0, 32)}`;
}

function publicRecord(record, account) {
  return {
    ...record,
    accountId: record.accountId || account.id,
    accountName: account.name,
    currentKeyFingerprint: account.keyFingerprint || null
  };
}

export class AccountHistoryStore {
  constructor({ accountRoot, account, now = () => new Date(), randomUUID = () => crypto.randomUUID() }) {
    if (!accountRoot || !account?.id) throw new Error('accountRoot and account are required');
    this.paths = historyPaths(accountRoot);
    this.account = account;
    this.now = now;
    this.randomUUID = randomUUID;
  }

  async init() {
    await Promise.all([
      fs.mkdir(this.paths.records, { recursive: true, mode: 0o700 }),
      fs.mkdir(this.paths.trash, { recursive: true, mode: 0o700 }),
      fs.mkdir(this.paths.output, { recursive: true, mode: 0o700 })
    ]);
    await Promise.all([fs.chmod(this.paths.root, 0o700), fs.chmod(this.paths.records, 0o700), fs.chmod(this.paths.trash, 0o700)]);
    await this.ensureMigrated();
    return this;
  }

  async ensureMigrated() {
    try { await fs.access(this.paths.migration); return; } catch {}
    await withLock(this.paths.lock, async () => {
      try { await fs.access(this.paths.migration); return; } catch {}
      const legacyText = await readText(this.paths.legacy);
      const grouped = new Map();
      let count = 0;
      legacyText.split(/\r?\n/u).filter(Boolean).forEach((line, index) => {
        const [timestampText, dateText, taskIdText, taskName, ...contentParts] = line.split('\t');
        const timestamp = Number(timestampText);
        const taskId = Number(taskIdText);
        const content = contentParts.join('\t');
        if (!Number.isFinite(timestamp) || !validHistoryDate(dateText) || !Number.isSafeInteger(taskId) || !taskName || !content) return;
        const createdAt = new Date(timestamp * 1000);
        const record = {
          version: RECORD_VERSION,
          id: deterministicLegacyId(this.account.id, line, index),
          ...snapshotAccount(this.account),
          createdAt: createdAt.toISOString(),
          date: dateText,
          taskId,
          taskName,
          content,
          generationId: null,
          mode: 'legacy-import',
          revision: 1,
          updatedAt: null,
          edited: false
        };
        if (!grouped.has(dateText)) grouped.set(dateText, []);
        grouped.get(dateText).push(record);
        count += 1;
      });
      for (const [date, records] of grouped) {
        const file = path.join(this.paths.records, recordFileName(date));
        const existing = await readJsonLines(file);
        const ids = new Set(existing.map((record) => record.id));
        await writeJsonLines(file, [...existing, ...records.filter((record) => !ids.has(record.id))].sort((left, right) => left.createdAt.localeCompare(right.createdAt)));
      }
      await atomicWrite(this.paths.migration, `${JSON.stringify({ version: 1, migratedAt: this.now().toISOString(), legacyRecords: count }, null, 2)}\n`, 0o600);
      if (grouped.size) {
        await this.rebuildCompatibilityUnlocked();
        for (const date of grouped.keys()) await this.rebuildOutputUnlocked(date);
      }
    });
  }

  async all(directory = this.paths.records) {
    const files = await listJsonFiles(directory);
    return (await Promise.all(files.map(readJsonLines))).flat();
  }

  async list({ date = '', query = '', offset = 0, limit = 50, trash = false } = {}) {
    await this.initWithoutMigrationLoop();
    if (date && !validHistoryDate(date)) throw apiError('date must use YYYY-MM-DD format');
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw apiError('invalid history pagination');
    const normalizedQuery = String(query || '').trim().toLocaleLowerCase('zh-CN');
    if (normalizedQuery.length > 200) throw apiError('history query is too long');
    if (trash) await withLock(this.paths.lock, () => this.pruneExpiredTrashUnlocked());
    const filtered = await this.filtered({ date, query: normalizedQuery, trash });
    return { items: filtered.slice(offset, offset + limit).map((record) => publicRecord(record, this.account)), total: filtered.length, offset, limit };
  }

  async filtered({ date = '', query = '', trash = false } = {}) {
    await this.initWithoutMigrationLoop();
    const filter = normalizeHistoryFilter({ date, query });
    const directory = trash ? this.paths.trash : this.paths.records;
    const records = filter.date ? await readJsonLines(path.join(directory, recordFileName(filter.date))) : await this.all(directory);
    return records.filter((record) => historyRecordMatches(record, filter.query)).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async filteredFileStatesUnlocked(directory, filter) {
    const files = filter.date
      ? [path.join(directory, recordFileName(filter.date))]
      : await listJsonFiles(directory);
    return Promise.all(files.map(async (file) => {
      const records = await readJsonLines(file);
      return { file, records, selected: records.filter((record) => historyRecordMatches(record, filter.query)) };
    }));
  }

  async initWithoutMigrationLoop() {
    await Promise.all([
      fs.mkdir(this.paths.records, { recursive: true, mode: 0o700 }),
      fs.mkdir(this.paths.trash, { recursive: true, mode: 0o700 }),
      fs.mkdir(this.paths.output, { recursive: true, mode: 0o700 })
    ]);
    try { await fs.access(this.paths.migration); } catch { await this.ensureMigrated(); }
  }

  async stats() {
    await this.initWithoutMigrationLoop();
    const records = (await this.all()).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    const today = shanghaiDate(this.now());
    const latestRecord = records.at(-1);
    return {
      todayCount: records.filter((record) => record.date === today).length,
      latestRecord: latestRecord ? publicRecord(latestRecord, this.account) : null
    };
  }

  async append(input) {
    await this.initWithoutMigrationLoop();
    return withLock(this.paths.lock, async () => {
      const createdAt = input.createdAt ? new Date(input.createdAt) : this.now();
      if (Number.isNaN(createdAt.getTime())) throw apiError('createdAt is invalid');
      const record = {
        version: RECORD_VERSION,
        id: this.randomUUID(),
        ...snapshotAccount(this.account),
        createdAt: createdAt.toISOString(),
        date: shanghaiDate(createdAt),
        taskId: normalizeTaskId(input.taskId),
        taskName: cleanLine(input.taskName, 'taskName', 200),
        content: cleanLine(input.content, 'content'),
        generationId: input.generationId || null,
        mode: input.mode || 'serial',
        revision: 1,
        updatedAt: null,
        edited: false
      };
      const file = path.join(this.paths.records, recordFileName(record.date));
      const records = await readJsonLines(file);
      records.push(record);
      await writeJsonLines(file, records.sort((left, right) => left.createdAt.localeCompare(right.createdAt)));
      await this.auditUnlocked('created', { recordId: record.id, actor: input.actor || 'scheduler' });
      await this.rebuildCompatibilityUnlocked();
      await this.rebuildOutputUnlocked(record.date);
      return publicRecord(record, this.account);
    });
  }

  async findUnlocked(id, directory = this.paths.records) {
    if (!/^[a-zA-Z0-9-]{8,100}$/u.test(String(id || ''))) throw apiError('record id is invalid');
    for (const file of await listJsonFiles(directory)) {
      const records = await readJsonLines(file);
      const index = records.findIndex((record) => record.id === id);
      if (index >= 0) return { file, records, index, record: records[index] };
    }
    throw apiError('history record not found', 404, 'HISTORY_NOT_FOUND');
  }

  async update(id, input, { actor = 'panel', expectedRevision } = {}) {
    await this.initWithoutMigrationLoop();
    return withLock(this.paths.lock, async () => {
      const found = await this.findUnlocked(id);
      if (expectedRevision !== undefined && Number(expectedRevision) !== found.record.revision) throw apiError('history record changed; reload before saving', 409, 'HISTORY_REVISION_CONFLICT');
      const before = { ...found.record };
      const next = {
        ...found.record,
        taskId: normalizeTaskId(input.taskId),
        taskName: cleanLine(input.taskName, 'taskName', 200),
        content: cleanLine(input.content, 'content'),
        revision: Number(found.record.revision || 1) + 1,
        updatedAt: this.now().toISOString(),
        edited: true
      };
      found.records[found.index] = next;
      await writeJsonLines(found.file, found.records);
      await this.auditUnlocked('updated', { recordId: id, actor, before, after: next });
      await this.rebuildCompatibilityUnlocked();
      await this.rebuildOutputUnlocked(next.date);
      return publicRecord(next, this.account);
    });
  }

  async remove(id, { actor = 'panel' } = {}) {
    await this.initWithoutMigrationLoop();
    return withLock(this.paths.lock, async () => {
      const found = await this.findUnlocked(id);
      found.records.splice(found.index, 1);
      await writeJsonLines(found.file, found.records);
      const deleted = { ...found.record, deletedAt: this.now().toISOString(), deletedBy: actor };
      const trashFile = path.join(this.paths.trash, recordFileName(found.record.date));
      const trash = await readJsonLines(trashFile);
      trash.push(deleted);
      await writeJsonLines(trashFile, trash);
      await this.auditUnlocked('deleted', { recordId: id, actor });
      await this.rebuildCompatibilityUnlocked();
      await this.rebuildOutputUnlocked(found.record.date);
      return publicRecord(deleted, this.account);
    });
  }

  async removeMany(ids, options = {}) {
    const unique = selectedHistoryIds(ids);
    await this.initWithoutMigrationLoop();
    return withLock(this.paths.lock, async () => {
      const selected = new Set(unique);
      const activeFiles = [];
      const found = new Map();
      for (const file of await listJsonFiles(this.paths.records)) {
        const records = await readJsonLines(file);
        for (const record of records) {
          if (selected.has(record.id)) found.set(record.id, record);
        }
        activeFiles.push({ file, records });
      }
      const missing = unique.find((id) => !found.has(id));
      if (missing) throw apiError('history record not found', 404, 'HISTORY_NOT_FOUND');

      const deletedAt = this.now().toISOString();
      const actor = options.actor || 'panel';
      const trashByDate = new Map();
      for (const id of unique) {
        const record = found.get(id);
        if (!trashByDate.has(record.date)) {
          const file = path.join(this.paths.trash, recordFileName(record.date));
          trashByDate.set(record.date, { file, records: await readJsonLines(file) });
        }
        trashByDate.get(record.date).records.push({ ...record, deletedAt, deletedBy: actor });
      }

      for (const state of activeFiles) {
        const next = state.records.filter((record) => !selected.has(record.id));
        if (next.length !== state.records.length) await writeJsonLines(state.file, next);
      }
      for (const state of trashByDate.values()) await writeJsonLines(state.file, state.records);
      await this.auditUnlocked('batch-deleted', { recordIds: unique, actor });
      await this.rebuildCompatibilityUnlocked();
      for (const date of trashByDate.keys()) await this.rebuildOutputUnlocked(date);
      return unique.map((id) => publicRecord({ ...found.get(id), deletedAt, deletedBy: actor }, this.account));
    });
  }

  async removeFiltered({ date = '', query = '', actor = 'panel' } = {}) {
    const filter = normalizeHistoryFilter({ date, query });
    await this.initWithoutMigrationLoop();
    return withLock(this.paths.lock, async () => {
      const activeFiles = await this.filteredFileStatesUnlocked(this.paths.records, filter);
      const selected = activeFiles.flatMap((state) => state.selected);
      if (!selected.length) return { count: 0 };

      const selectedIds = new Set(selected.map((record) => record.id));
      const deletedAt = this.now().toISOString();
      const trashByDate = new Map();
      for (const record of selected) {
        if (!trashByDate.has(record.date)) {
          const file = path.join(this.paths.trash, recordFileName(record.date));
          trashByDate.set(record.date, { file, records: await readJsonLines(file) });
        }
        trashByDate.get(record.date).records.push({ ...record, deletedAt, deletedBy: actor });
      }

      for (const state of activeFiles) {
        if (state.selected.length) await writeJsonLines(state.file, state.records.filter((record) => !selectedIds.has(record.id)));
      }
      for (const state of trashByDate.values()) await writeJsonLines(state.file, state.records);
      await this.auditUnlocked('filtered-deleted', { count: selected.length, filter, actor });
      await this.rebuildCompatibilityUnlocked();
      for (const affectedDate of trashByDate.keys()) await this.rebuildOutputUnlocked(affectedDate);
      return { count: selected.length };
    });
  }

  async restore(id, { actor = 'panel' } = {}) {
    await this.initWithoutMigrationLoop();
    return withLock(this.paths.lock, async () => {
      const found = await this.findUnlocked(id, this.paths.trash);
      const restored = { ...found.record };
      delete restored.deletedAt;
      delete restored.deletedBy;
      restored.revision = Number(restored.revision || 1) + 1;
      restored.updatedAt = this.now().toISOString();
      const activeFile = path.join(this.paths.records, recordFileName(restored.date));
      const active = await readJsonLines(activeFile);
      if (active.some((record) => record.id === id)) throw apiError('history record already exists', 409, 'HISTORY_ALREADY_EXISTS');
      found.records.splice(found.index, 1);
      await writeJsonLines(found.file, found.records);
      active.push(restored);
      await writeJsonLines(activeFile, active.sort((left, right) => left.createdAt.localeCompare(right.createdAt)));
      await this.auditUnlocked('restored', { recordId: id, actor });
      await this.rebuildCompatibilityUnlocked();
      await this.rebuildOutputUnlocked(restored.date);
      return publicRecord(restored, this.account);
    });
  }

  async restoreMany(ids, options = {}) {
    const unique = selectedHistoryIds(ids);
    await this.initWithoutMigrationLoop();
    return withLock(this.paths.lock, async () => {
      const selected = new Set(unique);
      const trashFiles = [];
      const found = new Map();
      for (const file of await listJsonFiles(this.paths.trash)) {
        const records = await readJsonLines(file);
        for (const record of records) {
          if (selected.has(record.id)) found.set(record.id, record);
        }
        trashFiles.push({ file, records });
      }
      const missing = unique.find((id) => !found.has(id));
      if (missing) throw apiError('history record not found', 404, 'HISTORY_NOT_FOUND');

      // Load all active records before writing, so an ID collision cannot partially restore a selection.
      const activeByDate = new Map();
      const activeIds = new Set();
      for (const file of await listJsonFiles(this.paths.records)) {
        const records = await readJsonLines(file);
        const date = path.basename(file, '.jsonl');
        activeByDate.set(date, { file, records });
        for (const record of records) activeIds.add(record.id);
      }
      const existing = unique.find((id) => activeIds.has(id));
      if (existing) throw apiError('history record already exists', 409, 'HISTORY_ALREADY_EXISTS');

      const actor = options.actor || 'panel';
      const restoredAt = this.now().toISOString();
      const restored = new Map();
      for (const id of unique) {
        const record = { ...found.get(id) };
        delete record.deletedAt;
        delete record.deletedBy;
        record.revision = Number(record.revision || 1) + 1;
        record.updatedAt = restoredAt;
        restored.set(id, record);
        if (!activeByDate.has(record.date)) {
          const file = path.join(this.paths.records, recordFileName(record.date));
          activeByDate.set(record.date, { file, records: await readJsonLines(file) });
        }
        activeByDate.get(record.date).records.push(record);
      }

      for (const state of trashFiles) {
        const next = state.records.filter((record) => !selected.has(record.id));
        if (next.length !== state.records.length) await writeJsonLines(state.file, next);
      }
      const affectedDates = new Set([...restored.values()].map((record) => record.date));
      for (const date of affectedDates) {
        const state = activeByDate.get(date);
        await writeJsonLines(state.file, state.records.sort((left, right) => left.createdAt.localeCompare(right.createdAt)));
      }
      await this.auditUnlocked('batch-restored', { recordIds: unique, actor });
      await this.rebuildCompatibilityUnlocked();
      for (const date of affectedDates) await this.rebuildOutputUnlocked(date);
      return unique.map((id) => publicRecord(restored.get(id), this.account));
    });
  }

  async restoreFiltered({ date = '', query = '', actor = 'panel' } = {}) {
    const filter = normalizeHistoryFilter({ date, query });
    await this.initWithoutMigrationLoop();
    return withLock(this.paths.lock, async () => {
      await this.pruneExpiredTrashUnlocked();
      const trashFiles = await this.filteredFileStatesUnlocked(this.paths.trash, filter);
      const selected = trashFiles.flatMap((state) => state.selected);
      if (!selected.length) return { count: 0 };

      const selectedIds = new Set(selected.map((record) => record.id));
      const activeByDate = new Map();
      const activeIds = new Set();
      for (const file of await listJsonFiles(this.paths.records)) {
        const records = await readJsonLines(file);
        activeByDate.set(path.basename(file, '.jsonl'), { file, records });
        for (const record of records) activeIds.add(record.id);
      }
      if (selected.some((record) => activeIds.has(record.id))) throw apiError('history record already exists', 409, 'HISTORY_ALREADY_EXISTS');

      const restoredAt = this.now().toISOString();
      const affectedDates = new Set();
      for (const source of selected) {
        const record = { ...source };
        delete record.deletedAt;
        delete record.deletedBy;
        record.revision = Number(record.revision || 1) + 1;
        record.updatedAt = restoredAt;
        affectedDates.add(record.date);
        if (!activeByDate.has(record.date)) {
          const file = path.join(this.paths.records, recordFileName(record.date));
          activeByDate.set(record.date, { file, records: await readJsonLines(file) });
        }
        activeByDate.get(record.date).records.push(record);
      }

      for (const state of trashFiles) {
        if (state.selected.length) await writeJsonLines(state.file, state.records.filter((record) => !selectedIds.has(record.id)));
      }
      for (const affectedDate of affectedDates) {
        const state = activeByDate.get(affectedDate);
        await writeJsonLines(state.file, state.records.sort((left, right) => left.createdAt.localeCompare(right.createdAt)));
      }
      await this.auditUnlocked('filtered-restored', { count: selected.length, filter, actor });
      await this.rebuildCompatibilityUnlocked();
      for (const affectedDate of affectedDates) await this.rebuildOutputUnlocked(affectedDate);
      return { count: selected.length };
    });
  }

  async purge(id, { actor = 'panel' } = {}) {
    await this.initWithoutMigrationLoop();
    return withLock(this.paths.lock, async () => {
      const found = await this.findUnlocked(id, this.paths.trash);
      found.records.splice(found.index, 1);
      await writeJsonLines(found.file, found.records);
      await this.auditUnlocked('purged', { recordId: id, actor });
      return { id };
    });
  }

  async purgeMany(ids, options = {}) {
    const unique = selectedHistoryIds(ids);
    await this.initWithoutMigrationLoop();
    return withLock(this.paths.lock, async () => {
      const selected = new Set(unique);
      const trashFiles = [];
      const found = new Map();
      for (const file of await listJsonFiles(this.paths.trash)) {
        const records = await readJsonLines(file);
        for (const record of records) {
          if (selected.has(record.id)) found.set(record.id, record);
        }
        trashFiles.push({ file, records });
      }
      const missing = unique.find((id) => !found.has(id));
      if (missing) throw apiError('history record not found', 404, 'HISTORY_NOT_FOUND');

      for (const state of trashFiles) {
        const next = state.records.filter((record) => !selected.has(record.id));
        if (next.length !== state.records.length) await writeJsonLines(state.file, next);
      }
      await this.auditUnlocked('batch-purged', { recordIds: unique, actor: options.actor || 'panel' });
      return unique.map((id) => ({ id }));
    });
  }

  async purgeFiltered({ date = '', query = '', actor = 'panel' } = {}) {
    const filter = normalizeHistoryFilter({ date, query });
    await this.initWithoutMigrationLoop();
    return withLock(this.paths.lock, async () => {
      await this.pruneExpiredTrashUnlocked();
      const trashFiles = await this.filteredFileStatesUnlocked(this.paths.trash, filter);
      const selected = trashFiles.flatMap((state) => state.selected);
      if (!selected.length) return { count: 0 };

      const selectedIds = new Set(selected.map((record) => record.id));
      for (const state of trashFiles) {
        if (state.selected.length) await writeJsonLines(state.file, state.records.filter((record) => !selectedIds.has(record.id)));
      }
      await this.auditUnlocked('filtered-purged', { count: selected.length, filter, actor });
      return { count: selected.length };
    });
  }

  async auditUnlocked(action, details) {
    const line = `${JSON.stringify({ at: this.now().toISOString(), action, accountId: this.account.id, ...details })}\n`;
    await fs.appendFile(this.paths.audit, line, { encoding: 'utf8', mode: 0o600 });
  }

  async pruneExpiredTrash() {
    await this.initWithoutMigrationLoop();
    return withLock(this.paths.lock, () => this.pruneExpiredTrashUnlocked());
  }

  async pruneExpiredTrashUnlocked() {
    const cutoff = this.now().getTime() - TRASH_RETENTION_MS;
    const purgedIds = [];
    for (const file of await listJsonFiles(this.paths.trash)) {
      const records = await readJsonLines(file);
      const retained = records.filter((record) => {
        const deletedAt = new Date(record.deletedAt).getTime();
        const expired = Number.isFinite(deletedAt) && deletedAt < cutoff;
        if (expired) purgedIds.push(record.id);
        return !expired;
      });
      if (retained.length !== records.length) await writeJsonLines(file, retained);
    }
    if (purgedIds.length) await this.auditUnlocked('trash-expired', { recordIds: purgedIds, actor: 'retention-policy' });
    return purgedIds;
  }

  async rebuildCompatibilityUnlocked() {
    const records = (await this.all()).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    const lines = records.map((record) => {
      const timestamp = Math.floor(new Date(record.createdAt).getTime() / 1000);
      return [timestamp, record.date, record.taskId, cleanLine(record.taskName, 'taskName', 200), cleanLine(record.content, 'content')].join('\t');
    });
    await atomicWrite(this.paths.legacy, lines.length ? `${lines.join('\n')}\n` : '', 0o600);
  }

  async rebuildOutputUnlocked(date) {
    const records = await readJsonLines(path.join(this.paths.records, recordFileName(date)));
    const text = records.sort((left, right) => left.createdAt.localeCompare(right.createdAt)).map((record) => `[${shanghaiTimestamp(new Date(record.createdAt))}] [${record.taskName}] ${record.content}\n`).join('\n');
    await atomicWrite(path.join(this.paths.output, `codex-daily-${date}.txt`), text ? `${text}\n` : '', 0o600);
  }
}
