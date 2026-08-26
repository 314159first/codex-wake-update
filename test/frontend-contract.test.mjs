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
    'history-select-all', 'restore-selected-history', 'purge-selected-history',
    'log-account', 'log-file', 'log-actions', 'legacy-account-banner',
    'manage-accounts', 'pool-account-count', 'pool-running-count', 'pool-failed-count'
  ]) assert.ok(htmlIds.includes(required), `missing required frontend target: ${required}`);

  for (const endpoint of [
    '/api/legacy-account/import', '/history-trash', '/logs/files', '/logs/download',
    '/history/'
  ]) assert.match(script, new RegExp(endpoint.replaceAll('/', '\\/'), 'u'));

  assert.match(script, /function selectAllHistoryResults/u);
  assert.match(script, /选择全部结果/u);
  assert.match(script, /\/api\/history\/delete-all/u);
  assert.match(script, /allEndpoint: 'restore-all'/u);
  assert.match(script, /allEndpoint: 'purge-all'/u);
  assert.doesNotMatch(script, /historyRequest\(\{ offset: 0, limit: 500 \}\)/u);
  assert.match(script, /executeHistoryBatches\(batches, 'batch-delete', 'POST'\)/u);
  assert.match(script, /endpoint: 'batch-restore'.+method: 'POST'/u);
  assert.match(script, /endpoint: 'batch-purge'.+method: 'DELETE'/u);
  assert.match(script, /function formatShanghaiLogTimestamp/u);
  assert.match(script, /timeZone: 'Asia\/Shanghai'/u);
  assert.match(script, /function splitLogLine/u);
  assert.match(html, /记录时间统一按北京时间 UTC\+8 显示/u);
  assert.match(html, /面板时间按北京时间 UTC\+8 显示/u);
});
