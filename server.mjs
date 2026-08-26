import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountStore, ACCOUNT_ID_PATTERN } from './lib/accounts.mjs';
import { AccountLogStore } from './lib/account_logs.mjs';
import { AuthManager, saveAuth } from './lib/auth.mjs';
import { AccountHistoryStore } from './lib/history.mjs';
import { GlobalTuiLimiter } from './bin/codex_global_limiter.mjs';
import { configToEnv, cloneDefaultConfig, validateConfig } from './lib/validation.mjs';
import { readConfig, readTasks, readText, writeConfig, writeTasks } from './lib/storage.mjs';
import { accountLogs, accountServiceAction, accountSystemStatuses, daemonCheck, daemonReload, logs, serviceAction, setAccountEnabled, setAutostart, systemStatus } from './lib/system.mjs';
import { SerialQueue } from './lib/serial.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SESSION_COOKIE = '__Host-codex_session';
const OPTIONS = {
  staticDir: process.env.CODEX_WEB_STATIC_DIR || path.join(ROOT, 'public'),
  configFile: process.env.CODEX_POEM_ENV_FILE || '/root/codex-poem.env',
  tasksFile: process.env.CODEX_TASK_FILE || '/root/codex_task_types.txt',
    historyFile: process.env.CODEX_HISTORY_FILE || '/root/codex_task_history.tsv',
    statusFile: process.env.CODEX_STATUS_FILE || '/run/codex-poem/status.json',
    authFile: process.env.PANEL_AUTH_FILE || process.env.CODEX_WEB_AUTH_FILE || path.join(ROOT, 'auth.json'),
    accountsRoot: process.env.CODEX_ACCOUNTS_ROOT || '/root/.local/share/codex-wake/accounts',
    pinnedCodexBin: process.env.CODEX_WAKE_CODEX_BIN || '/opt/codex-wake/cli/0.149.0/codex',
    legacyConfigFile: process.env.LEGACY_CODEX_CONFIG || '/root/.codex/config.toml',
    legacyAuthFile: process.env.LEGACY_CODEX_AUTH || '/root/.codex/auth.json',
    legacyOutputDir: process.env.LEGACY_CODEX_OUTPUT_DIR || '/root'
  };

function parseCookies(value = '') { return Object.fromEntries(value.split(';').map((part) => part.trim().split('=').map(decodeURIComponent)).filter(([key, val]) => key && val !== undefined)); }
function audit(event, details = {}) { console.info(JSON.stringify({ time: new Date().toISOString(), event, ...details })); }
function send(res, status, body, headers = {}) { const data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Content-Length': data.length, ...headers }); res.end(data); }
function sendDownload(res, filename, data, contentType = 'text/plain; charset=utf-8') { const body = Buffer.isBuffer(data) ? data : Buffer.from(data); res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': body.length, 'Content-Disposition': `attachment; filename="${String(filename).replace(/[^a-zA-Z0-9._-]/gu, '_')}"`, 'Cache-Control': 'no-store' }); res.end(body); }
function errorResponse(res, error) {
  const status = error.statusCode || (error.code === 'ENOENT' ? 404 : (error.code && error.code !== 'ERR_ASSERTION' ? 500 : 400));
  const code = error.apiCode || ({ 400: 'INVALID_REQUEST', 401: 'INVALID_CREDENTIALS', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 413: 'BODY_TOO_LARGE', 429: 'RATE_LIMITED', 500: 'INTERNAL_ERROR', 502: 'SYSTEM_COMMAND_FAILED', 503: 'NOT_READY' }[status] || 'REQUEST_FAILED');
  const messages = { 400: `请求参数无效：${error.message}`, 401: '用户名或密码错误', 403: '当前会话无权执行此操作，请刷新页面后重试', 404: '请求的资源不存在', 413: '提交的数据过大，请减少内容后重试', 429: '登录失败次数过多，请 15 分钟后再试', 500: '服务器处理失败，请查看面板服务日志', 502: '系统服务命令执行失败，请查看日志后重试', 503: '面板尚未就绪，请检查认证配置' };
  send(res, status, { error: code, code, message: error.publicMessage || messages[status] || '操作失败，请稍后重试' });
}
function setCookie(res, name, value, maxAge = 43200) { res.setHeader('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`); }
async function body(req, maxBytes = 64 * 1024) { const chunks = []; let size = 0; for await (const chunk of req) { size += chunk.length; if (size > maxBytes) throw Object.assign(new Error('request body too large'), { statusCode: 413 }); chunks.push(chunk); } if (!chunks.length) return {}; try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('invalid JSON body'), { statusCode: 400 }); } }
function authRequired(req, res, manager, write = false) { const session = manager.session(parseCookies(req.headers.cookie)[SESSION_COOKIE]); if (!session) { send(res, 401, { error: 'AUTH_REQUIRED', code: 'AUTH_REQUIRED', message: '请先登录' }); return null; } if (write && req.headers['x-csrf-token'] !== session.csrf) { send(res, 403, { error: 'CSRF_INVALID', code: 'CSRF_INVALID', message: '页面会话已失效，请刷新后重试' }); return null; } return session; }
function securityHeaders(isApi) { return { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Strict-Transport-Security': 'max-age=31536000', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'", ...(isApi ? { 'Cache-Control': 'no-store' } : {}) }; }

export function createHandler(options = {}) {
  const cfg = { ...OPTIONS, ...options };
  cfg.configQueue = options.configQueue || new SerialQueue();
  cfg.tasksQueue = options.tasksQueue || new SerialQueue();
  cfg.accountsQueue = options.accountsQueue || new SerialQueue();
  const auth = options.authManager || new AuthManager({ file: cfg.authFile });
  cfg.accountStore = options.accountStore || new AccountStore({ root: cfg.accountsRoot, codexBin: cfg.pinnedCodexBin });
  cfg.accountSystem = options.accountSystem || {
    statuses: accountSystemStatuses,
    action: accountServiceAction,
    setEnabled: setAccountEnabled,
    logs: accountLogs
  };
  cfg.legacySystem = options.legacySystem || { status: systemStatus, action: serviceAction, setAutostart };
  cfg.configSystem = options.configSystem || { check: daemonCheck, reload: daemonReload };
  cfg.accountLogs = options.accountLogs || new AccountLogStore({ accountStore: cfg.accountStore });
  let initialized = false;
  const ready = Promise.all([
    auth.init(),
    cfg.accountStore.init().then(() => cfg.accountStore.syncCliVersions?.())
  ]);
  async function handle(req, res) {
    res.setHeader('X-Request-Id', crypto.randomBytes(8).toString('hex'));
    const url = new URL(req.url, 'https://codex-poem.local');
    const api = url.pathname.startsWith('/api/');
    Object.entries(securityHeaders(api)).forEach(([key, value]) => res.setHeader(key, value));
    try {
      await ready; initialized = true;
      if (api) return await apiRequest(req, res, url, cfg, auth);
      return await staticRequest(req, res, url, cfg.staticDir);
    } catch (error) { if (!initialized && !error.statusCode) error.statusCode = 503; errorResponse(res, error); }
  }
  Object.defineProperties(handle, {
    ready: { value: ready },
    context: { value: cfg }
  });
  return handle;
}

async function apiRequest(req, res, url, cfg, auth) {
  const route = url.pathname;
  if (route === '/api/session' && req.method === 'GET') { const session = auth.session(parseCookies(req.headers.cookie)[SESSION_COOKIE]); return send(res, 200, session ? { authenticated: true, username: session.username, csrfToken: session.csrf } : { authenticated: false }); }
  if (route === '/api/login' && req.method === 'POST') { const input = await body(req); const ip = req.socket.remoteAddress || 'unknown'; try { const result = await auth.login(ip, input.username, input.password); audit('login_success', { ip }); setCookie(res, SESSION_COOKIE, result.token); return send(res, 200, { authenticated: true, username: result.username, csrfToken: result.csrf }); } catch (error) { audit('login_failure', { ip }); return errorResponse(res, error); } }
  const write = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
  if (route === '/api/logout' && req.method === 'POST') { const session = authRequired(req, res, auth, true); if (!session) return; auth.logout(parseCookies(req.headers.cookie)[SESSION_COOKIE]); setCookie(res, SESSION_COOKIE, '', 0); return send(res, 200, { ok: true }); }
  const session = authRequired(req, res, auth, write);
  if (!session) return;
  if (route === '/api/status' && req.method === 'GET') return send(res, 200, await runtimeStatus(cfg));
  if (route === '/api/status/stream' && req.method === 'GET') return statusStream(req, res, cfg);
  if (route === '/api/legacy-account' && req.method === 'GET') {
    const [legacy, service] = await Promise.all([
      cfg.accountStore.inspectLegacy({ configFile: cfg.legacyConfigFile, authFile: cfg.legacyAuthFile }),
      cfg.legacySystem.status().catch(() => null)
    ]);
    return send(res, 200, { ...legacy, service });
  }
  if (route === '/api/legacy-account/import' && req.method === 'POST') {
    const input = await body(req);
    if (Object.keys(input).some((key) => !['name', 'activate'].includes(key)) || (input.name !== undefined && typeof input.name !== 'string') || (input.activate !== undefined && typeof input.activate !== 'boolean')) throw new Error('legacy import contains invalid fields');
    const before = await cfg.legacySystem.status();
    let account = null;
    let legacyDisabled = false;
    try {
      account = await cfg.accountsQueue.run(() => cfg.accountStore.importLegacy({
        name: input.name || '服务器原账号',
        configFile: cfg.legacyConfigFile,
        authFile: cfg.legacyAuthFile,
        historyFile: cfg.historyFile,
        outputDir: cfg.legacyOutputDir
      }));
      const historyStore = accountHistoryStore(cfg, account);
      await historyStore.init();
      await cfg.accountStore.testConnection(account.id);
      if (['active', 'activating', 'reloading'].includes(before.ActiveState)) await cfg.legacySystem.action('stop');
      await cfg.legacySystem.setAutostart(false);
      legacyDisabled = true;
      if (input.activate) {
        await cfg.accountSystem.setEnabled(account.id, true);
        account = await cfg.accountStore.setEnabled(account.id, true);
      }
      audit('legacy_account_imported', { accountId: account.id, activated: Boolean(input.activate), ip: req.socket.remoteAddress || 'unknown' });
      return send(res, 201, { account, test: { ok: true, client: 'codex-tui' }, legacyServiceDisabled: true });
    } catch (error) {
      if (legacyDisabled) {
        if (before.enabled) await cfg.legacySystem.setAutostart(true).catch(() => {});
        if (['active', 'activating', 'reloading'].includes(before.ActiveState)) await cfg.legacySystem.action('start').catch(() => {});
      }
      if (account) {
        await cfg.accountSystem.setEnabled(account.id, false).catch(() => {});
        await fs.rm(cfg.accountStore.paths(account.id).root, { recursive: true, force: true }).catch(() => {});
      }
      throw error;
    }
  }
  if (route === '/api/accounts' && req.method === 'GET') return send(res, 200, await accountsPayload(cfg));
  if (route === '/api/accounts' && req.method === 'POST') {
    const input = await body(req);
    const account = await cfg.accountsQueue.run(() => cfg.accountStore.create(input));
    audit('api_account_created', { accountId: account.id, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 201, account);
  }
  if (route === '/api/accounts/stream' && req.method === 'GET') return accountsStream(req, res, cfg);
  if (route === '/api/accounts/settings' && req.method === 'GET') return send(res, 200, await cfg.accountStore.getSettings());
  if (route === '/api/accounts/settings' && req.method === 'PUT') {
    const input = await body(req);
    const settings = await cfg.accountsQueue.run(() => cfg.accountStore.setSettings(input));
    audit('api_account_limits_changed', { ...settings, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, settings);
  }
  if (route.startsWith('/api/accounts/')) return accountRequest(req, res, url, cfg, session);
  if (route.startsWith('/api/service/') && req.method === 'POST') { const action = route.slice('/api/service/'.length); await cfg.legacySystem.action(action); audit('legacy_service_action', { action, ip: req.socket.remoteAddress || 'unknown' }); return send(res, 200, { ok: true, action }); }
  if (route === '/api/autostart' && req.method === 'PUT') { const input = await body(req); if (typeof input.enabled !== 'boolean') throw new Error('enabled must be boolean'); await cfg.legacySystem.setAutostart(input.enabled); audit('legacy_autostart_change', { enabled: input.enabled, ip: req.socket.remoteAddress || 'unknown' }); return send(res, 200, { ok: true, enabled: input.enabled }); }
  if (route === '/api/config' && req.method === 'GET') return send(res, 200, await readConfig(cfg.configFile, cloneDefaultConfig()));
  if (route === '/api/config' && req.method === 'PUT') {
    const next = validateConfig(await body(req));
    return cfg.configQueue.run(async () => {
      const applied = await applySharedConfig(cfg, next);
      audit('config_saved', { ...applied, ip: req.socket.remoteAddress || 'unknown' });
      return send(res, 200, next);
    });
  }
  if (route === '/api/tasks' && req.method === 'GET') return send(res, 200, { tasks: await readTasks(cfg.tasksFile) });
  if (route === '/api/tasks' && req.method === 'PUT') { const input = await body(req, 3 * 1024 * 1024); if (!Array.isArray(input.tasks)) throw new Error('tasks must be an array'); return cfg.tasksQueue.run(async () => { const tasks = await writeTasks(cfg.tasksFile, input.tasks); audit('tasks_saved', { count: tasks.length, ip: req.socket.remoteAddress || 'unknown' }); return send(res, 200, { tasks }); }); }
  if (route === '/api/history/delete-all' && req.method === 'POST') {
    const result = await removeFilteredHistory(cfg, await body(req), { actor: session.username });
    audit('api_history_filtered_deleted', { accountId: result.accountId, count: result.count, failedAccounts: result.failures.length, username: session.username, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, result);
  }
  if (route === '/api/history' && req.method === 'GET') return send(res, 200, await unifiedHistory(cfg, url.searchParams));
  if (route === '/api/logs' && req.method === 'GET') return send(res, 200, await unifiedLogs(cfg, url.searchParams));
  if (route === '/api/password' && req.method === 'POST') { const input = await body(req); await auth.changePassword(input.currentPassword, input.newPassword); audit('password_changed', { ip: req.socket.remoteAddress || 'unknown' }); setCookie(res, SESSION_COOKIE, '', 0); return send(res, 200, { ok: true }); }
  send(res, 404, { error: 'not found' });
}

async function accountRequest(req, res, url, cfg, session) {
  const parts = url.pathname.slice('/api/accounts/'.length).split('/').filter(Boolean);
  const [id, resource, item, operation] = parts;
  if (!ACCOUNT_ID_PATTERN.test(String(id || '')) || parts.length > 4) throw Object.assign(new Error('invalid account id'), { statusCode: 400, apiCode: 'INVALID_ACCOUNT_ID' });
  if (!resource && req.method === 'GET') {
    const payload = await accountsPayload(cfg);
    const account = payload.accounts.find((item) => item.id === id);
    if (!account) throw Object.assign(new Error('account not found'), { statusCode: 404, apiCode: 'ACCOUNT_NOT_FOUND' });
    return send(res, 200, { account, settings: payload.settings, globalUsage: payload.globalUsage, cli: payload.cli });
  }
  if (!resource && req.method === 'PUT') {
    const input = await body(req);
    const account = await cfg.accountsQueue.run(() => mutateStoppedAccount(cfg, id, () => cfg.accountStore.update(id, input)));
    audit('api_account_updated', { accountId: id, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, account);
  }
  if (!resource && req.method === 'DELETE') {
    const result = await cfg.accountsQueue.run(async () => {
      await cfg.accountSystem.setEnabled(id, false);
      await cfg.accountStore.setEnabled(id, false);
      return cfg.accountStore.archive(id);
    });
    audit('api_account_archived', { accountId: id, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, { ok: true, account: result.account });
  }
  if (resource === 'key' && !item && req.method === 'POST') {
    const input = await body(req);
    if (!input || Object.keys(input).length !== 1 || typeof input.apiKey !== 'string') throw new Error('apiKey is required');
    const account = await cfg.accountsQueue.run(() => mutateStoppedAccount(cfg, id, () => cfg.accountStore.replaceKey(id, input.apiKey)));
    audit('api_account_key_replaced', { accountId: id, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, account);
  }
  if (resource === 'test' && !item && req.method === 'POST') {
    const result = await cfg.accountStore.testConnection(id);
    audit('api_account_test_succeeded', { accountId: id, client: result.client, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, result);
  }
  if (resource === 'enabled' && !item && req.method === 'PUT') {
    const input = await body(req);
    if (!input || Object.keys(input).length !== 1 || typeof input.enabled !== 'boolean') throw new Error('enabled must be boolean');
    const previous = await cfg.accountStore.get(id);
    try {
      await cfg.accountSystem.setEnabled(id, input.enabled);
      const account = await cfg.accountStore.setEnabled(id, input.enabled);
      audit('api_account_enabled_changed', { accountId: id, enabled: input.enabled, ip: req.socket.remoteAddress || 'unknown' });
      return send(res, 200, account);
    } catch (error) {
      if (previous.enabled !== input.enabled) await cfg.accountSystem.setEnabled(id, previous.enabled).catch(() => {});
      throw error;
    }
  }
  if (resource === 'service' && item && !operation && req.method === 'POST') {
    const action = item;
    if (!['start', 'stop', 'restart'].includes(action)) throw new Error('unsupported account service action');
    await cfg.accountStore.get(id);
    await cfg.accountSystem.action(id, action);
    audit('api_account_service_action', { accountId: id, action, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, { ok: true, action });
  }
  if (resource === 'logs' && !item && req.method === 'GET') {
    return send(res, 200, await cfg.accountLogs.read(id, { limit: integerParameter(url.searchParams, 'limit', 200, 1, 5000), fileId: url.searchParams.get('file') || 'runtime.log' }));
  }
  if (resource === 'logs' && item === 'files' && !operation && req.method === 'GET') return send(res, 200, await cfg.accountLogs.files(id));
  if (resource === 'logs' && item === 'download' && !operation && req.method === 'GET') {
    const result = await cfg.accountLogs.download(id, url.searchParams.get('file') || 'runtime.log');
    return sendDownload(res, `${result.account.name}-${result.fileId}`, result.data);
  }
  if (resource === 'logs' && !item && req.method === 'DELETE') {
    const result = await cfg.accountLogs.clear(id, await body(req));
    audit('api_account_logs_cleared', { accountId: id, scope: result.scope, clearedFiles: result.clearedFiles, clearedBytes: result.clearedBytes, username: session.username, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, result);
  }
  if (resource === 'history' && !item && req.method === 'GET') {
    const account = await cfg.accountStore.get(id);
    return send(res, 200, await accountHistoryStore(cfg, account).list(historyParameters(url.searchParams)));
  }
  if (resource === 'history' && item === 'batch-delete' && !operation && req.method === 'POST') {
    const input = await body(req);
    if (!input || Object.keys(input).some((key) => key !== 'ids') || !Array.isArray(input.ids)) throw new Error('ids must be an array');
    const account = await cfg.accountStore.get(id);
    const removed = await accountHistoryStore(cfg, account).removeMany(input.ids, { actor: session.username });
    audit('api_account_history_batch_deleted', { accountId: id, count: removed.length, username: session.username, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, { removed });
  }
  if (resource === 'history' && item === 'batch-restore' && !operation && req.method === 'POST') {
    const input = await body(req);
    if (!input || Object.keys(input).some((key) => key !== 'ids') || !Array.isArray(input.ids)) throw new Error('ids must be an array');
    const account = await cfg.accountStore.get(id);
    const restored = await accountHistoryStore(cfg, account).restoreMany(input.ids, { actor: session.username });
    audit('api_account_history_batch_restored', { accountId: id, count: restored.length, username: session.username, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, { restored });
  }
  if (resource === 'history' && item === 'batch-purge' && !operation && req.method === 'DELETE') {
    const input = await body(req);
    if (!input || Object.keys(input).some((key) => key !== 'ids') || !Array.isArray(input.ids)) throw new Error('ids must be an array');
    const account = await cfg.accountStore.get(id);
    const purged = await accountHistoryStore(cfg, account).purgeMany(input.ids, { actor: session.username });
    audit('api_account_history_batch_purged', { accountId: id, count: purged.length, username: session.username, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, { purged });
  }
  if (resource === 'history' && item === 'delete-all' && !operation && req.method === 'POST') {
    const input = historyFilterInput(await body(req));
    const account = await cfg.accountStore.get(id);
    const result = await accountHistoryStore(cfg, account).removeFiltered({ ...input, actor: session.username });
    audit('api_account_history_filtered_deleted', { accountId: id, count: result.count, username: session.username, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, result);
  }
  if (resource === 'history' && item === 'restore-all' && !operation && req.method === 'POST') {
    const input = historyFilterInput(await body(req));
    const account = await cfg.accountStore.get(id);
    const result = await accountHistoryStore(cfg, account).restoreFiltered({ ...input, actor: session.username });
    audit('api_account_history_filtered_restored', { accountId: id, count: result.count, username: session.username, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, result);
  }
  if (resource === 'history' && item === 'purge-all' && !operation && req.method === 'DELETE') {
    const input = historyFilterInput(await body(req));
    const account = await cfg.accountStore.get(id);
    const result = await accountHistoryStore(cfg, account).purgeFiltered({ ...input, actor: session.username });
    audit('api_account_history_filtered_purged', { accountId: id, count: result.count, username: session.username, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, result);
  }
  if (resource === 'history' && item && !operation && req.method === 'PATCH') {
    const input = await body(req);
    const allowed = new Set(['taskId', 'taskName', 'content', 'revision']);
    if (!input || Object.keys(input).some((key) => !allowed.has(key)) || !['taskId', 'taskName', 'content'].every((key) => Object.hasOwn(input, key))) throw new Error('history update contains invalid fields');
    const account = await cfg.accountStore.get(id);
    const record = await accountHistoryStore(cfg, account).update(item, input, { actor: session.username, expectedRevision: input.revision });
    audit('api_account_history_updated', { accountId: id, recordId: item, username: session.username, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, { record });
  }
  if (resource === 'history' && item && !operation && req.method === 'DELETE') {
    const account = await cfg.accountStore.get(id);
    const record = await accountHistoryStore(cfg, account).remove(item, { actor: session.username });
    audit('api_account_history_deleted', { accountId: id, recordId: item, username: session.username, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, { record });
  }
  if (resource === 'history' && item && operation === 'restore' && req.method === 'POST') {
    const account = await cfg.accountStore.get(id);
    const record = await accountHistoryStore(cfg, account).restore(item, { actor: session.username });
    audit('api_account_history_restored', { accountId: id, recordId: item, username: session.username, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, { record });
  }
  if (resource === 'history' && item && operation === 'purge' && req.method === 'DELETE') {
    const account = await cfg.accountStore.get(id);
    await accountHistoryStore(cfg, account).purge(item, { actor: session.username });
    audit('api_account_history_purged', { accountId: id, recordId: item, username: session.username, ip: req.socket.remoteAddress || 'unknown' });
    return send(res, 200, { ok: true, id: item });
  }
  if (resource === 'history-trash' && !item && req.method === 'GET') {
    const account = await cfg.accountStore.get(id);
    return send(res, 200, await accountHistoryStore(cfg, account).list({ ...historyParameters(url.searchParams), trash: true }));
  }
  send(res, 404, { error: 'not found' });
}

async function mutateStoppedAccount(cfg, id, mutation) {
  await cfg.accountStore.get(id);
  const statuses = await cfg.accountSystem.statuses([id]);
  const status = statuses.get(id) || {};
  const wasRunning = ['active', 'activating', 'reloading'].includes(status.ActiveState);
  if (wasRunning) await cfg.accountSystem.action(id, 'stop');
  try {
    const result = await mutation();
    if (wasRunning) await cfg.accountSystem.action(id, 'start');
    return result;
  } catch (error) {
    if (wasRunning) await cfg.accountSystem.action(id, 'start').catch(() => {});
    throw error;
  }
}

function serviceIsRunning(status) {
  return ['active', 'activating', 'reloading'].includes(status?.ActiveState);
}

async function restartAccounts(cfg, ids, { continueOnError = false } = {}) {
  const failures = [];
  for (const id of ids) {
    try { await cfg.accountSystem.action(id, 'restart'); }
    catch (error) {
      failures.push({ id, error });
      if (!continueOnError) throw error;
    }
  }
  if (failures.length) {
    const error = new AggregateError(failures.map((failure) => failure.error), `failed to restart ${failures.length} account service(s)`);
    error.failures = failures;
    throw error;
  }
}

async function applySharedConfig(cfg, next) {
  const previous = await readConfig(cfg.configFile, cloneDefaultConfig());
  const accounts = await cfg.accountStore.list();
  let runningAccountIds = [];
  let legacyWasRunning = false;
  if (accounts.length) {
    const statuses = await cfg.accountSystem.statuses(accounts.map((account) => account.id));
    runningAccountIds = accounts.filter((account) => serviceIsRunning(statuses.get(account.id))).map((account) => account.id);
  } else {
    legacyWasRunning = serviceIsRunning(await cfg.legacySystem.status());
  }

  const checkFile = `${cfg.configFile}.check.${process.pid}.${crypto.randomUUID()}`;
  try {
    await writeConfig(checkFile, next);
    await cfg.configSystem.check(checkFile, configToEnv(next));
  } finally {
    await fs.rm(checkFile, { force: true });
  }

  await writeConfig(cfg.configFile, next);
  try {
    await cfg.configSystem.reload();
    if (accounts.length) await restartAccounts(cfg, runningAccountIds);
    else if (legacyWasRunning) await cfg.legacySystem.action('restart');
  } catch (error) {
    try {
      await writeConfig(cfg.configFile, previous);
      await cfg.configSystem.reload();
      if (accounts.length) await restartAccounts(cfg, runningAccountIds, { continueOnError: true });
      else if (legacyWasRunning) await cfg.legacySystem.action('restart');
    } catch (rollbackError) {
      const severe = new Error('configuration apply and rollback both failed', { cause: rollbackError });
      severe.statusCode = 500;
      severe.apiCode = 'CONFIG_ROLLBACK_FAILED';
      severe.publicMessage = '配置应用失败且无法自动回滚，请立即检查面板和账户服务日志';
      throw severe;
    }
    error.apiCode = 'CONFIG_APPLY_FAILED_ROLLED_BACK';
    error.publicMessage = accounts.length
      ? '新配置应用失败，已恢复上一份配置并重新启动原运行账户；请查看对应账户日志'
      : '新配置应用失败，已自动恢复上一份配置；请查看守护服务日志';
    throw error;
  }
  return {
    mode: accounts.length ? 'account-pool' : 'legacy',
    restartedAccountIds: runningAccountIds,
    legacyRestarted: !accounts.length && legacyWasRunning
  };
}

async function accountsPayload(cfg) {
  const [accounts, settings, cli] = await Promise.all([
    cfg.accountStore.list(),
    cfg.accountStore.getSettings(),
    cfg.accountStore.cliInfo()
  ]);
  let statuses = new Map();
  try { statuses = await cfg.accountSystem.statuses(accounts.map((account) => account.id)); } catch {}
  const enriched = await Promise.all(accounts.map(async (account) => {
    const paths = cfg.accountStore.paths(account.id);
    const service = statuses.get(account.id) || { ActiveState: 'unknown', SubState: '', MainPID: '0', Result: '', LoadState: 'unknown', UnitFileState: 'unknown', enabled: account.enabled };
    let daemon = null;
    try { daemon = JSON.parse(await fs.readFile(paths.status, 'utf8')); } catch {}
    let stats;
    try { stats = await accountHistoryStore(cfg, account).stats(); }
    catch { stats = await historyStats(paths.history); }
    return {
      ...account,
      enabled: Boolean(service.enabled),
      service,
      daemon,
      ...stats,
      lastError: daemon?.lastError || daemon?.last_error || account.disabledReason || null
    };
  }));
  let globalUsage = { active: 0, maxActive: settings.globalMaxActiveTui, startsLastMinute: 0, maxStartsPerMinute: settings.globalMaxStartsPerMinute };
  try {
    const limiter = new GlobalTuiLimiter({ settingsFile: cfg.accountStore.settingsFile, stateFile: cfg.accountStore.limiterStateFile, accountId: 'panel' });
    globalUsage = await limiter.snapshot();
  } catch {}
  return { accounts: enriched, settings, globalUsage, cli };
}

async function accountsStream(req, res, cfg) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders?.();
  let closed = false;
  let busy = false;
  const push = async () => {
    if (closed || busy) return;
    busy = true;
    try { res.write(`event: accounts\ndata: ${JSON.stringify(await accountsPayload(cfg))}\n\n`); }
    catch (error) { if (!closed) res.write(`event: accounts-error\ndata: ${JSON.stringify({ message: error.message })}\n\n`); }
    finally { busy = false; }
  };
  const timer = setInterval(() => { void push(); }, 3000);
  timer.unref?.();
  const heartbeat = setInterval(() => { if (!closed) res.write(': keepalive\n\n'); }, 15_000);
  heartbeat.unref?.();
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    clearInterval(heartbeat);
  };
  req.once('close', close);
  res.once('close', close);
  res.write('retry: 3000\n\n');
  await push();
}

function timestampValue(value) {
  if (value === null || value === undefined || value === '') return null;
  const timestamp = typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function latestBy(items, value) {
  return items.reduce((latest, item) => {
    const timestamp = timestampValue(value(item));
    return timestamp !== null && (!latest || timestamp > latest.timestamp) ? { item, timestamp } : latest;
  }, null);
}

function earliestBy(items, value) {
  return items.reduce((earliest, item) => {
    const timestamp = timestampValue(value(item));
    return timestamp !== null && (!earliest || timestamp < earliest.timestamp) ? { item, timestamp } : earliest;
  }, null);
}

function aggregateAccountStatus(payload) {
  const accounts = payload.accounts || [];
  const failedPhases = new Set(['error', 'circuit_open', 'policy_stopped', 'client_blocked']);
  const running = accounts.filter((account) => serviceIsRunning(account.service));
  const failed = accounts.filter((account) => account.service?.ActiveState === 'failed' || failedPhases.has(account.daemon?.phase));
  const warningPhases = new Set(['retry_wait', 'error_wait', 'recovery_pause', 'error_pause', 'rate_limit_wait', 'rate_limit_pause']);
  const warning = accounts.filter((account) => warningPhases.has(account.daemon?.phase));
  const enabled = accounts.filter((account) => account.enabled);
  const nextAction = earliestBy(accounts.filter((account) => timestampValue(account.daemon?.nextActionAt) >= Date.now()), (account) => account.daemon?.nextActionAt)
    || earliestBy(accounts, (account) => account.daemon?.nextActionAt);
  const lastSuccess = latestBy(accounts, (account) => account.daemon?.lastSuccessAt || account.latestRecord?.createdAt || account.latestRecord?.timestamp);
  const lastError = latestBy(accounts.filter((account) => account.lastError), (account) => account.daemon?.lastErrorAt || account.daemon?.updatedAt || account.updatedAt);
  const latestUpdate = latestBy(accounts, (account) => account.daemon?.updatedAt || account.updatedAt);
  const latestRecord = latestBy(accounts.filter((account) => account.latestRecord), (account) => account.latestRecord?.createdAt || account.latestRecord?.timestamp)?.item?.latestRecord || null;
  const recoveries = accounts.filter((account) => account.daemon?.recovery).map((account) => ({ account, recovery: account.daemon.recovery }));
  const slots = recoveries.flatMap(({ account, recovery }) => {
    const workers = Array.isArray(recovery.slots) ? recovery.slots : Array.isArray(recovery.workers) ? recovery.workers : [];
    return workers.map((worker) => ({ ...worker, id: `${account.name} / ${worker.id || 'worker'}`, accountId: account.id, accountName: account.name }));
  });
  const recovery = recoveries.length ? {
    generationId: `${recoveries.length} 个账户存在恢复会话`,
    activeWorkers: recoveries.reduce((sum, item) => sum + Number(item.recovery.activeWorkers || 0), 0),
    concurrencyLimit: recoveries.reduce((sum, item) => sum + Number(item.recovery.concurrencyLimit || item.recovery.targetWorkers || 0), 0),
    launched: recoveries.reduce((sum, item) => sum + Number(item.recovery.launched || 0), 0),
    maxLaunches: recoveries.reduce((sum, item) => sum + Number(item.recovery.maxLaunches || 0), 0),
    slots,
    workers: slots
  } : null;
  let phase = 'stopped';
  if (failed.length && running.length) phase = 'pool_degraded';
  else if (failed.length) phase = 'pool_error';
  else if (warning.length) phase = 'pool_recovering';
  else if (running.length) phase = 'pool_running';
  const lastErrorText = lastError ? `${lastError.item.name}: ${lastError.item.lastError}` : null;
  const daemon = {
    phase,
    nextAction: nextAction?.item?.daemon?.nextAction || nextAction?.item?.daemon?.nextActionType || '',
    nextActionAt: nextAction?.item?.daemon?.nextActionAt || null,
    currentTask: running.find((account) => account.daemon?.currentTask)?.daemon?.currentTask || null,
    lastSuccessAt: lastSuccess?.item?.daemon?.lastSuccessAt || lastSuccess?.item?.latestRecord?.createdAt || lastSuccess?.item?.latestRecord?.timestamp || null,
    lastError: lastErrorText,
    lastErrorAt: lastError?.item?.daemon?.lastErrorAt || lastError?.item?.daemon?.updatedAt || lastError?.item?.updatedAt || null,
    activeWindow: running.find((account) => account.daemon?.activeWindow)?.daemon?.activeWindow || null,
    revision: Math.max(0, ...accounts.map((account) => Number(account.daemon?.revision || 0))),
    recovery,
    updatedAt: latestUpdate?.item?.daemon?.updatedAt || latestUpdate?.item?.updatedAt || null
  };
  return {
    mode: 'account-pool',
    ActiveState: running.length ? 'active' : failed.length ? 'failed' : 'inactive',
    SubState: running.length ? 'running' : failed.length ? 'failed' : 'dead',
    MainPID: running.length === 1 ? String(running[0].service?.MainPID || 0) : '0',
    Result: failed.length ? 'failed' : 'success',
    LoadState: 'loaded',
    UnitFileState: enabled.length ? 'enabled' : 'disabled',
    enabled: enabled.length > 0,
    daemon,
    todayCount: accounts.reduce((sum, account) => sum + Number(account.todayCount || 0), 0),
    latestRecord,
    lastError: lastErrorText,
    pool: {
      accountCount: accounts.length,
      runningCount: running.length,
      enabledCount: enabled.length,
      failedCount: failed.length,
      warningCount: warning.length,
      activeTui: Number(payload.globalUsage?.active || recovery?.activeWorkers || 0),
      maxActiveTui: Number(payload.globalUsage?.maxActive || payload.settings?.globalMaxActiveTui || 0),
      startsLastMinute: Number(payload.globalUsage?.startsLastMinute || 0),
      maxStartsPerMinute: Number(payload.globalUsage?.maxStartsPerMinute || payload.settings?.globalMaxStartsPerMinute || 0)
    }
  };
}

async function runtimeStatus(cfg) {
  const accounts = await cfg.accountStore.list();
  if (accounts.length) return aggregateAccountStatus(await accountsPayload(cfg));
  const status = await (cfg.statusProvider || cfg.legacySystem.status)();
  let daemon = null;
  try { daemon = JSON.parse(await fs.readFile(cfg.statusFile, 'utf8')); } catch {}
  const stats = await historyStats(cfg.historyFile);
  return { ...status, mode: 'legacy', daemon, ...stats, lastError: daemon?.lastError || daemon?.last_error || null };
}

async function statusStream(req, res, cfg) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders?.();
  let closed = false;
  let busy = false;
  let debounce = null;
  let watcher = null;
  const push = async () => {
    if (closed || busy) return;
    busy = true;
    try { res.write(`event: status\ndata: ${JSON.stringify(await runtimeStatus(cfg))}\n\n`); }
    catch (error) { if (!closed) res.write(`event: status-error\ndata: ${JSON.stringify({ message: error.message })}\n\n`); }
    finally { busy = false; }
  };
  const schedulePush = () => {
    if (closed || debounce) return;
    debounce = setTimeout(() => { debounce = null; void push(); }, 80);
  };
  try {
    watcher = fsSync.watch(path.dirname(cfg.statusFile), (event, filename) => {
      if (!filename || String(filename) === path.basename(cfg.statusFile)) schedulePush();
    });
  } catch {}
  const timer = setInterval(() => { void push(); }, 3000);
  timer.unref?.();
  const heartbeat = setInterval(() => { if (!closed) res.write(': keepalive\n\n'); }, 15_000);
  heartbeat.unref?.();
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    clearInterval(heartbeat);
    clearTimeout(debounce);
    watcher?.close();
  };
  req.once('close', close);
  res.once('close', close);
  res.write('retry: 3000\n\n');
  await push();
}

function accountHistoryStore(cfg, account) {
  return new AccountHistoryStore({ accountRoot: cfg.accountStore.paths(account.id).root, account });
}

function historyParameters(params, { maxLimit = 200 } = {}) {
  if (!Number.isSafeInteger(maxLimit) || maxLimit < 1 || maxLimit > 500) throw new Error('history limit configuration is invalid');
  const limit = integerParameter(params, 'limit', 50, 1, maxLimit);
  const offset = integerParameter(params, 'offset', 0, 0, 100000000);
  const date = params.get('date'); const query = (params.get('task') || '').trim().toLocaleLowerCase('zh-CN');
  if (date && !validDate(date)) throw new Error('date must use YYYY-MM-DD format');
  if (query.length > 200) throw new Error('task query is too long');
  return { limit, offset, date: date || '', query };
}

function historyFilterInput(input, { account = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('history filter must be an object');
  const allowed = new Set(account ? ['accountId', 'date', 'query'] : ['date', 'query']);
  if (Object.keys(input).some((key) => !allowed.has(key))) throw new Error('history filter contains invalid fields');
  if (input.date !== undefined && typeof input.date !== 'string') throw new Error('date must be a string');
  if (input.query !== undefined && typeof input.query !== 'string') throw new Error('query must be a string');
  const date = String(input.date || '').trim();
  const query = String(input.query || '').trim();
  if (date && !validDate(date)) throw new Error('date must use YYYY-MM-DD format');
  if (query.length > 200) throw new Error('task query is too long');
  if (!account) return { date, query };
  const accountId = input.accountId || 'all';
  if (accountId !== 'all' && !ACCOUNT_ID_PATTERN.test(String(accountId))) throw new Error('accountId is invalid');
  return { accountId, date, query };
}

async function removeFilteredHistory(cfg, input, { actor = 'panel' } = {}) {
  const { accountId, date, query } = historyFilterInput(input, { account: true });
  const accounts = await cfg.accountStore.list();
  const selected = accountId === 'all' ? accounts : accounts.filter((item) => item.id === accountId);
  if (accountId !== 'all' && !selected.length) throw Object.assign(new Error('account not found'), { statusCode: 404, apiCode: 'ACCOUNT_NOT_FOUND' });

  let count = 0;
  const results = [];
  const failures = [];
  for (const accountRecord of selected) {
    try {
      const result = await accountHistoryStore(cfg, accountRecord).removeFiltered({ date, query, actor });
      count += result.count;
      results.push({ accountId: accountRecord.id, accountName: accountRecord.name, count: result.count });
    } catch (error) {
      if (accountId !== 'all') throw error;
      audit('api_history_filtered_delete_account_failed', { accountId: accountRecord.id, error: error.message });
      failures.push({ accountId: accountRecord.id, accountName: accountRecord.name, code: error.apiCode || 'HISTORY_DELETE_FAILED', message: '该账户处理失败，请查看面板日志' });
    }
  }
  return { accountId, count, results, failures };
}

async function unifiedHistory(cfg, params) {
  const options = historyParameters(params);
  const requestedAccount = params.get('accountId') || 'all';
  const accounts = await cfg.accountStore.list();
  if (!accounts.length) return legacyHistory(cfg.historyFile, params);
  let selected = accounts;
  if (requestedAccount !== 'all') {
    if (!ACCOUNT_ID_PATTERN.test(requestedAccount)) throw new Error('accountId is invalid');
    selected = accounts.filter((account) => account.id === requestedAccount);
    if (!selected.length) throw Object.assign(new Error('account not found'), { statusCode: 404, apiCode: 'ACCOUNT_NOT_FOUND' });
  }
  const groups = await Promise.all(selected.map(async (account) => {
    const records = await accountHistoryStore(cfg, account).filtered({ date: options.date, query: options.query });
    return records.map((record) => ({ ...record, accountId: account.id, accountName: account.name, currentKeyFingerprint: account.keyFingerprint || null }));
  }));
  const items = groups.flat().sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return { items: items.slice(options.offset, options.offset + options.limit), total: items.length, offset: options.offset, limit: options.limit, accountId: requestedAccount };
}

async function unifiedLogs(cfg, params) {
  const limit = integerParameter(params, 'limit', 200, 1, 5000);
  const requestedAccount = params.get('accountId') || 'all';
  const accounts = await cfg.accountStore.list();
  if (!accounts.length) return { logs: await logs(Math.min(limit, 500)), accountId: 'legacy' };
  let selected = accounts;
  if (requestedAccount !== 'all') {
    if (!ACCOUNT_ID_PATTERN.test(requestedAccount)) throw new Error('accountId is invalid');
    selected = accounts.filter((account) => account.id === requestedAccount);
    if (!selected.length) throw Object.assign(new Error('account not found'), { statusCode: 404, apiCode: 'ACCOUNT_NOT_FOUND' });
  }
  const results = await Promise.all(selected.map(async (account) => {
    const result = await cfg.accountLogs.read(account.id, { limit });
    return result.logs.split(/\r?\n/u).filter(Boolean).map((line) => ({ accountId: account.id, accountName: account.name, line }));
  }));
  const items = results.flat().slice(-limit);
  return { accountId: requestedAccount, items, logs: items.map((item) => `[${item.accountName}] ${item.line}`).join('\n') };
}

async function legacyHistory(file, params) {
  const { limit, offset, date, query } = historyParameters(params);
  const lines = (await readText(file)).split(/\r?\n/u).filter(Boolean);
  const items = lines.map((line) => { const [timestamp, recordDate, taskId, taskName, ...content] = line.split('\t'); return { timestamp: Number(timestamp), date: recordDate, taskId: Number(taskId), taskName, content: content.join('\t') }; }).filter((item) => {
    const haystack = `${item.taskId}\n${item.taskName}\n${item.content}`.toLocaleLowerCase('zh-CN');
    return (!date || item.date === date) && (!query || haystack.includes(query));
  }).reverse();
  return { items: items.slice(offset, offset + limit), total: items.length, offset, limit, accountId: 'legacy' };
}

function integerParameter(params, name, fallback, min, max) {
  const raw = params.get(name); if (raw === null || raw === '') return fallback;
  if (!/^\d+$/u.test(raw)) throw new Error(`${name} must be an integer`);
  const value = Number(raw); if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} is out of range`);
  return value;
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`); return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function todayInShanghai() {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

async function historyStats(file) {
  const lines = (await readText(file)).split(/\r?\n/u).filter(Boolean); const today = todayInShanghai();
  let todayCount = 0; let latestRecord = null;
  for (const line of lines) { const [timestamp, date, taskId, taskName, ...content] = line.split('\t'); if (date === today) todayCount += 1; latestRecord = { timestamp: Number(timestamp), date, taskId: Number(taskId), taskName, content: content.join('\t') }; }
  return { todayCount, latestRecord };
}

async function staticRequest(req, res, url, staticDir) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed');
  let requestPath = decodeURIComponent(url.pathname); if (requestPath === '/') requestPath = '/index.html';
  const root = path.resolve(staticDir); const file = path.resolve(root, `.${requestPath}`);
  if (file !== root && !file.startsWith(`${root}${path.sep}`)) return send(res, 400, 'bad path');
  const [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(file)]);
  if (realFile !== realRoot && !realFile.startsWith(`${realRoot}${path.sep}`)) return send(res, 400, 'bad path');
  const data = await fs.readFile(realFile); const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' }; const contentType = types[path.extname(realFile)] || 'application/octet-stream'; res.setHeader('Content-Type', contentType); res.setHeader('Content-Length', data.length); if (contentType.startsWith('text/html')) res.setHeader('Cache-Control', 'no-store'); if (req.method === 'HEAD') return res.end(); res.end(data);
}

export const HISTORY_TRASH_RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function createHistoryTrashRetention({
  accountStore,
  historyStoreFactory,
  ready = Promise.resolve(),
  intervalMs = HISTORY_TRASH_RETENTION_INTERVAL_MS,
  logger = console,
  timerApi = { setInterval, clearInterval }
} = {}) {
  if (!accountStore || typeof accountStore.list !== 'function') throw new Error('accountStore.list is required');
  if (typeof historyStoreFactory !== 'function') throw new Error('historyStoreFactory is required');
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000) throw new Error('history retention interval must be at least 1000ms');
  if (!timerApi || typeof timerApi.setInterval !== 'function' || typeof timerApi.clearInterval !== 'function') throw new Error('timerApi is invalid');

  let timer = null;
  let running = null;
  let active = false;

  const reportFailure = (error, accountId = null) => {
    try {
      (logger.error || console.error).call(logger, JSON.stringify({
        time: new Date().toISOString(),
        event: 'history_trash_retention_failed',
        ...(accountId ? { accountId } : {}),
        error: error?.message || String(error)
      }));
    } catch {}
  };

  const run = async () => {
    try {
      await ready;
      const accounts = await accountStore.list();
      let purged = 0;
      const failures = [];
      for (const account of accounts) {
        try {
          const ids = await historyStoreFactory(account).pruneExpiredTrash();
          purged += ids.length;
          if (ids.length) {
            try {
              (logger.info || console.info).call(logger, JSON.stringify({
                time: new Date().toISOString(),
                event: 'history_trash_retention_pruned',
                accountId: account.id,
                count: ids.length
              }));
            } catch {}
          }
        } catch (error) {
          failures.push({ accountId: account.id, error: error?.message || String(error) });
          reportFailure(error, account.id);
        }
      }
      return { accounts: accounts.length, purged, failures };
    } catch (error) {
      reportFailure(error);
      return { accounts: 0, purged: 0, failures: [{ accountId: null, error: error?.message || String(error) }] };
    }
  };

  const scan = () => {
    if (running) return running;
    running = run().finally(() => { running = null; });
    return running;
  };

  return Object.freeze({
    start() {
      active = true;
      if (timer === null) {
        timer = timerApi.setInterval(() => { if (active) void scan(); }, intervalMs);
        timer?.unref?.();
      }
      return scan();
    },
    stop() {
      active = false;
      if (timer !== null) timerApi.clearInterval(timer);
      timer = null;
    },
    scan,
    waitForIdle() { return running || Promise.resolve(); },
    get active() { return active; }
  });
}

export function createWebServer(options = {}) {
  const handler = createHandler(options);
  let server;
  if (options.http) server = http.createServer(handler);
  else {
    const certFile = options.tlsCert || process.env.PANEL_TLS_CERT || process.env.CODEX_WEB_TLS_CERT || path.join(ROOT, 'certs/server.crt');
    const keyFile = options.tlsKey || process.env.PANEL_TLS_KEY || process.env.CODEX_WEB_TLS_KEY || path.join(ROOT, 'certs/server.key');
    if (!options.tls && (!certFile || !keyFile)) throw new Error('TLS certificate and key are required');
    server = https.createServer(options.tls || { cert: requireFile(certFile), key: requireFile(keyFile) }, handler);
  }
  if (options.historyRetention !== false) {
    const retention = createHistoryTrashRetention({
      accountStore: handler.context.accountStore,
      historyStoreFactory: (account) => accountHistoryStore(handler.context, account),
      ready: handler.ready
    });
    Object.defineProperty(server, 'historyTrashRetention', { value: retention });
    server.on('listening', () => { void retention.start(); });
    server.on('close', () => retention.stop());
  }
  return tuneServer(server);
}
function requireFile(file) { return fsSync.readFileSync(file); }
function tuneServer(server) { server.headersTimeout = 15000; server.requestTimeout = 20000; server.keepAliveTimeout = 5000; server.maxRequestsPerSocket = 100; return server; }

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--create-auth') {
    const password = process.env.PANEL_INITIAL_PASSWORD || process.env.CODEX_WEB_INITIAL_PASSWORD;
    if (!password) throw new Error('PANEL_INITIAL_PASSWORD is required');
    const username = process.env.PANEL_USERNAME || process.env.CODEX_WEB_USERNAME || 'admin';
    await saveAuth(OPTIONS.authFile, username, password);
    console.log(`authentication file created for ${username}: ${OPTIONS.authFile}`);
  } else {
    const server = createWebServer(); const host = process.env.PANEL_HOST || process.env.CODEX_WEB_HOST || '127.0.0.1'; const port = Number(process.env.PANEL_PORT || process.env.CODEX_WEB_PORT || 8787); server.listen(port, host, () => console.log(`codex-poem-web listening on ${host}:${port}`));
  }
}
