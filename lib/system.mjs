import { execFile } from 'node:child_process';

const SYSTEMCTL = '/usr/bin/systemctl';
const JOURNALCTL = '/usr/bin/journalctl';
const SERVICE = 'codex-poem.service';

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

export async function setAutostart(enabled) { return run(SYSTEMCTL, [enabled ? 'enable' : 'disable', SERVICE]); }
export async function daemonReload() { return run(SYSTEMCTL, ['daemon-reload']); }

export async function systemStatus() {
  const fields = ['ActiveState', 'SubState', 'MainPID', 'ExecMainStartTimestamp', 'Result', 'LoadState', 'UnitFileState'];
  const show = await run(SYSTEMCTL, ['show', SERVICE, '--no-pager', ...fields.map((field) => `-p${field}`)]);
  const values = {};
  for (const line of show.stdout.split('\n')) { const i = line.indexOf('='); if (i > 0) values[line.slice(0, i)] = line.slice(i + 1); }
  return { ...values, enabled: values.UnitFileState === 'enabled' || values.UnitFileState === 'enabled-runtime' };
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
