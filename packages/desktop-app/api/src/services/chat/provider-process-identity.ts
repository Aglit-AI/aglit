import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function isReusedProviderPid(pid: number, observedAt: number): Promise<boolean> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isFinite(observedAt) || observedAt <= 0) {
    return false;
  }

  const windows = process.platform === 'win32';
  try {
    const { stdout } = await execFileAsync(
      windows ? 'powershell.exe' : '/bin/ps',
      windows
        ? ['-NoProfile', '-NonInteractive', '-Command',
            `([DateTimeOffset](Get-Process -Id ${pid} -ErrorAction Stop).StartTime).ToUnixTimeMilliseconds()`]
        : ['-p', String(pid), '-o', 'lstart='],
      {
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' },
        timeout: 2000,
        maxBuffer: 8192,
        windowsHide: true,
      }
    );
    const startedAt = windows ? Number(stdout.trim()) : Date.parse(`${stdout.trim()} UTC`);
    return Number.isFinite(startedAt) && startedAt > observedAt;
  } catch {
    return false;
  }
}
