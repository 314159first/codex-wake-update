import { execFile } from 'node:child_process';
import { ACCOUNT_ID_PATTERN } from './accounts.mjs';

const SYSTEMCTL = '/usr/bin/systemctl';
const JOURNALCTL = '/usr/bin/journalctl';
const SERVICE = 'codex-poem.service';
const ACCOUNT_SERVICE_PREFIX = 'codex-wake-account@';

export function run(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: options.timeout ?? 15000, maxBuffer: options.maxBuffer ?? 1024 * 1024, env: options.env || { PATH: '/usr/sbin:/usr/bin:/sbin:/bin' } }, (error, stdout, stderr) => {
      if (error) { error.stdout = stdout; error.stderr = stderr; error.statusCode = 502; error.apiCode = 'COMMAND_FAILED'; error.publicMessage = '系统服务命令执行失败，请查看日志后重试'; reject(error); return; }
      resolve({ stdout, stderr });
    });
  });
}

export async function serviceAction(action) {
  if (!['start', 'stop', 'restart'].includes(action)) throw new Error('unsupported service action');
  return run(SYSTEMCTL, [action, SERVICE]);
}

function accountService(id) {
  if (!ACCOUNT_ID_PATTERN.test(String(id || ''))) throw new Error('invalid account id');
  return `${ACCOUNT_SERVICE_PREFIX}${id}.service`;
}

function parseSystemStatus(stdout) {
  const values = {};
  for (const line of stdout.split('\n')) { const i = line.indexOf('='); if (i > 0) values[line.slice(0, i)] = line.slice(i + 1); }
  return { ...values, enabled: values.UnitFileState === 'enabled' || values.UnitFileState === 'enabled-runtime' };
}

async function statusFor(service) {
  const fields = ['Id', 'ActiveState', 'SubState', 'MainPID', 'ExecMainStartTimestamp', 'Result', 'LoadState', 'UnitFileState', 'ExecMainCode', 'ExecMainStatus'];
  const show = await run(SYSTEMCTL, ['show', service, '--no-pager', ...fields.map((field) => `-p${field}`)]);
  return parseSystemStatus(show.stdout);
}

export async function accountServiceAction(id, action) {
  if (!['start', 'stop', 'restart'].includes(action)) throw new Error('unsupported account service action');
  return run(SYSTEMCTL, [action, accountService(id)]);
}

export async function setAccountEnabled(id, enabled) {
  if (typeof enabled !== 'boolean') throw new Error('enabled must be boolean');
  return run(SYSTEMCTL, [enabled ? 'enable' : 'disable', '--now', accountService(id)]);
}

export async function accountSystemStatus(id) { return statusFor(accountService(id)); }

export async function accountSystemStatuses(ids) {
  if (!Array.isArray(ids)) throw new Error('account ids must be an array');
  if (!ids.length) return new Map();
  const services = ids.map(accountService);
  const fields = ['Id', 'ActiveState', 'SubState', 'MainPID', 'ExecMainStartTimestamp', 'Result', 'LoadState', 'UnitFileState', 'ExecMainCode', 'ExecMainStatus'];
  const show = await run(SYSTEMCTL, ['show', ...services, '--no-pager', ...fields.map((field) => `-p${field}`)]);
  const blocks = show.stdout.trim().split(/\n\s*\n/u).filter(Boolean);
  const byService = new Map(blocks.map((block) => {
    const status = parseSystemStatus(block);
    return [status.Id, status];
  }));
  return new Map(ids.map((id) => [id, byService.get(accountService(id)) || { ActiveState: 'inactive', SubState: 'dead', MainPID: '0', LoadState: 'not-found', UnitFileState: 'disabled', enabled: false }]));
}

export async function accountLogs(id, limit = 100) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('invalid log limit');
  const result = await run(JOURNALCTL, ['-u', accountService(id), '--no-pager', '-n', String(limit), '-o', 'short-iso']);
  return result.stdout;
}

export async function setAutostart(enabled) { return run(SYSTEMCTL, [enabled ? 'enable' : 'disable', SERVICE]); }
export async function daemonReload() { return run(SYSTEMCTL, ['daemon-reload']); }

export async function systemStatus() {
  return statusFor(SERVICE);
}

export async function logs(limit = 100) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('invalid log limit');
  const result = await run(JOURNALCTL, ['-u', SERVICE, '--no-pager', '-n', String(limit), '-o', 'short-iso']);
  return result.stdout;
}

export async function daemonCheck(configFile, env) {
  const controlled = Object.fromEntries(Object.entries(env).map(([key, value]) => [key, String(value)]));
  try {
    return await run('/root/codex_poem_daemon.sh', ['--check-config'], {
      timeout: 10000,
      env: {
        PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
        HOME: '/root', CODEX_HOME: '/root/.codex', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8',
        CONFIG_FILE: configFile, ...controlled
      }
    });
  } catch (error) {
    const detail = String(error.stderr || error.stdout || '').trim().split('\n').at(-1)?.slice(0, 300);
    error.statusCode = 400;
    error.apiCode = 'CONFIG_CHECK_FAILED';
    error.publicMessage = detail ? `配置未通过守护程序检查：${detail}` : '配置未通过守护程序检查';
    throw error;
  }
}
