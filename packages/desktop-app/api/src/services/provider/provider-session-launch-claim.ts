import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { PathManager } from '../../utils/path-manager';

const UNOWNED_CLAIM_TTL_MS = 2 * 60_000;
const CLAIM_ROOT = path.join(PathManager.getActiveProviderInvocationsDir(), 'launch-claims');

type Claim = { token: symbol };
const claims = new Map<string, Claim>();
const claimPaths = new Set<string>();

const claimPathForSession = (sessionId: string): string =>
  path.join(CLAIM_ROOT, `${crypto.createHash('sha256').update(sessionId).digest('hex')}.json`);

const isProcessAlive = (pid: unknown): boolean => {
  if (typeof pid !== 'number' || !Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const removeStaleClaim = (claimPath: string, now: number): boolean => {
  try {
    const record = JSON.parse(fs.readFileSync(claimPath, 'utf8')) as {
      ownerPid?: number;
      claimedAt?: number;
    };
    const claimedAt =
      typeof record.claimedAt === 'number' && Number.isFinite(record.claimedAt)
        ? record.claimedAt
        : 0;
    // A launch claim protects the full provider lifetime, not only process startup. Long-running
    // Codex turns routinely exceed two minutes, so elapsed time must never make a live owner's
    // claim stealable. The TTL is only a fallback for legacy/malformed records with no owner pid.
    if (isProcessAlive(record.ownerPid)) {
      return false;
    }
    const hasOwnerPid =
      typeof record.ownerPid === 'number' &&
      Number.isFinite(record.ownerPid) &&
      record.ownerPid > 0;
    if (!hasOwnerPid && now - claimedAt < UNOWNED_CLAIM_TTL_MS) {
      return false;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
  }
  try {
    fs.unlinkSync(claimPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
  }
  return true;
};

export const claimProviderSessionLaunch = (sessionId: string, now = Date.now()): symbol | null => {
  const existing = claims.get(sessionId);
  const claimPath = claimPathForSession(sessionId);
  if (existing) {
    return null;
  }
  fs.mkdirSync(CLAIM_ROOT, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(claimPath, JSON.stringify({ ownerPid: process.pid, claimedAt: now }), {
        encoding: 'utf8',
        flag: 'wx',
      });
      const token = Symbol(sessionId);
      claims.set(sessionId, { token });
      claimPaths.add(claimPath);
      return token;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (attempt > 0 || !removeStaleClaim(claimPath, now)) return null;
    }
  }
  return null;
};

/** True while this runtime is already launching or running the chat's provider. */
export const hasProviderSessionLaunchClaim = (sessionId: string): boolean => claims.has(sessionId);

export const releaseProviderSessionLaunch = (sessionId: string, token: symbol): boolean => {
  const existing = claims.get(sessionId);
  if (!existing || existing.token !== token) return false;
  claims.delete(sessionId);
  const claimPath = claimPathForSession(sessionId);
  claimPaths.delete(claimPath);
  try {
    fs.unlinkSync(claimPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
  }
  return true;
};

export const resetProviderSessionLaunchClaimsForTest = (): void => {
  claims.clear();
  for (const claimPath of claimPaths) {
    try {
      fs.unlinkSync(claimPath);
    } catch {
      // Best-effort test cleanup.
    }
  }
  claimPaths.clear();
};
