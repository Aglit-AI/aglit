import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const CLAIM_TTL_MS = 2 * 60_000;
const CLAIM_ROOT = path.join(
  process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR?.trim() ||
    path.join(os.homedir(), '.aglit-ai', 'runtime', 'active-provider-invocations'),
  'launch-claims'
);

type Claim = { token: symbol; claimedAt: number };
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
    if (now - claimedAt < CLAIM_TTL_MS && isProcessAlive(record.ownerPid)) {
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
    if (now - existing.claimedAt < CLAIM_TTL_MS) return null;
    claims.delete(sessionId);
    try {
      fs.unlinkSync(claimPath);
    } catch {
      // The abandoned in-process claim may already have been cleaned up.
    }
  }
  fs.mkdirSync(CLAIM_ROOT, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(claimPath, JSON.stringify({ ownerPid: process.pid, claimedAt: now }), {
        encoding: 'utf8',
        flag: 'wx',
      });
      const token = Symbol(sessionId);
      claims.set(sessionId, { token, claimedAt: now });
      claimPaths.add(claimPath);
      return token;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (attempt > 0 || !removeStaleClaim(claimPath, now)) return null;
    }
  }
  return null;
};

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
