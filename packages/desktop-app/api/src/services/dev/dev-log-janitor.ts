import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PathManager } from '../../utils/path-manager';
import { pruneWranglerLogs } from './wrangler-log-retention';

const { enforceAglitLogBudget, startAglitLogBudget } = require('../../../../shared/diagnostic-log-budget.cjs');

type DevLogJanitorConfig = {
  logsDir: string;
  maxLogFileBytes: number;
  keepLogFileBytes: number;
  maxLogsTotalBytes: number;
  maxVoiceDebugTotalBytes: number;
  keepChromeNativeHostBackups: number;
};

const DEFAULT_MAX_LOG_FILE_BYTES = 64 * 1024 * 1024; // 64MB
const DEFAULT_KEEP_LOG_FILE_BYTES = 8 * 1024 * 1024; // 8MB
const DEFAULT_MAX_LOGS_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2GB
const DEFAULT_MAX_VOICE_DEBUG_TOTAL_BYTES = 1024 * 1024 * 1024; // 1GB
const DEFAULT_KEEP_CHROME_NATIVE_HOST_BACKUPS = 2;

function envInt(name: string, fallback: number): number {
  const raw = (process.env[name] || '').trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function buildConfig(): DevLogJanitorConfig {
  const logsDir = PathManager.getHelperLogDirectory();

  const maxLogFileBytes =
    envInt('AGLIT_DEV_LOG_MAX_FILE_MB', Math.round(DEFAULT_MAX_LOG_FILE_BYTES / 1024 / 1024)) *
    1024 *
    1024;
  const keepLogFileBytes =
    envInt('AGLIT_DEV_LOG_KEEP_FILE_MB', Math.round(DEFAULT_KEEP_LOG_FILE_BYTES / 1024 / 1024)) *
    1024 *
    1024;
  const maxLogsTotalBytes =
    envInt('AGLIT_DEV_LOG_MAX_TOTAL_MB', Math.round(DEFAULT_MAX_LOGS_TOTAL_BYTES / 1024 / 1024)) *
    1024 *
    1024;
  const maxVoiceDebugTotalBytes =
    envInt(
      'AGLIT_DEV_LOG_MAX_VOICE_DEBUG_MB',
      Math.round(DEFAULT_MAX_VOICE_DEBUG_TOTAL_BYTES / 1024 / 1024)
    ) *
    1024 *
    1024;
  const keepChromeNativeHostBackups = envInt(
    'AGLIT_DEV_LOG_KEEP_CHROME_NATIVE_HOST_BACKUPS',
    DEFAULT_KEEP_CHROME_NATIVE_HOST_BACKUPS
  );

  return {
    logsDir,
    maxLogFileBytes,
    keepLogFileBytes: Math.min(keepLogFileBytes, maxLogFileBytes),
    maxLogsTotalBytes,
    maxVoiceDebugTotalBytes,
    keepChromeNativeHostBackups,
  };
}

async function statSafe(filePath: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.stat(filePath);
  } catch {
    return null;
  }
}

async function truncateFileToTail(filePath: string, keepBytes: number): Promise<boolean> {
  // In-place truncation: works even when another process keeps the FD open (common for log writers).
  const stat = await statSafe(filePath);
  if (!stat || !stat.isFile()) return false;
  if (stat.size <= keepBytes) return false;

  const fd = await fs.promises.open(filePath, 'r+');
  try {
    const end = stat.size;
    const start = Math.max(0, end - keepBytes);
    const readLen = end - start;
    const buf = Buffer.allocUnsafe(readLen);
    await fd.read(buf, 0, readLen, start);
    await fd.truncate(0);
    await fd.write(buf, 0, buf.length, 0);
    return true;
  } finally {
    await fd.close();
  }
}

type FileEntry = { path: string; size: number; mtimeMs: number };

async function listFilesRecursive(
  dir: string,
  maxDepth = 3,
  options?: { ignoreDirNames?: string[] }
): Promise<FileEntry[]> {
  const out: FileEntry[] = [];
  const ignoreDirNames = new Set(options?.ignoreDirNames ?? []);

  async function walk(current: string, depth: number) {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }

    // Important: do not use Promise.all here. Some directories (voice-debug) can have
    // tens of thousands of files; Promise.all would create massive parallelism and
    // can OOM the node process.
    for (const entry of entries) {
      const p = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (ignoreDirNames.has(entry.name)) {
          continue;
        }
        // eslint-disable-next-line no-await-in-loop
        await walk(p, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      // eslint-disable-next-line no-await-in-loop
      const st = await statSafe(p);
      if (!st || !st.isFile()) continue;
      out.push({ path: p, size: st.size, mtimeMs: st.mtimeMs });
    }
  }

  await walk(dir, 0);
  return out;
}

async function deleteFileSafe(filePath: string): Promise<boolean> {
  try {
    await fs.promises.rm(filePath, { force: true });
    return true;
  } catch {
    return false;
  }
}

function isLogLike(filePath: string): boolean {
  const base = path.basename(filePath);
  return (
    base.endsWith('.log') ||
    base.includes('.log.') ||
    base.endsWith('.txt') ||
    base.endsWith('.ansi') ||
    base.endsWith('.json')
  );
}

function isChromeNativeHostBackup(filePath: string): boolean {
  return path.basename(filePath).startsWith('chrome-native-host.log.backup.');
}

async function pruneVoiceDebugDir(
  voiceDebugDir: string,
  maxBytes: number
): Promise<{ deleted: number; freedBytes: number }> {
  const st = await statSafe(voiceDebugDir);
  if (!st || !st.isDirectory()) return { deleted: 0, freedBytes: 0 };

  const files = await listFilesRecursive(voiceDebugDir, 1);
  let total = files.reduce((acc, f) => acc + f.size, 0);
  if (total <= maxBytes) return { deleted: 0, freedBytes: 0 };

  files.sort((a, b) => a.mtimeMs - b.mtimeMs); // oldest first
  let deleted = 0;
  let freed = 0;

  for (const f of files) {
    if (total <= maxBytes) break;
    const ok = await deleteFileSafe(f.path);
    if (!ok) continue;
    deleted += 1;
    freed += f.size;
    total -= f.size;
  }

  return { deleted, freedBytes: freed };
}

async function pruneChromeNativeHostBackups(
  logsDir: string,
  keepCount: number
): Promise<{ deleted: number; freedBytes: number }> {
  const files = await listFilesRecursive(logsDir, 1, { ignoreDirNames: ['voice-debug'] });
  const backups = files.filter(f => isChromeNativeHostBackup(f.path));
  if (backups.length <= keepCount) return { deleted: 0, freedBytes: 0 };

  backups.sort((a, b) => b.mtimeMs - a.mtimeMs); // newest first
  const toDelete = backups.slice(keepCount);

  let deleted = 0;
  let freed = 0;
  for (const f of toDelete) {
    const ok = await deleteFileSafe(f.path);
    if (!ok) continue;
    deleted += 1;
    freed += f.size;
  }
  return { deleted, freedBytes: freed };
}

async function enforcePerFileCaps(
  logsDir: string,
  maxBytes: number,
  keepBytes: number
): Promise<{ truncated: number }> {
  const files = await listFilesRecursive(logsDir, 2, { ignoreDirNames: ['voice-debug'] });
  let truncated = 0;

  // Prefer truncation (works for active logs) over rename-based rotation.
  for (const f of files) {
    if (!isLogLike(f.path)) continue;
    if (f.size <= maxBytes) continue;
    const ok = await truncateFileToTail(f.path, keepBytes);
    if (ok) truncated += 1;
  }

  return { truncated };
}

async function enforceTotalCap(
  logsDir: string,
  maxTotalBytes: number
): Promise<{ deleted: number; freedBytes: number }> {
  const files = await listFilesRecursive(logsDir, 3, { ignoreDirNames: ['voice-debug'] });
  let total = files.reduce((acc, f) => acc + f.size, 0);
  if (total <= maxTotalBytes) return { deleted: 0, freedBytes: 0 };

  // Delete order: known backups first, then oldest other files.
  const deletable = [...files].sort((a, b) => {
    const aIsBackup = isChromeNativeHostBackup(a.path) ? 1 : 0;
    const bIsBackup = isChromeNativeHostBackup(b.path) ? 1 : 0;
    if (aIsBackup !== bIsBackup) return bIsBackup - aIsBackup; // backups first
    return a.mtimeMs - b.mtimeMs; // oldest first
  });

  let deleted = 0;
  let freed = 0;
  for (const f of deletable) {
    if (total <= maxTotalBytes) break;
    // Avoid deleting current active logs if possible; truncation should have handled them.
    if (path.basename(f.path) === 'chrome-native-host.port') continue;
    const ok = await deleteFileSafe(f.path);
    if (!ok) continue;
    deleted += 1;
    freed += f.size;
    total -= f.size;
  }

  return { deleted, freedBytes: freed };
}

export async function runDevLogJanitorOnce(): Promise<void> {
  // The owner-wide macOS diagnostic budget applies to production and development.
  if (process.platform === 'darwin') await enforceAglitLogBudget();
  if (process.env.AGLIT_DISABLE_DEV_LOG_JANITOR === '1') return;
  // CLI diagnostics also accumulate when production task agents run development tools.
  // Keep this separate from the dev-only helper-log policy below.
  for (const home of [os.homedir(), path.join(PathManager.getUserDataPath(), 'codex-proxy-home')]) {
    for (const relative of ['.config/.wrangler/logs', 'Library/Preferences/.wrangler/logs']) {
      await pruneWranglerLogs(path.join(home, relative));
    }
  }
  if (!PathManager.isDevMode()) return;

  const cfg = buildConfig();
  try {
    await fs.promises.mkdir(cfg.logsDir, { recursive: true });
  } catch {
    return;
  }

  const voiceDebugDir = path.join(cfg.logsDir, 'voice-debug');

  const [caps, voice, backups, total] = await Promise.all([
    enforcePerFileCaps(cfg.logsDir, cfg.maxLogFileBytes, cfg.keepLogFileBytes),
    pruneVoiceDebugDir(voiceDebugDir, cfg.maxVoiceDebugTotalBytes),
    pruneChromeNativeHostBackups(cfg.logsDir, cfg.keepChromeNativeHostBackups),
    enforceTotalCap(cfg.logsDir, cfg.maxLogsTotalBytes),
  ]);

  const didAnything =
    caps.truncated > 0 || voice.deleted > 0 || backups.deleted > 0 || total.deleted > 0;

  if (didAnything && process.env.AGLIT_SUPPRESS_STDIO_LOGS !== '1') {
    console.log(
      `🧹 [DevLogJanitor] logsDir=${cfg.logsDir} truncated=${caps.truncated} ` +
        `voiceDebugDeleted=${voice.deleted} backupsDeleted=${backups.deleted} ` +
        `totalDeleted=${total.deleted}`
    );
  }
}

let janitorStarted = false;

export function startDevLogJanitor(): void {
  if (process.platform === 'darwin') startAglitLogBudget();
  if (janitorStarted) return;
  if (process.env.AGLIT_DISABLE_DEV_LOG_JANITOR === '1') return;

  janitorStarted = true;

  // Run shortly after startup so any early noisy logs get capped quickly.
  setTimeout(() => {
    runDevLogJanitorOnce().catch(() => {});
  }, 3_000);

  const intervalMs = Math.max(60_000, envInt('AGLIT_DEV_LOG_JANITOR_INTERVAL_MS', 10 * 60_000));
  setInterval(() => {
    runDevLogJanitorOnce().catch(() => {});
  }, intervalMs).unref?.();
}
