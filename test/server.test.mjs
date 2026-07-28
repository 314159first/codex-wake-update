import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AuthManager } from '../lib/auth.mjs';
import { createWebServer } from '../server.mjs';

test('login creates a secure session cookie and exposes CSRF token', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-poem-web-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const auth = new AuthManager({ file: path.join(dir, 'auth.json'), username: 'admin', initialPassword: 'a-strong-test-password' });
  const server = createWebServer({
    http: true,
    authManager: auth,
    staticDir: dir,
    configFile: path.join(dir, 'config'),
    tasksFile: path.join(dir, 'tasks'),
    historyFile: path.join(dir, 'history'),
    statusFile: path.join(dir, 'status'),
    statusProvider: async () => ({ ActiveState: 'active', SubState: 'running', MainPID: '42', Result: 'success', enabled: true })
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  const unauthenticated = await fetch(`http://127.0.0.1:${address.port}/api/history`);
  assert.equal(unauthenticated.status, 401);
  const response = await fetch(`http://127.0.0.1:${address.port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'a-strong-test-password' }) });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.authenticated, true);
  assert.ok(result.csrfToken);
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/u);
  assert.match(cookie, /Secure/u);
  assert.match(cookie, /SameSite=Strict/u);
  const session = await fetch(`http://127.0.0.1:${address.port}/api/session`, { headers: { cookie: cookie.split(';', 1)[0] } });
  assert.deepEqual(await session.json(), { authenticated: true, username: 'admin', csrfToken: result.csrfToken });
  const missingCsrf = await fetch(`http://127.0.0.1:${address.port}/api/logout`, { method: 'POST', headers: { cookie: cookie.split(';', 1)[0], 'content-type': 'application/json' }, body: '{}' });
  assert.equal(missingCsrf.status, 403);

  await fs.writeFile(path.join(dir, 'history'), '1\t2026-07-17\t57\tSpring 小知识\tBean 生命周期\n2\t2026-07-17\t65\tLinux 命令\t使用 ss 查看端口\n');
  const filtered = await fetch(`http://127.0.0.1:${address.port}/api/history?task=spring&offset=0&limit=20`, { headers: { cookie: cookie.split(';', 1)[0] } });
  const history = await filtered.json();
  assert.equal(history.total, 1);
  assert.equal(history.items[0].taskId, 57);
  const invalid = await fetch(`http://127.0.0.1:${address.port}/api/history?offset=-1`, { headers: { cookie: cookie.split(';', 1)[0] } });
  assert.equal(invalid.status, 400);

  await fs.writeFile(path.join(dir, 'status'), '{"phase":"recovery_pool","revision":7}\n');
  const streamController = new AbortController();
  const stream = await fetch(`http://127.0.0.1:${address.port}/api/status/stream`, {
    headers: { cookie: cookie.split(';', 1)[0] },
    signal: streamController.signal
  });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/u);
  const reader = stream.body.getReader();
  let eventText = '';
  while (!eventText.includes('event: status')) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise((resolve) => setTimeout(() => resolve({ done: true, value: new Uint8Array() }), 2000))
    ]);
    if (chunk.done) break;
    eventText += Buffer.from(chunk.value).toString('utf8');
  }
  assert.match(eventText, /event: status[\s\S]*"revision":7/u);
  streamController.abort();
});
