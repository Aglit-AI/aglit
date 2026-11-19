import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NativeHistoryProfileRoot } from '@aglit-ai/runtime-api/node/conversations/native-session-history';

/** Fixed installed profiles of the already admitted OS user. No request selects a root. */
export async function nativeCodexProfileRoots(): Promise<NativeHistoryProfileRoot[]> {
  if (process.platform !== 'darwin' || !process.getuid) return [];
  const home = os.homedir(), uid = process.getuid();
  const owned = (target: string, file = false) => {
    if (!target.startsWith(home + path.sep) || fs.realpathSync(home) !== home) throw Error('Original OS history owner required');
    let current = home;
    for (const part of path.relative(home, target).split(path.sep)) {
      current = path.join(current, part);
      const stat = fs.lstatSync(current);
      if (stat.uid !== uid || stat.isSymbolicLink() || (current === target && file
        ? !stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024 : !stat.isDirectory()))
        throw Error('Canonical owned native history profile required');
    }
    if (fs.realpathSync(target) !== target) throw Error('Canonical native history profile required');
  };
  const profiles: NativeHistoryProfileRoot[] = [];
  for (const [name, environment, profileName] of [
    ['Aglit Computer Use', 'production', 'Aglit AI'],
    ['Aglit Computer Use (Staging)', 'staging', 'Aglit AI (Staging)'],
  ]) {
    const root = path.join(home, 'Library', 'Application Support', name);
    const profileRoot = path.join(root, profileName), receipt = path.join(root, 'installation.json');
    const assertCurrent = async () => {
      owned(profileRoot); owned(receipt, true);
      const value = JSON.parse(fs.readFileSync(receipt, 'utf8'));
      if (value.kind !== 'aglit-computer-use-installation-v1' || value.root !== root ||
          value.profile !== profileRoot || value.environment !== environment)
        throw Error('Original native history installation changed');
    };
    try { await assertCurrent(); profiles.push({ profileRoot, environment, assertCurrent }); }
    catch { /* Missing or unqualified profiles confer no history authority. */ }
  }
  return profiles;
}
