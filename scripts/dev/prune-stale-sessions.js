#!/usr/bin/env node

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DAY_MS = 24 * 60 * 60 * 1000;

function readPositiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function isProtectedSessionName(name) {
  return name === 'hidden' || name.startsWith('stream-only-');
}

function listStaleSessionDirectories({ sessionsDir, olderThanDays, now = Date.now() }) {
  if (!fs.existsSync(sessionsDir)) {
    return [];
  }

  const cutoffMs = now - olderThanDays * DAY_MS;
  return fs
    .readdirSync(sessionsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !isProtectedSessionName(entry.name))
    .map(entry => {
      const fullPath = path.join(sessionsDir, entry.name);
      try {
        return { name: entry.name, fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(entry => entry && entry.mtimeMs <= cutoffMs)
    .sort((a, b) => a.mtimeMs - b.mtimeMs);
}

function pruneStaleSessions(options = {}) {
  const olderThanDays = readPositiveInteger(options.olderThanDays, 14);
  const maxDirs = readPositiveInteger(options.maxDirs, 10000);
  const sessionsDir =
    options.sessionsDir || path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI', 'sessions');
  const dryRun = options.dryRun === true;
  const candidates = listStaleSessionDirectories({ sessionsDir, olderThanDays, now: options.now });
  const removed = [];
  const failed = [];

  for (const entry of candidates.slice(0, maxDirs)) {
    try {
      if (!dryRun) {
        fs.rmSync(entry.fullPath, { recursive: true, force: true });
      }
      removed.push(entry.name);
    } catch (error) {
      failed.push({
        name: entry.name,
        reason: error instanceof Error ? error.message : 'remove_failed',
      });
    }
  }

  return { sessionsDir, olderThanDays, maxDirs, dryRun, candidateCount: candidates.length, removed, failed };
}

function main() {
  const result = pruneStaleSessions({
    sessionsDir: process.env.AGLIT_SESSION_PRUNE_DIR,
    olderThanDays: process.env.AGLIT_SESSION_RETENTION_DAYS,
    maxDirs: process.env.AGLIT_SESSION_PRUNE_MAX_DIRS,
    dryRun: process.argv.includes('--dry-run'),
  });
  process.stdout.write(
    `[session-prune] ${result.dryRun ? 'would remove' : 'removed'} ${result.removed.length}` +
      ` stale session director${result.removed.length === 1 ? 'y' : 'ies'}` +
      ` older than ${result.olderThanDays} days from ${result.sessionsDir}` +
      (result.failed.length > 0 ? `; ${result.failed.length} failed` : '') +
      '\n'
  );
  if (result.failed.length > 0) {
    process.exitCode = 1;
  }
}

module.exports = { DAY_MS, isProtectedSessionName, listStaleSessionDirectories, pruneStaleSessions };

if (require.main === module) {
  main();
}
