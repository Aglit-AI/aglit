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
  if (result.error || result.signal || result.status !== 0) throw Error('RELEASE_NPM_COMMAND_FAILED');
  return result.stdout;
}
function runAsync(packageRoot, args, options = {}) {
  const {timeout = 120000, maxBuffer = 4 * 1024 ** 2, ...rest} = options;
  return new Promise((resolve, reject) => {
    let child, stdout = '', stderrBytes = 0, bytes = 0, failure = false, timer;
    const failed = () => { failure = true; child?.kill(); };
    try { child = spawn(process.execPath, [entry(packageRoot), ...args], {...rest, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true}); }
    catch { reject(Error('RELEASE_NPM_COMMAND_FAILED')); return; }
    timer = setTimeout(failed, timeout);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', data => { bytes += Buffer.byteLength(data); if (bytes > maxBuffer) failed(); else stdout += data; });
    child.stderr.on('data', data => { stderrBytes += data.length; if (stderrBytes > maxBuffer) failed(); });
    child.once('error', () => { failure = true; });
    child.once('close', (status, signal) => { clearTimeout(timer); if (failure || signal || status !== 0) reject(Error('RELEASE_NPM_COMMAND_FAILED')); else resolve(stdout); });
  });
}
module.exports = {VERSION, entry, run, runAsync};
