import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

const gunzip = promisify(zlib.gunzip);
const LOG_FILE_PATTERN = /^runtime\.log(?:\.\d+(?:\.gz)?|-\d{8,14}(?:\.gz)?)?$/u;

function apiError(message, statusCode = 400, apiCode = 'INVALID_LOG_REQUEST') {
  return Object.assign(new Error(message), { statusCode, apiCode });
}

function redact(text, secrets = []) {
  let output = String(text || '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 8) output = output.split(secret).join('[REDACTED]');
  }
  return output
    .replace(/\b(sk-[A-Za-z0-9_-]{5})[A-Za-z0-9_-]{6,}\b/gu, '$1***')
    .replace(/(authorization\s*[:=]\s*bearer\s+)[^\s|]+/giu, '$1[REDACTED]')
    .replace(/("OPENAI_API_KEY"\s*:\s*")[^"]+("?)/giu, '$1[REDACTED]$2');
}

function collectSecrets(value, output = [], key = '') {
  if (typeof value === 'string') {
    if (/(?:api.?key|access.?token|refresh.?token|id.?token)/iu.test(key) && value.length >= 8) output.push(value);
    return output;
  }
  if (!value || typeof value !== 'object') return output;
  for (const [childKey, child] of Object.entries(value)) collectSecrets(child, output, childKey);
  return output;
}

async function tailText(file, limit, maxBytes = 2 * 1024 * 1024) {
  const handle = await fs.open(file, 'r');
  try {
    const stats = await handle.stat();
    const length = Math.min(stats.size, maxBytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, Math.max(0, stats.size - length));
    return buffer.toString('utf8').split(/\r?\n/u).filter(Boolean).slice(-limit).join('\n');
  } finally { await handle.close(); }
}

export class AccountLogStore {
  constructor({ accountStore }) {
    if (!accountStore) throw new Error('accountStore is required');
    this.accountStore = accountStore;
  }

  async ensure(id) {
    const account = await this.accountStore.get(id);
    const paths = this.accountStore.paths(id);
    await fs.mkdir(paths.logs, { recursive: true, mode: 0o700 });
    try { await fs.access(paths.runtimeLog); }
    catch { await fs.writeFile(paths.runtimeLog, '', { mode: 0o600 }); }
    await fs.chmod(paths.logs, 0o700);
    await fs.chmod(paths.runtimeLog, 0o600);
    return { account, paths };
  }

  async files(id) {
    const { account, paths } = await this.ensure(id);
    const entries = await fs.readdir(paths.logs, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile() || !LOG_FILE_PATTERN.test(entry.name)) continue;
      const stats = await fs.stat(path.join(paths.logs, entry.name));
      files.push({ id: entry.name, size: stats.size, modifiedAt: stats.mtime.toISOString(), active: entry.name === 'runtime.log', compressed: entry.name.endsWith('.gz') });
    }
    files.sort((left, right) => right.modifiedAt.localeCompare(left.modifiedAt));
    return { account: { id: account.id, name: account.name }, files, totalBytes: files.reduce((sum, file) => sum + file.size, 0) };
  }

  resolve(paths, fileId = 'runtime.log') {
    if (!LOG_FILE_PATTERN.test(String(fileId || ''))) throw apiError('invalid log file id');
    return path.join(paths.logs, fileId);
  }

  async secrets(paths) {
    try { return collectSecrets(JSON.parse(await fs.readFile(paths.codexAuth, 'utf8'))); }
    catch { return []; }
  }

  async read(id, { limit = 200, fileId = 'runtime.log' } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw apiError('invalid log limit');
    const { account, paths } = await this.ensure(id);
    const file = this.resolve(paths, fileId);
    let text = '';
    try {
      if (fileId.endsWith('.gz')) {
        const data = await fs.readFile(file);
        text = (await gunzip(data)).toString('utf8').split(/\r?\n/u).filter(Boolean).slice(-limit).join('\n');
      } else text = await tailText(file, limit);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      throw apiError('log file not found', 404, 'LOG_FILE_NOT_FOUND');
    }
    return { account: { id: account.id, name: account.name }, fileId, logs: redact(text, await this.secrets(paths)), updatedAt: new Date().toISOString() };
  }

  async download(id, fileId = 'runtime.log') {
    const { account, paths } = await this.ensure(id);
    const file = this.resolve(paths, fileId);
    let data;
    try { data = await fs.readFile(file); }
    catch (error) { if (error.code === 'ENOENT') throw apiError('log file not found', 404, 'LOG_FILE_NOT_FOUND'); throw error; }
    if (fileId.endsWith('.gz')) data = await gunzip(data);
    return { account, fileId: fileId.replace(/\.gz$/u, ''), data: Buffer.from(redact(data.toString('utf8'), await this.secrets(paths)), 'utf8') };
  }

  async clear(id, input = {}) {
    const { account, paths } = await this.ensure(id);
    const scope = input.scope || 'all';
    const before = input.before ? new Date(input.before) : null;
    if (before && Number.isNaN(before.getTime())) throw apiError('before is invalid');
    const listed = await this.files(id);
    let targets;
    if (scope === 'all') targets = listed.files;
    else if (scope === 'file') {
      if (!input.fileId) throw apiError('fileId is required');
      targets = listed.files.filter((file) => file.id === input.fileId);
      if (!targets.length) throw apiError('log file not found', 404, 'LOG_FILE_NOT_FOUND');
    } else if (scope === 'before') {
      if (!before) throw apiError('before is required');
      targets = listed.files.filter((file) => !file.active && new Date(file.modifiedAt) < before);
    } else throw apiError('unsupported log clear scope');

    let clearedBytes = 0;
    for (const target of targets) {
      const file = this.resolve(paths, target.id);
      if (target.active) await fs.truncate(file, 0);
      else await fs.rm(file, { force: true });
      clearedBytes += target.size;
    }
    return { account: { id: account.id, name: account.name }, scope, clearedFiles: targets.length, clearedBytes, clearedAt: new Date().toISOString() };
  }
}
