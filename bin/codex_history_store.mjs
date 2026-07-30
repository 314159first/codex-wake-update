#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountHistoryStore } from '../lib/history.mjs';

async function main() {
  const [command, taskId, taskName, content, generationId = '', mode = 'serial'] = process.argv.slice(2);
  if (command !== 'append') throw new Error('usage: codex_history_store.mjs append TASK_ID TASK_NAME CONTENT [GENERATION_ID] [MODE]');
  const accountRoot = process.env.CODEX_ACCOUNT_ROOT;
  if (!accountRoot) throw new Error('CODEX_ACCOUNT_ROOT is required');
  const metadataFile = path.join(accountRoot, 'account.json');
  const account = JSON.parse(await fs.readFile(metadataFile, 'utf8'));
  if (!account.id || account.id !== process.env.CODEX_ACCOUNT_ID) throw new Error('account metadata does not match CODEX_ACCOUNT_ID');
  const store = new AccountHistoryStore({ accountRoot, account });
  await store.init();
  const record = await store.append({
    taskId: Number(taskId),
    taskName,
    content,
    generationId: generationId || null,
    mode,
    actor: 'scheduler'
  });
  process.stdout.write(`${record.id}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`history store failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
