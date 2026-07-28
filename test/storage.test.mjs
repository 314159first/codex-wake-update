import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../lib/validation.mjs';
import { writeConfig } from '../lib/storage.mjs';

test('config output includes fixed advanced paths without exposing them to the client schema', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-poem-config-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'codex-poem.env');
  await writeConfig(file, DEFAULT_CONFIG);
  const text = await fs.readFile(file, 'utf8');
  assert.match(text, /^CODEX_BIN=\/usr\/local\/bin\/codex$/mu);
  assert.match(text, /^RECOVERY_HELPER=\/root\/codex_recovery_pool\.mjs$/mu);
  assert.match(text, /^TUI_RUNNER=\/root\/codex_tui_runner\.mjs$/mu);
  assert.match(text, /^RECOVERY_STATE_FILE=\/root\/\.local\/state\/codex-poem\/recovery\.json$/mu);
  assert.match(text, /^CODEX_TUI_WORK_DIR=\/root\/\.local\/state\/codex-poem\/tui$/mu);
  assert.match(text, /^CODEX_SESSIONS_DIR=\/root\/\.codex\/sessions$/mu);
  assert.match(text, /^TASK_FILE=\/root\/codex_task_types\.txt$/mu);
  assert.match(text, /^RECOVERY_ENABLED=0$/mu);
  assert.match(text, /^ALLOWED_WINDOWS=08:30-12:00,14:00-18:00,19:00-23:00$/mu);
});
