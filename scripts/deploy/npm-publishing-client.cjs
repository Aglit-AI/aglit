'use strict';
// Publication must use one tar writer across preparation, retry and readback.
const fs = require('node:fs'), path = require('node:path');
const {createRequire} = require('node:module');
const {spawnSync, spawn} = require('node:child_process');
const VERSION = '11.21.1';
function entry(packageRoot) {
  const candidates = [];
  try { candidates.push(createRequire(path.join(packageRoot, 'package.json')).resolve('npm/package.json')); } catch {}
  const directory = path.dirname(fs.realpathSync(process.execPath));
  candidates.push(path.join(directory, 'node_modules/npm/package.json'), path.resolve(directory, '../lib/node_modules/npm/package.json'));
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const manifest = JSON.parse(fs.readFileSync(candidate, 'utf8'));
    if (manifest.name !== 'npm' || manifest.version !== VERSION) continue;
    const cli = fs.realpathSync(path.join(path.dirname(candidate), 'bin/npm-cli.js'));
    if (fs.lstatSync(cli).isFile()) return cli;
  }
  throw Error('RELEASE_PINNED_NPM_CLIENT_UNAVAILABLE');
}
function run(packageRoot, args, options = {}) {
  const result = spawnSync(process.execPath, [entry(packageRoot), ...args], {encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 ** 2, stdio: 'pipe', windowsHide: true, ...options});
  if (result.error || result.signal || result.status !== 0) {
    const code = result.error?.code || String(result.stderr || '').match(/^npm (?:error|ERR!) code ([A-Z][A-Z0-9_]{1,30})\r?$/m)?.[1];
    process.stderr.write(JSON.stringify({phase: 'npm-command-failed', command: args[0], code: code ?? null, exitCode: result.status, signal: result.signal ?? null}) + '\n');
    throw Error('RELEASE_NPM_COMMAND_FAILED');
  }
  return result.stdout;
}
function runAsync(packageRoot, args, options = {}) {
  const {timeout = 120000, maxBuffer = 4 * 1024 ** 2, ...rest} = options;
  return new Promise((resolve, reject) => {
    let child, stdout = '', stderr = '', stderrBytes = 0, bytes = 0, failure, timer;
    const failed = reason => { failure ??= reason; child?.kill(); };
    try { child = spawn(process.execPath, [entry(packageRoot), ...args], {...rest, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true}); }
    catch (error) { reject(error); return; }
    timer = setTimeout(() => failed('ETIMEDOUT'), timeout);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', data => { bytes += Buffer.byteLength(data); if (bytes > maxBuffer) failed('OUTPUT_LIMIT'); else stdout += data; });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', data => {
      stderrBytes += Buffer.byteLength(data);
      if (stderrBytes > maxBuffer) failed('OUTPUT_LIMIT');
      else stderr += data;
    });
    child.once('error', error => { failure ??= error.code || 'SPAWN_FAILED'; });
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      if (!failure && !signal && status === 0) { resolve(stdout); return; }
      let registryCode;
      try { registryCode = JSON.parse(stdout)?.error?.code; } catch {}
      const stderrCode = stderr.match(/^npm (?:error|ERR!) code ([A-Z][A-Z0-9_]{1,30})\r?$/m)?.[1];
      const code = [failure, registryCode, stderrCode, signal].find(value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,30}$/.test(value));
      // Name npm's own code in the step log: a bare RELEASE_NPM_COMMAND_FAILED hid why
      // the 5.0.25084 part-06 re-upload kept failing (2026-12-08).
      process.stderr.write(JSON.stringify({phase: 'npm-command-failed', command: args[0], code: code ?? null, exitCode: status, signal: signal ?? null}) + '\n');
      reject(Object.assign(Error('RELEASE_NPM_COMMAND_FAILED'), {code, exitCode: status}));
    });
  });
}
module.exports = {VERSION, entry, run, runAsync};
