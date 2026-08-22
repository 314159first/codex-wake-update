import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function run(file, args, env, cwd = ROOT) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('pinned CLI installer preserves the complete native bundle and refuses replacement', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-pinned-cli-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const bundle = path.join(temp, 'source', 'vendor', 'test-target');
  const bin = path.join(bundle, 'bin');
  const cliRoot = path.join(temp, 'installed');
  await Promise.all([
    fs.mkdir(bin, { recursive: true }),
    fs.mkdir(path.join(bundle, 'codex-path'), { recursive: true }),
    fs.mkdir(path.join(bundle, 'codex-resources'), { recursive: true })
  ]);
  await fs.writeFile(path.join(bin, 'codex'), '#!/bin/sh\n[ -x "$(dirname -- "$0")/codex-code-mode-host" ] || exit 92\nprintf "codex-cli 0.149.0\\n"\n', { mode: 0o755 });
  await fs.writeFile(path.join(bin, 'codex-code-mode-host'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await fs.writeFile(path.join(bundle, 'codex-path', 'rg'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await fs.writeFile(path.join(bundle, 'codex-resources', 'bwrap'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await fs.writeFile(path.join(bundle, 'codex-package.json'), '{}\n');

  const env = { ...process.env, CODEX_WAKE_CLI_ROOT: cliRoot, CODEX_WAKE_PROXY_ENV: path.join(temp, 'missing-proxy.env') };
  const installer = path.join(ROOT, 'bin', 'install_pinned_codex.sh');
  const installed = await run('bash', [installer, path.join(bin, 'codex'), '0.149.0'], env);
  assert.equal(installed.code, 0, installed.stderr);
  assert.match(installed.stdout, /codex-cli 0\.149\.0/u);

  const target = path.join(cliRoot, '0.149.0');
  assert.equal((await fs.stat(target)).mode & 0o777, 0o755);
  const wrapper = await run(path.join(target, 'codex'), ['--version'], env);
  assert.equal(wrapper.code, 0, wrapper.stderr);
  assert.equal(wrapper.stdout.trim(), 'codex-cli 0.149.0');
  for (const relative of ['runtime/bin/codex', 'runtime/bin/codex-code-mode-host', 'runtime/codex-path/rg', 'runtime/codex-resources/bwrap', 'runtime/codex-package.json']) {
    await fs.access(path.join(target, relative));
  }
  const manifest = await fs.readFile(path.join(target, 'SHA256SUMS'), 'utf8');
  assert.match(manifest, /runtime\/bin\/codex-code-mode-host/u);
  assert.match(manifest, /runtime\/codex-resources\/bwrap/u);
  const checksums = await run('sha256sum', ['-c', 'SHA256SUMS'], env, target);
  assert.equal(checksums.code, 0, checksums.stderr);

  const repeated = await run('bash', [installer, path.join(bin, 'codex'), '0.149.0'], env);
  assert.equal(repeated.code, 73);
  assert.match(repeated.stderr, /refusing to overwrite/u);
});
