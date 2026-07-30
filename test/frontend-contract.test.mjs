import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('frontend literal id references exist and account data controls have stable targets', async () => {
  const [html, script] = await Promise.all([
    fs.readFile(path.join(ROOT, 'public', 'index.html'), 'utf8'),
    fs.readFile(path.join(ROOT, 'public', 'app.js'), 'utf8')
  ]);
  const htmlIds = [...html.matchAll(/\sid="([A-Za-z][A-Za-z0-9_-]*)"/gu)].map((match) => match[1]);
  assert.equal(new Set(htmlIds).size, htmlIds.length, 'HTML ids must be unique');
  const referencedIds = [...script.matchAll(/\$\('#([A-Za-z][A-Za-z0-9_-]*)'\)/gu)].map((match) => match[1]);
  const missing = [...new Set(referencedIds.filter((id) => !htmlIds.includes(id)))];
  assert.deepEqual(missing, []);
  assert.doesNotMatch(html, /\son(?:click|change|submit)=/iu);

  for (const required of [
    'api-account-detail', 'detail-account-actions', 'account-runtime-workers',
    'history-account', 'history-edit-dialog', 'history-selection-bar',
    'log-account', 'log-file', 'log-actions', 'legacy-account-banner',
    'manage-accounts', 'pool-account-count', 'pool-running-count', 'pool-failed-count'
  ]) assert.ok(htmlIds.includes(required), `missing required frontend target: ${required}`);

  for (const endpoint of [
    '/api/legacy-account/import', '/history-trash', '/logs/files', '/logs/download', '/history/batch-delete'
  ]) assert.match(script, new RegExp(endpoint.replaceAll('/', '\\/'), 'u'));
});
