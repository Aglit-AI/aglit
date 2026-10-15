'use strict';
const fs = require('node:fs'), path = require('node:path');
const { performance } = require('node:perf_hooks');
const { spawnSync } = require('node:child_process');

function startStage(product, stage) {
  if (![product, stage].every(v => typeof v === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(v))) throw Error('Invalid build stage');
  const startedAt = new Date().toISOString(), start = performance.now();
  let finished = false;
  return status => {
    if (finished) return;
    finished = true;
    const record = { version: 1, product, stage, startedAt, finishedAt: new Date().toISOString(), elapsedMs: Math.round(performance.now() - start), status };
    const line = JSON.stringify({ buildTiming: record }) + '\n';
    process.stdout.write(line);
    const file = process.env.AGLIT_BUILD_TIMINGS_FILE;
    if (file) {
      if (!path.isAbsolute(file) || path.basename(file) !== 'build-timings.jsonl') throw Error('Invalid build timing destination');
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
      try { if (!fs.fstatSync(fd).isFile()) throw Error('Invalid build timing file'); fs.writeSync(fd, line); } finally { fs.closeSync(fd); }
    }
  };
}

if (require.main === module) {
  const [product, stage, separator, executable, ...args] = process.argv.slice(2);
  if (separator !== '--' || !executable) throw Error('Usage: build-stage.cjs product stage -- executable [args]');
  const finish = startStage(product, stage);
  const result = spawnSync(executable, args, { stdio: 'inherit', env: process.env, shell: process.platform === 'win32' });
  finish(result.status === 0 ? 'succeeded' : 'failed');
  process.exitCode = result.status === 0 ? 0 : (result.status || 1);
}
module.exports = { startStage };
