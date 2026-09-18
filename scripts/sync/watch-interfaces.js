#!/usr/bin/env node
const path = require('node:path');
const { spawn } = require('node:child_process');
const chokidar = require('chokidar');

const root = path.resolve(__dirname, '../..');
const schemaRoot = path.join(root, 'packages/types/schema/tool-schemas');
const apiPath = path.join(root, 'packages/types/schema/tools-api.openapi.yaml');
const taskPath = path.join(root, 'packages/types/src/task-interface-reference.ts');
const pending = new Set(['agent', 'tool', 'task']);
let timer;
let child;
let stopping = false;

// One owner debounces bursts and runs generators serially. Changes during a run
// are retained for the next pass, including nested schema additions/deletions.
async function flush() {
  if (child || stopping) return;
  for (const name of [...pending]) {
    if (stopping) break;
    pending.delete(name);
    await new Promise(resolve => {
      child = spawn(process.execPath, [path.join(__dirname, `sync-${name}-interface.js`)], {
        cwd: root,
        stdio: 'inherit',
      });
      child.on('error', error => console.error('[interfaces-watch]', error.message));
      child.on('close', code => {
        if (code && !stopping)
          console.error(`[interfaces-watch] ${name} exited ${code}; waiting for the next edit`);
        child = null;
        resolve();
      });
    });
  }
  if (pending.size && !stopping) schedule();
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(flush, 150);
}

const watcher = chokidar.watch([schemaRoot, apiPath, taskPath], { ignoreInitial: true });
watcher.on('all', (_event, file) => {
  if (file === taskPath) pending.add('task');
  else if (file === apiPath) pending.add('tool');
  else if (file.endsWith('.yaml')) {
    pending.add('agent');
    pending.add('tool');
  }
  if (pending.size) schedule();
});
watcher.on('error', error => console.error('[interfaces-watch]', error.message));
watcher.on('ready', schedule);

async function stop() {
  stopping = true;
  clearTimeout(timer);
  await watcher.close();
  child?.kill('SIGTERM');
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
