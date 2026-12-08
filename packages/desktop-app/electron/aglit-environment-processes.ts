import { execFileSync } from 'node:child_process';

// Production, Staging and Dev can run side by side on one computer (Eglit runs
// Staging and Production; demo VMs hang off a host's Desktop). Process cleanup
// in one environment must never stop another environment's app, tunnel or
// helpers. Every installed generation keeps its root or app bundle in its own
// executable path, profile path or both, so these path segments identify it.
const ENVIRONMENT_MARKERS = [
  '/aglit computer use runtime/', // Windows Production root
  '/aglit computer use/', // Production root (macOS; legacy Windows)
  '/aglit computer use (staging)/',
  '/aglit computer use (dev)/',
  '/aglit ai (staging)/',
  '/aglit ai (dev)/',
  '/aglit ai.app/',
  '/aglit ai (dev).app/',
  '/aglit ai (staging).app/',
  '/aglit computer use (staging).app/',
  '/aglit computer use (dev).app/',
] as const;

const normalize = (value: string): string => value.toLowerCase().replace(/\\/g, '/');

let foreignMarkers: readonly string[] | undefined;
function otherEnvironmentMarkers(): readonly string[] {
  if (foreignMarkers) return foreignMarkers;
  let userData = process.env.AGLIT_ELECTRON_USER_DATA_PATH || process.env.AGLIT_USER_DATA_PATH || '';
  if (!userData) {
    try { userData = (require('electron') as typeof import('electron')).app.getPath('userData'); } catch { /* Not in Electron. */ }
  }
  const own = normalize([process.execPath, userData].join('\n') + '/');
  foreignMarkers = ENVIRONMENT_MARKERS.filter(marker => !own.includes(marker));
  return foreignMarkers;
}

/** True when a process command line names another Aglit environment's install. */
export function belongsToOtherAglitEnvironment(command: string): boolean {
  if (!command) return false;
  const normalized = normalize(command);
  return otherEnvironmentMarkers().some(marker => normalized.includes(marker));
}

/** True when the command names this environment's own install root, bundle or profile. */
export function belongsToThisAglitEnvironment(command: string): boolean {
  if (!command || belongsToOtherAglitEnvironment(command)) return false;
  const normalized = normalize(command);
  return ENVIRONMENT_MARKERS.some(marker => !otherEnvironmentMarkers().includes(marker) && normalized.includes(marker));
}

/**
 * Stops cloudflared tunnels that belong to this Desktop only: its children,
 * or commands that name this environment's install or its local ports.
 * Never matches by image name alone, which would also stop another
 * environment's tunnel on the same computer.
 */
export function killOwnCloudflaredProcesses(isOwnTunnelCommand: (command: string) => boolean): boolean {
  const owned = (pid: number, ppid: number, command: string) =>
    Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && /cloudflared/i.test(command) &&
    !belongsToOtherAglitEnvironment(command) &&
    (ppid === process.pid || belongsToThisAglitEnvironment(command) || isOwnTunnelCommand(command));
  try {
    const targets: number[] = [];
    if (process.platform === 'win32') {
      const raw = execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        "@(Get-CimInstance Win32_Process -Filter \"Name='cloudflared.exe'\" | Select-Object ProcessId,ParentProcessId,CommandLine) | ConvertTo-Json -Compress"],
      { encoding: 'utf8', windowsHide: true, timeout: 10_000 }).trim();
      const parsed = raw ? JSON.parse(raw) : [];
      for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
        const pid = Number(entry?.ProcessId), ppid = Number(entry?.ParentProcessId);
        if (owned(pid, ppid, String(entry?.CommandLine ?? ''))) targets.push(pid);
      }
      for (const pid of targets) {
        try { execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10_000 }); } catch { /* Already gone. */ }
      }
    } else {
      const raw = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 10_000 });
      for (const line of raw.split('\n')) {
        const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
        if (match && owned(Number(match[1]), Number(match[2]), match[3])) targets.push(Number(match[1]));
      }
      for (const pid of targets) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* Already gone. */ }
      }
    }
    return true;
  } catch {
    return false;
  }
}
