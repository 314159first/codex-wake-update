import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuthManager, saveAuth } from './lib/auth.mjs';
import { configToEnv, cloneDefaultConfig, validateConfig } from './lib/validation.mjs';
import { readConfig, readTasks, readText, writeConfig, writeTasks } from './lib/storage.mjs';
import { daemonCheck, daemonReload, logs, serviceAction, setAutostart, systemStatus } from './lib/system.mjs';
import { SerialQueue } from './lib/serial.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SESSION_COOKIE = '__Host-codex_session';
const OPTIONS = {
  staticDir: process.env.CODEX_WEB_STATIC_DIR || path.join(ROOT, 'public'),
  configFile: process.env.CODEX_POEM_ENV_FILE || '/root/codex-poem.env',
  tasksFile: process.env.CODEX_TASK_FILE || '/root/codex_task_types.txt',
  historyFile: process.env.CODEX_HISTORY_FILE || '/root/codex_task_history.tsv',
  statusFile: process.env.CODEX_STATUS_FILE || '/run/codex-poem/status.json',
  authFile: process.env.PANEL_AUTH_FILE || process.env.CODEX_WEB_AUTH_FILE || path.join(ROOT, 'auth.json')
};

function parseCookies(value = '') { return Object.fromEntries(value.split(';').map((part) => part.trim().split('=').map(decodeURIComponent)).filter(([key, val]) => key && val !== undefined)); }
function audit(event, details = {}) { console.info(JSON.stringify({ time: new Date().toISOString(), event, ...details })); }
function send(res, status, body, headers = {}) { const data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Content-Length': data.length, ...headers }); res.end(data); }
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
  const auth = options.authManager || new AuthManager({ file: cfg.authFile });
  let initialized = false;
  const ready = auth.init();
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
  return handle;
}

async function apiRequest(req, res, url, cfg, auth) {
  const route = url.pathname;
  if (route === '/api/session' && req.method === 'GET') { const session = auth.session(parseCookies(req.headers.cookie)[SESSION_COOKIE]); return send(res, 200, session ? { authenticated: true, username: session.username, csrfToken: session.csrf } : { authenticated: false }); }
  if (route === '/api/login' && req.method === 'POST') { const input = await body(req); const ip = req.socket.remoteAddress || 'unknown'; try { const result = await auth.login(ip, input.username, input.password); audit('login_success', { ip }); setCookie(res, SESSION_COOKIE, result.token); return send(res, 200, { authenticated: true, username: result.username, csrfToken: result.csrf }); } catch (error) { audit('login_failure', { ip }); return errorResponse(res, error); } }
  const write = ['POST', 'PUT', 'DELETE'].includes(req.method);
  if (route === '/api/logout' && req.method === 'POST') { const session = authRequired(req, res, auth, true); if (!session) return; auth.logout(parseCookies(req.headers.cookie)[SESSION_COOKIE]); setCookie(res, SESSION_COOKIE, '', 0); return send(res, 200, { ok: true }); }
  if (!authRequired(req, res, auth, write)) return;
  if (route === '/api/status' && req.method === 'GET') return send(res, 200, await runtimeStatus(cfg));
  if (route === '/api/status/stream' && req.method === 'GET') return statusStream(req, res, cfg);
  if (route.startsWith('/api/service/') && req.method === 'POST') { const action = route.slice('/api/service/'.length); await serviceAction(action); audit('service_action', { action, ip: req.socket.remoteAddress || 'unknown' }); return send(res, 200, { ok: true, action }); }
  if (route === '/api/autostart' && req.method === 'PUT') { const input = await body(req); if (typeof input.enabled !== 'boolean') throw new Error('enabled must be boolean'); await setAutostart(input.enabled); audit('autostart_change', { enabled: input.enabled, ip: req.socket.remoteAddress || 'unknown' }); return send(res, 200, { ok: true, enabled: input.enabled }); }
  if (route === '/api/config' && req.method === 'GET') return send(res, 200, await readConfig(cfg.configFile, cloneDefaultConfig()));
  if (route === '/api/config' && req.method === 'PUT') {
    const next = validateConfig(await body(req));
    return cfg.configQueue.run(async () => {
      const previous = await readConfig(cfg.configFile, cloneDefaultConfig()); const before = await systemStatus();
      const wasRunning = ['active', 'activating', 'reloading'].includes(before.ActiveState);
      const checkFile = `${cfg.configFile}.check.${process.pid}.${crypto.randomUUID()}`;
      try { await writeConfig(checkFile, next); await daemonCheck(checkFile, configToEnv(next)); }
      finally { await fs.rm(checkFile, { force: true }); }
      await writeConfig(cfg.configFile, next);
      try { await daemonReload(); if (wasRunning) await serviceAction('restart'); }
      catch (error) {
        try { await writeConfig(cfg.configFile, previous); await daemonReload(); if (wasRunning) await serviceAction('restart'); }
        catch (rollbackError) {
          const severe = new Error('configuration apply and rollback both failed', { cause: rollbackError }); severe.statusCode = 500; severe.apiCode = 'CONFIG_ROLLBACK_FAILED'; severe.publicMessage = '配置应用失败且无法自动回滚，请立即检查面板和守护服务日志'; throw severe;
        }
        error.apiCode = 'CONFIG_APPLY_FAILED_ROLLED_BACK'; error.publicMessage = '新配置应用失败，已自动恢复上一份配置；请查看守护服务日志'; throw error;
      }
      audit('config_saved', { restarted: wasRunning, ip: req.socket.remoteAddress || 'unknown' }); return send(res, 200, next);
    });
  }
  if (route === '/api/tasks' && req.method === 'GET') return send(res, 200, { tasks: await readTasks(cfg.tasksFile) });
  if (route === '/api/tasks' && req.method === 'PUT') { const input = await body(req, 3 * 1024 * 1024); if (!Array.isArray(input.tasks)) throw new Error('tasks must be an array'); return cfg.tasksQueue.run(async () => { const tasks = await writeTasks(cfg.tasksFile, input.tasks); audit('tasks_saved', { count: tasks.length, ip: req.socket.remoteAddress || 'unknown' }); return send(res, 200, { tasks }); }); }
  if (route === '/api/history' && req.method === 'GET') return send(res, 200, await history(cfg.historyFile, url.searchParams));
  if (route === '/api/logs' && req.method === 'GET') return send(res, 200, { logs: await logs(Number(url.searchParams.get('limit') || 100)) });
  if (route === '/api/password' && req.method === 'POST') { const input = await body(req); await auth.changePassword(input.currentPassword, input.newPassword); audit('password_changed', { ip: req.socket.remoteAddress || 'unknown' }); setCookie(res, SESSION_COOKIE, '', 0); return send(res, 200, { ok: true }); }
  send(res, 404, { error: 'not found' });
}

async function runtimeStatus(cfg) {
  const status = await (cfg.statusProvider || systemStatus)();
  let daemon = null;
  try { daemon = JSON.parse(await fs.readFile(cfg.statusFile, 'utf8')); } catch {}
  const stats = await historyStats(cfg.historyFile);
  return { ...status, daemon, ...stats, lastError: daemon?.lastError || daemon?.last_error || null };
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
  let debounce = null;
  let watcher = null;
  const push = async () => {
    if (closed) return;
    try { res.write(`event: status\ndata: ${JSON.stringify(await runtimeStatus(cfg))}\n\n`); }
    catch (error) { if (!closed) res.write(`event: status-error\ndata: ${JSON.stringify({ message: error.message })}\n\n`); }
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
  const heartbeat = setInterval(() => { if (!closed) res.write(': keepalive\n\n'); }, 15_000);
  heartbeat.unref?.();
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(debounce);
    watcher?.close();
  };
  req.once('close', close);
  res.once('close', close);
  res.write('retry: 3000\n\n');
  await push();
}

async function history(file, params) {
  const limit = integerParameter(params, 'limit', 50, 1, 200);
  const offset = integerParameter(params, 'offset', 0, 0, 100000000);
  const date = params.get('date'); const query = (params.get('task') || '').trim().toLocaleLowerCase('zh-CN');
  if (date && !validDate(date)) throw new Error('date must use YYYY-MM-DD format');
  if (query.length > 200) throw new Error('task query is too long');
  const lines = (await readText(file)).split(/\r?\n/u).filter(Boolean);
  const items = lines.map((line) => { const [timestamp, recordDate, taskId, taskName, ...content] = line.split('\t'); return { timestamp: Number(timestamp), date: recordDate, taskId: Number(taskId), taskName, content: content.join('\t') }; }).filter((item) => {
    const haystack = `${item.taskId}\n${item.taskName}\n${item.content}`.toLocaleLowerCase('zh-CN');
    return (!date || item.date === date) && (!query || haystack.includes(query));
  }).reverse();
  return { items: items.slice(offset, offset + limit), total: items.length, offset, limit };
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

export function createWebServer(options = {}) {
  const handler = createHandler(options);
  if (options.http) return tuneServer(http.createServer(handler));
  const certFile = options.tlsCert || process.env.PANEL_TLS_CERT || process.env.CODEX_WEB_TLS_CERT || path.join(ROOT, 'certs/server.crt');
  const keyFile = options.tlsKey || process.env.PANEL_TLS_KEY || process.env.CODEX_WEB_TLS_KEY || path.join(ROOT, 'certs/server.key');
  if (!options.tls && (!certFile || !keyFile)) throw new Error('TLS certificate and key are required');
  return tuneServer(https.createServer(options.tls || { cert: requireFile(certFile), key: requireFile(keyFile) }, handler));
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
