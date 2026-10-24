import fs from 'node:fs';
import path from 'node:path';

export type PublicDesktopTransferProgress = {
  transferred: number; total: number; percent: number; bytesPerSecond: number;
};

/** Diagnostic only. Payload counts exclude blockmaps, headers and transport overhead. */
export function publicDesktopTransfer(profile: string, version: string, fullZipBytes: number,
  notify: (progress: PublicDesktopTransferProgress) => void) {
  let deltaPayloadBytes = 0, fullPayloadBytes = 0, deltaStarted = false, lastNotification = -Infinity, lastCompletedTotal: number | undefined;
  const progress = (value: PublicDesktopTransferProgress) => {
    if (![value.transferred, value.total, value.percent, value.bytesPerSecond].every(Number.isFinite) ||
        value.transferred < 0 || value.total < 0 || value.transferred > value.total) return;
    const now = Date.now();
    if (now - lastNotification < 250 && (value.percent < 100 || lastCompletedTotal === value.total)) return;
    if (value.percent >= 100) lastCompletedTotal = value.total;
    lastNotification = now;
    notify({ transferred: value.transferred, total: value.total,
      percent: Math.max(0, Math.min(100, value.percent)), bytesPerSecond: Math.max(0, value.bytesPerSecond) });
  };
  return {
    deltaAttemptStarted() { deltaStarted = true; },
    deltaPayload(count: number) {
      if (Number.isSafeInteger(count) && count > 0) { deltaStarted = true; deltaPayloadBytes += count; }
    },
    deltaProgress(value: PublicDesktopTransferProgress) {
      deltaStarted = true;

      // Copy-only differential plans can report a non-finite zero-duration rate.
      progress({ ...value, bytesPerSecond: Number.isFinite(value.bytesPerSecond) ? value.bytesPerSecond : 0 });
    },
    fullPayload(count: number) {
      if (Number.isSafeInteger(count) && count > 0) fullPayloadBytes += count;
    },
    fullProgress(value: PublicDesktopTransferProgress) {
      progress(value);
    },
    finish(method: 'reuse' | 'delta' | 'full', verified: boolean) {
      // One bounded, private durable record per attempt. No URL, paths, headers or errors.
      try {
        if (version.length > 64 || !/^\d+\.\d+\.\d+$/.test(version) || !Number.isSafeInteger(fullZipBytes) || fullZipBytes < 1 ||
            path.resolve(profile) !== fs.realpathSync(profile)) return;
        const directory = fs.lstatSync(profile);
        if (!directory.isDirectory() || directory.isSymbolicLink()) return;
        const file = path.join(profile, 'public-desktop-transfer.jsonl');
        const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0), 0o600);
        try {
          const held = fs.fstatSync(fd), named = fs.lstatSync(file);
          if (!held.isFile() || named.isSymbolicLink() || held.nlink !== 1 || held.dev !== named.dev || held.ino !== named.ino ||
              process.platform !== 'win32' && (held.uid !== process.getuid?.() || (held.mode & 0o077) !== 0)) return;
          const line = JSON.stringify({ schemaVersion: 1, scope: 'public-desktop-zip-payload', completedAt: Date.now(),
            version, method: method === 'full' && deltaStarted ? 'full-fallback' : method, verified,
            deltaPayloadBytes, fullPayloadBytes, fullZipBytes }) + '\n';
          if (held.size + Buffer.byteLength(line) > 64 * 1024) fs.ftruncateSync(fd, 0);
          fs.writeFileSync(fd, line); fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
      } catch { /* Evidence cannot grant admission or prevent an update. */ }
    },
  };
}
