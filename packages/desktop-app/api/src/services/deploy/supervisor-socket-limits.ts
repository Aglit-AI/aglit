import { execFileSync } from 'child_process';

/** Fallback when sysctl is unavailable. Matches the persisted guest somaxconn. */
export const DEFAULT_SUPERVISOR_MAX_CONNECTIONS = 1024;
export const GENERATION_PROXY_MAX_SOCKETS = 512;

export const readSupervisorMaxConnections = (): number => {
  if (process.platform === 'darwin') {
    try {
      const raw = execFileSync('/usr/sbin/sysctl', ['-n', 'kern.ipc.somaxconn'], {
        encoding: 'utf8',
        timeout: 500,
      }).trim();
      const value = Number.parseInt(raw, 10);
      if (Number.isFinite(value) && value >= 128) {
        return value;
      }
    } catch {
      // Fall through to the persisted guest default.
    }
  }
  return DEFAULT_SUPERVISOR_MAX_CONNECTIONS;
};
