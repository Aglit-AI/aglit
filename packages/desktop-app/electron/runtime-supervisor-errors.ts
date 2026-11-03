import fs from 'node:fs';
import path from 'node:path';

/** Background supervisors must not enter Electron's synchronous error dialog.
 * Preserve the existing runtime and its leases, as the main process does; the
 * original admission checks still decide whether any operation can proceed. */
export function installRuntimeSupervisorErrorReporting(profile: string): () => void {
  const append = (kind: 'uncaughtException' | 'unhandledRejection', error: unknown): void => {
    try {
      const root = fs.lstatSync(profile);
      if (!root.isDirectory() || root.isSymbolicLink() || fs.realpathSync(profile) !== profile ||
          process.platform !== 'win32' && (root.uid !== process.getuid?.() || root.mode & 0o077)) return;
      const file = path.join(profile, 'runtime-supervisor-errors.jsonl');
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
      try {
        const held = fs.fstatSync(fd);
        if (!held.isFile() || held.nlink !== 1 || held.size >= 65536 ||
            process.platform !== 'win32' && (held.uid !== process.getuid?.() || held.mode & 0o077)) return;
        const details = error instanceof Error ? error.stack || `${error.name}: ${error.message}` : String(error);
        const bytes = Buffer.from(JSON.stringify({ at: new Date().toISOString(), kind, details: details.slice(0, 4096) }) + '\n');
        if (held.size + bytes.length <= 65536) fs.writeSync(fd, bytes);
      } finally { fs.closeSync(fd); }
    } catch { /* Diagnostic failure cannot interrupt the original runtime. */ }
  };
  const uncaught = (error: Error) => append('uncaughtException', error);
  const rejection = (reason: unknown) => append('unhandledRejection', reason);
  process.on('uncaughtException', uncaught);
  process.on('unhandledRejection', rejection);
  return () => {
    process.removeListener('uncaughtException', uncaught);
    process.removeListener('unhandledRejection', rejection);
  };
}
