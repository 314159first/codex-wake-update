import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

test('all recovery error categories expose a pause toggle and fixed seconds control', async () => {
  const html = await fs.readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const fields = [
    'networkError', 'timeoutError', 'serverError', 'invalidContent',
    'duplicateContent', 'unknownError', 'rateLimitError',
    'clientForbiddenError', 'authError', 'localError'
  ];
  for (const field of fields) {
    assert.match(html, new RegExp(`name="${field}PauseEnabled"`, 'u'));
    assert.match(html, new RegExp(`name="${field}PauseSeconds"`, 'u'));
  }

  const app = await fs.readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /errorPauseFields/u);
  assert.match(app, /syncErrorPauseControls/u);
});
