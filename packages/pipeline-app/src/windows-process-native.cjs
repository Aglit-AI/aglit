'use strict';
// The one way Pipeline code reads Windows process facts (start time, parent,
// owner SID, image path, command line). It runs the packaged native helper,
// which asks the kernel directly; no PowerShell, no WMI. Those made each lookup
// take seconds on a loaded host, the 3 s limits expired, and custody checks
// silently lost the start time.
//
// Native source: packages/desktop-app/native/windows-process-helper.
const fs = require('node:fs');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');

const HELPER = 'WindowsProcessHelper.exe';
// A call costs one process start (under a second even on a saturated host). The
// limit only bounds a host that has stopped scheduling work, and it is reported
// as an error, never as "no process".
const TIMEOUT_MS = 15000;
const MAX_OUTPUT = 16 * 1024 * 1024;

// Fixed layouts, never a search:
// 1. the packaged controller keeps the helper in pipeline-resources next to its
//    bundle (and lists it in its manifest);
// 2. a source checkout uses the helper's own build output
//    (packages/desktop-app/scripts/build-windows-process-helper.js);
// 3. a source script run by the packaged runtime uses that runtime's copy.
function helperCandidates() {
  return [
    path.join(__dirname, 'pipeline-resources', HELPER),
    path.resolve(__dirname, '../../desktop-app/native/windows-process-helper/bin/Release/net8.0/win-x64/publish', HELPER),
    path.join(path.dirname(process.execPath), 'resources', 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'electron', 'pipeline-resources', HELPER),
  ];
}

let resolved;
function helperPath() {
  if (resolved) return resolved;
  if (process.platform !== 'win32') throw Error('The Windows process helper runs only on Windows');
  for (const candidate of helperCandidates()) {
    let stat;
    try { stat = fs.lstatSync(candidate); } catch { continue; }
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error(`Windows process helper is not a regular file: ${candidate}`);
    resolved = candidate;
    return resolved;
  }
  throw Error(`Windows process helper is missing; looked in ${helperCandidates().join(', ')}`);
}

function environment() {
  const root = process.env.SystemRoot;
  return root ? { SystemRoot: root } : {};
}

function failure(args, error) {
  const detail = String(error?.stderr || '').trim().split(/\r?\n/).filter(Boolean).pop();
  const reason = error?.code === 'ETIMEDOUT' || error?.signal === 'SIGTERM'
    ? `timed out after ${TIMEOUT_MS} ms`
    : detail || error?.message || String(error);
  const wrapped = Error(`Windows process helper ${args[0]} failed: ${reason}`);
  wrapped.code = 'AGLIT_WINDOWS_PROCESS_HELPER';
  wrapped.helperExit = typeof error?.status === 'number' ? error.status : null;
  return wrapped;
}

const options = () => ({ encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true,
  env: environment(), stdio: ['ignore', 'pipe', 'pipe'] });

function run(args) {
  try {
    return JSON.parse(execFileSync(helperPath(), args, options()));
  } catch (error) {
    throw failure(args, error);
  }
}

function runAsync(args) {
  return new Promise((resolve, reject) => {
    let file;
    try { file = helperPath(); } catch (error) { reject(error); return; }
    execFile(file, args, options(), (error, stdout, stderr) => {
      if (error) { error.stderr = stderr; reject(failure(args, error)); return; }
      try { resolve(JSON.parse(stdout)); } catch (parseError) { reject(failure(args, parseError)); }
    });
  });
}

const pidArgument = pid => {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 0xffffffff) throw Error('Native process identity required');
  return String(pid);
};

/** {pid, alive:false} or {pid, alive:true, birth, parent, sid, executable, commandLine, argv}. */
function processInfo(pid) {
  const row = run(['identity', pidArgument(pid)]);
  if (!row || row.pid !== pid || typeof row.alive !== 'boolean') throw Error('Windows process helper returned an invalid identity');
  return row;
}

async function processInfoAsync(pid) {
  const row = await runAsync(['identity', pidArgument(pid)]);
  if (!row || row.pid !== pid || typeof row.alive !== 'boolean') throw Error('Windows process helper returned an invalid identity');
  return row;
}

/** fromPid, its parent, ... ending at toPid (at most 16 rows), or null when that chain cannot be proven. */
function processAncestry(fromPid, toPid) {
  try {
    return run(['ancestry', pidArgument(fromPid), pidArgument(toPid)]);
  } catch (error) {
    if (error.helperExit === 3) return null;
    throw error;
  }
}

/** Every process except the helper: {pid, alive, birth, parent, commandLine}; details are null where Windows denies access. */
function processList() {
  const rows = run(['list']);
  if (!Array.isArray(rows)) throw Error('Windows process helper returned an invalid process list');
  return rows;
}

module.exports = { processInfo, processInfoAsync, processAncestry, processList, helperCandidates, HELPER };
