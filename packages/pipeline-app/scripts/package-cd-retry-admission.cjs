'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

/** This is an observation, never a process stop. Unknown native ownership keeps
 * the original failed occurrence held. The caller owns the existing queue lock. */
function nativeActivityObservation(directory) {
  try {
    const root = fs.realpathSync(directory);
    if (root !== path.resolve(directory) || !fs.lstatSync(root).isDirectory()) return 'reconciliation-unavailable';
    if (process.platform === 'win32') {
      // Command lines alone cannot recover legacy detached-child custody.
      const script = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress';
      const rows = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {encoding:'utf8',timeout:5000,maxBuffer:8*1024*1024,windowsHide:true}));
      if (!Array.isArray(rows) || rows.length > 32768) return 'reconciliation-unavailable';
      const parents = new Map(rows.map(row => [row.ProcessId, row.ParentProcessId])), own = new Set([process.pid]);
      for (let pid = process.pid, i = 0; i < 64 && parents.has(pid); i++) { pid = parents.get(pid); if (pid < 1 || own.has(pid)) break; own.add(pid); }
      return rows.some(row => !own.has(row.ProcessId) && typeof row.CommandLine === 'string' && row.CommandLine.toLowerCase().includes(root.toLowerCase())) ? 'native-work-active' : null;
    }
    if (process.platform !== 'darwin') return 'reconciliation-unavailable';
    const rows = execFileSync('/bin/ps', ['-axo','pid=,ppid=,command='], {encoding:'utf8',timeout:5000,maxBuffer:8*1024*1024}).split('\n').filter(Boolean).map(line => line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/));
    if (rows.some(row => !row)) return 'reconciliation-unavailable';
    const parents = new Map(rows.map(row => [Number(row[1]), Number(row[2])])), own = new Set([process.pid]);
    for (let pid = process.pid, i = 0; i < 64 && parents.has(pid); i++) { pid = parents.get(pid); if (pid < 1 || own.has(pid)) break; own.add(pid); }
    if (rows.some(row => !own.has(Number(row[1])) && row[3].includes(root))) return 'native-work-active';
    const observed = spawnSync('/usr/sbin/lsof', ['-nP','-a','-d','cwd','-Fpn'], {encoding:'utf8',timeout:5000,maxBuffer:8*1024*1024});
    if (observed.error || ![0,1].includes(observed.status) || observed.stderr.trim()) return 'reconciliation-unavailable';
    let pid;
    for (const line of observed.stdout.split('\n')) {
      if (line.startsWith('p')) { pid = Number(line.slice(1)); if (!Number.isSafeInteger(pid)) return 'reconciliation-unavailable'; }
      else if (line.startsWith('n') && (line.slice(1) === root || line.slice(1).startsWith(root + path.sep)) && !own.has(pid)) return 'native-work-active';
    }
    return null;
  } catch { return 'reconciliation-unavailable'; }
}

function nativeRetryQuiescence(directory, state) {
  // The package worker owns the durable package lane. A daemon/editor with a
  // checkout in its argv or cwd is not a release owner. Retrying the same failed
  // occurrence still requires its explicit native-command closure receipt.
  return state.failureCommandClosed === true ? null : 'reconciliation-unavailable';
}

async function retryAdmission({target, state, request}) {
  const closure = nativeRetryQuiescence(target.directory, state);
  if (closure) return {allowed:false, reason:closure};
  if (request.stage !== 'build' && !target.stages.includes(request.stage)) return {allowed:false,reason:'stale-state'};
  // Source, configuration and failure identity are bound by the recovery
  // journal. Each package command owns its external replay/idempotence checks.
  return {allowed:true};
}

module.exports = { nativeActivityObservation, nativeRetryQuiescence, retryAdmission };
