import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NativeHistoryProfileRoot } from '@aglit-ai/runtime-api/node/conversations/native-session-history';

const PROFILE_PROOF_REUSE_MS = 1000;
const provenProfiles = new Map<'production' | 'staging', { at: number; receipt: string; revision: string }>();
const verifiedReceipts = new Map<'production' | 'staging', { path: string; revision: string }>();
const receiptRevision = (stat: fs.BigIntStats) =>
  [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');

/** Fixed installed profiles of the already admitted OS user. No request selects a root. */
export async function nativeCodexProfileRoots(): Promise<NativeHistoryProfileRoot[]> {
  if (process.platform !== 'darwin' || !process.getuid) return [];
  const home = os.homedir(), uid = process.getuid();
  const owned = (target: string) => {
    if (!target.startsWith(home + path.sep) || fs.realpathSync(home) !== home) throw Error('Original OS history owner required');
    let current = home;
    for (const part of path.relative(home, target).split(path.sep)) {
      current = path.join(current, part);
      const stat = fs.lstatSync(current);
      if (stat.uid !== uid || !stat.isDirectory())
        throw Error('Canonical owned native history profile required');
    }
    if (fs.realpathSync(target) !== target) throw Error('Canonical native history profile required');
  };
  const profiles: NativeHistoryProfileRoot[] = [];
  for (const [name, environment, profileName] of [
    ['Aglit Computer Use', 'production', 'Aglit AI'],
    ['Aglit Computer Use (Staging)', 'staging', 'Aglit AI (Staging)'],
  ] as const) {
    const root = path.join(home, 'Library', 'Application Support', name);
    const profileRoot = path.join(root, profileName), receipt = path.join(root, 'installation.json');
    // Chat views call this before and after each history read; the full walk is ~12
    // synchronous filesystem calls. Reuse a success for one second while the receipt
    // revision is unchanged. Failures are never reused.
    const assertCurrent = async () => {
      const quick = receiptRevision(fs.lstatSync(receipt, { bigint: true }));
      const reused = provenProfiles.get(environment);
      if (reused && reused.receipt === receipt && reused.revision === quick && Date.now() - reused.at < PROFILE_PROOF_REUSE_MS) return;
      provenProfiles.delete(environment);
      const prove = () => provenProfiles.set(environment, { at: Date.now(), receipt, revision: quick });
      owned(profileRoot);
      const named = fs.lstatSync(receipt, { bigint: true });
      if (named.uid !== BigInt(uid) || !named.isFile() || named.nlink !== 1n || named.size > 1024n * 1024n ||
          fs.realpathSync(receipt) !== receipt)
        throw Error('Canonical owned native history profile required');
      const revision = receiptRevision(named);
      const fd = fs.openSync(receipt, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        if (receiptRevision(fs.fstatSync(fd, { bigint: true })) !== revision)
          throw Error('Original native history installation changed');
        const cached = verifiedReceipts.get(environment);
        if (cached?.path === receipt && cached.revision === revision) { prove(); return; }
        const value = JSON.parse(fs.readFileSync(fd, 'utf8'));
        if (value.kind !== 'aglit-computer-use-installation-v1' || value.root !== root ||
            value.profile !== profileRoot || value.environment !== environment ||
            receiptRevision(fs.fstatSync(fd, { bigint: true })) !== revision ||
            receiptRevision(fs.lstatSync(receipt, { bigint: true })) !== revision)
          throw Error('Original native history installation changed');
        verifiedReceipts.set(environment, { path: receipt, revision });
        prove();
      } finally { fs.closeSync(fd); }
    };
    try { await assertCurrent(); profiles.push({ profileRoot, environment, assertCurrent }); }
    catch { /* Missing or unqualified profiles confer no history authority. */ }
  }
  return profiles;
}
