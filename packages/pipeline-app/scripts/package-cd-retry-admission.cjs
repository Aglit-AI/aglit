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

async function retryAdmission({target, state, request, failureFingerprint, reconcilePublicApi}) {
  const closure = nativeRetryQuiescence(target.directory, state);
  if (closure) return {allowed:false, reason:closure};
  if (request.stage === 'build' || request.stage.startsWith('verify-')) return {allowed:true};
  // These package publishers inspect exact saved version/platform asset hashes
  // and reuse matching immutable public bytes before any publication write.
  if (['packages/desktop-app','packages/host-app'].includes(target.package) && ['canary','default'].includes(request.stage)) return {allowed:true};
  if (target.package === 'packages/public-api' && request.stage === 'default' && reconcilePublicApi) {
    try {
      const result = await reconcilePublicApi({directory:target.directory,sourceCommit:request.sourceCommit,stage:request.stage,failureFingerprint,startedAt:state.startedAt,failedAt:request.failedAt});
      if (result.outcome === 'safe-retry' && result.sourceCommit === request.sourceCommit && result.stage === request.stage && result.failureFingerprint === failureFingerprint && Date.now() - result.checkedAt >= 0 && Date.now() - result.checkedAt < 30000) return {allowed:true,expiresAt:result.checkedAt+30000};
    } catch { /* Never let provider errors or credential-bearing text escape. */ }
  }
  // Mobile store uploads, Pages and service promotions have separate external
  // effects. A failed wrapper is not permission to replay their publication.
  return {allowed:false, reason:'publication-unconfirmed'};
}
module.exports = { nativeActivityObservation, nativeRetryQuiescence, retryAdmission };
