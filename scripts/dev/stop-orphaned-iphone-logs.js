#!/usr/bin/env node

const { execFileSync } = require('node:child_process');
const path = require('node:path');

function readProcesses(args) {
  const output = execFileSync('/bin/ps', args, {
    encoding: 'utf8', timeout: 5000, maxBuffer: 4 * 1024 * 1024,
  });
  return output.split('\n').flatMap(line => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/);
    return match ? [{
      pid: Number(match[1]), ppid: Number(match[2]),
      uid: Number(match[3]), command: match[4],
    }] : [];
  });
}

function isOrphanedCollector(proc, uid) {
  return proc && proc.uid === uid && proc.ppid === 1 &&
    path.basename(proc.command) === 'idevicesyslog';
}

function stopOrphanedIphoneLogs(dryRun) {
  const uid = process.getuid();
  const result = { stopped: [], wouldStop: [], errors: [] };
  const processes = readProcesses(['axo', 'pid=,ppid=,uid=,comm=']);
  for (const proc of processes) {
    if (!isOrphanedCollector(proc, uid)) continue;
    try {
      // Recheck identity and ownership immediately before signalling a PID.
      const current = readProcesses(['-p', String(proc.pid), '-o', 'pid=,ppid=,uid=,comm='])[0];
      if (!isOrphanedCollector(current, uid) || current.command !== proc.command) continue;
      if (dryRun) {
        result.wouldStop.push(proc.pid);
      } else {
        process.kill(proc.pid, 'SIGTERM');
        result.stopped.push(proc.pid);
      }
    } catch (error) {
      // ps exits with status 1 if the process disappeared before the recheck.
      if (error.status !== 1 && error.code !== 'ESRCH') {
        result.errors.push({ pid: proc.pid, message: error.message });
      }
    }
  }
  return result;
}

const args = process.argv.slice(2);
if (args.some(arg => arg !== '--dry-run')) {
  console.error('Usage: node scripts/dev/stop-orphaned-iphone-logs.js [--dry-run]');
  process.exitCode = 2;
} else if (process.platform !== 'darwin') {
  console.log('[iphone-logs] Cleanup applies only to macOS.');
} else {
  try {
    const result = stopOrphanedIphoneLogs(args.includes('--dry-run'));
    console.log('[iphone-logs] ' + JSON.stringify(result));
    if (result.errors.length > 0) process.exitCode = 1;
  } catch (error) {
    console.error('[iphone-logs] ' + error.message);
    process.exitCode = 1;
  }
}
