import fs from 'node:fs';
import path from 'node:path';
import { app, shell } from 'electron';

// Installed Windows Computer Use runs from <root>\runtimes\<version-id>\runtime\<exe>,
// after updating from <root>\runtime. Repair launchers only after acceptance.
// A path alone cannot prove that an older process is idle or safe to stop.

type Generation = { root: string; runtimes: string; runtime: string };
const generationName = /^(\d+)\.(\d+)\.(\d+)-[A-Za-z0-9]{6}$/;
let launcherAppId: string | undefined;
let repaired = false;
export function setWindowsLauncherAppId(appUserModelId: string): void {
  launcherAppId = appUserModelId;
}

const same = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const under = (file: string, directory: string): boolean =>
  path.resolve(file).toLowerCase().startsWith(path.resolve(directory).toLowerCase() + path.sep);

function currentGeneration(): Generation | null {
  if (process.platform !== 'win32' || !app.isPackaged || !process.argv.includes('--computer-use')) return null;
  const runtime = path.dirname(process.execPath);
  const generation = path.dirname(runtime);
  const runtimes = path.dirname(generation);
  if (path.basename(runtime).toLowerCase() !== 'runtime' || !generationName.test(path.basename(generation)) ||
      path.basename(runtimes).toLowerCase() !== 'runtimes') return null;
  const root = path.dirname(runtimes);
  try {
    if (fs.existsSync(path.join(root, 'update-activation.json'))) return null;
    const receipt = JSON.parse(fs.readFileSync(path.join(root, 'installation.json'), 'utf8'));
    if (receipt.kind !== 'aglit-computer-use-installation-v1' || typeof receipt.executable !== 'string' ||
        !same(receipt.executable, process.execPath)) return null;
  } catch {
    return null;
  }
  return { root, runtimes, runtime };
}
function isOlderGeneration(candidate: string, generation: Generation): boolean {
  const version = generationName.exec(candidate);
  const current = generationName.exec(path.basename(path.dirname(generation.runtime)));
  if (!version || !current) return false;
  for (let part = 1; part <= 3; part++) {
    const difference = Number(version[part]) - Number(current[part]);
    if (difference !== 0) return difference < 0;
  }
  return false;
}
function isPreviousDesktop(target: string, generation: Generation): boolean {
  const executable = path.basename(process.execPath);
  if (same(target, path.join(generation.root, 'runtime', executable))) return true;
  if (!under(target, generation.runtimes)) return false;
  const [candidate] = path.relative(generation.runtimes, target).split(path.sep);
  return isOlderGeneration(candidate, generation) &&
    same(target, path.join(generation.runtimes, candidate, 'runtime', executable));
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
    if (!link.target || !isPreviousDesktop(link.target, generation)) continue;
    // The signed exe hands a click to the installation's CLI, which opens the
    // current Desktop window with its own profile.
    const args = '--aglit-cli-open';
    if (!currentGeneration()) break;
    const updated = shell.writeShortcutLink(file, 'update', {
      target: process.execPath, args, cwd: generation.runtime, icon: process.execPath, iconIndex: 0,
      appUserModelId: link.appUserModelId || appUserModelId,
    });
    if (updated) changed.push(path.basename(file));
  }
  return changed;
}

export function repairWindowsLaunchersAfterUpdate(): void {
  if (repaired || !launcherAppId) return;
  const generation = currentGeneration();
  if (!generation) return;
  repaired = true;
  try {
    const changed = retargetShortcuts(generation, launcherAppId);
    if (changed.length) console.log('[WindowsLaunchers] Pointed shortcuts at the current runtime', { changed });
  } catch (error) {
    console.warn('[WindowsLaunchers] Shortcut repair failed', error);
  }
}
