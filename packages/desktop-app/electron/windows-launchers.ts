import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { app, shell } from 'electron';

// Installed Windows Computer Use runs from <root>\runtimes\<version-id>\runtime\<exe>,
// a new directory per update. Shortcuts that Windows or a person created keep the
// old path (and the old icon), and processes an older generation left behind keep
// running from it. Once the current generation is serving, point those shortcuts at
// it and end the leftovers.

type Generation = { root: string; runtimes: string; runtime: string };

const same = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const under = (file: string, directory: string): boolean =>
  path.resolve(file).toLowerCase().startsWith(path.resolve(directory).toLowerCase() + path.sep);

function currentGeneration(): Generation | null {
  if (process.platform !== 'win32' || !app.isPackaged || !process.argv.includes('--computer-use')) return null;
  const runtime = path.dirname(process.execPath);
  const generation = path.dirname(runtime);
  const runtimes = path.dirname(generation);
  if (path.basename(runtime).toLowerCase() !== 'runtime' || !/^\d+\.\d+\.\d+-[A-Za-z0-9]{6}$/.test(path.basename(generation)) ||
      path.basename(runtimes).toLowerCase() !== 'runtimes') return null;
  const root = path.dirname(runtimes);
  try {
    const receipt = JSON.parse(fs.readFileSync(path.join(root, 'installation.json'), 'utf8'));
    if (receipt.kind !== 'aglit-computer-use-installation-v1' || typeof receipt.executable !== 'string' ||
        !same(receipt.executable, process.execPath)) return null;
  } catch {
    return null;
  }
  return { root, runtimes, runtime };
}

function shortcuts(directory: string, depth: number): string[] {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) return depth > 0 ? shortcuts(file, depth - 1) : [];
    return entry.isFile() && entry.name.toLowerCase().endsWith('.lnk') ? [file] : [];
  });
}

function retargetShortcuts(generation: Generation, appUserModelId: string): string[] {
  const appData = process.env.APPDATA;
  if (!appData) return [];
  const quickLaunch = path.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch');
  const files = [
    ...shortcuts(path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), 3),
    ...shortcuts(app.getPath('desktop'), 0),
    ...shortcuts(quickLaunch, 0),
    ...shortcuts(path.join(quickLaunch, 'User Pinned', 'TaskBar'), 0),
    ...shortcuts(path.join(quickLaunch, 'User Pinned', 'StartMenu'), 0),
  ];
  const changed: string[] = [];
  for (const file of files) {
    let link: Electron.ShortcutDetails;
    try { link = shell.readShortcutLink(file); } catch { continue; }
    if (!link.target || !under(link.target, generation.runtimes)) continue;
    // The signed exe hands a click to the installation's CLI, which opens the
    // current Desktop window with its own profile.
    const args = '--aglit-cli-open';
    if (same(link.target, process.execPath) && link.args === args && link.icon && same(link.icon, process.execPath)) continue;
    const updated = shell.writeShortcutLink(file, 'update', {
      target: process.execPath, args, cwd: generation.runtime, icon: process.execPath, iconIndex: 0,
      appUserModelId: link.appUserModelId || appUserModelId,
    });
    if (updated) changed.push(path.basename(file));
  }
  return changed;
}

// Ends every process that runs from another generation of this installation,
// except the resident Pipeline controller, which hands itself to the current
// generation when Desktop attaches (pipeline-controller-host.ts).
function retireOlderGenerations(generation: Generation): Promise<string> {
  const script = [
    "$ErrorActionPreference='Stop'",
    '$runtimes=$env:AGLIT_RUNTIMES.TrimEnd([char]92)+[char]92',
    '$current=$env:AGLIT_CURRENT_RUNTIME.TrimEnd([char]92)+[char]92',
    '$stale=@(Get-CimInstance Win32_Process|Where-Object{$_.ExecutablePath -and $_.ExecutablePath.StartsWith($runtimes,[StringComparison]::OrdinalIgnoreCase) -and -not $_.ExecutablePath.StartsWith($current,[StringComparison]::OrdinalIgnoreCase) -and $_.CommandLine -notmatch "pipeline-controller-(host|worker)\\.js"})',
    '$ended=@();foreach($p in $stale){try{Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop;$ended+=($p.Name+":"+$p.ProcessId)}catch{}}',
    '$ended -join ","',
  ].join(';');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
      windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024,
      env: { ...process.env, AGLIT_RUNTIMES: generation.runtimes, AGLIT_CURRENT_RUNTIME: generation.runtime },
    }, (error, stdout) => (error ? reject(error) : resolve(stdout.trim())));
  });
}

export function scheduleWindowsLauncherRepair(appUserModelId: string): void {
  const generation = currentGeneration();
  if (!generation) return;
  void app.whenReady().then(() => {
    // Give the current generation time to start serving before older ones end.
    setTimeout(() => {
      try {
        const changed = retargetShortcuts(generation, appUserModelId);
        if (changed.length) console.log('[WindowsLaunchers] Pointed shortcuts at the current runtime', { changed });
      } catch (error) {
        console.warn('[WindowsLaunchers] Shortcut repair failed', error);
      }
      retireOlderGenerations(generation).then(
        ended => { if (ended) console.log('[WindowsLaunchers] Ended processes from older runtimes', { ended }); },
        error => console.warn('[WindowsLaunchers] Could not end processes from older runtimes', error),
      );
    }, 60_000).unref?.();
  });
}
