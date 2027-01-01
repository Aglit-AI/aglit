import { teamsForDevice, teamsForEnrolledDevice, transferredEnrollment, transferredEnrollments } from './team-access-catalog';
import { MAX_ENROLLMENT_CHECK_BATCH } from './team-access-catalog-shared';
import type { TeamAccessEnv } from './team-access-state';
import type { KVNamespace } from '@cloudflare/workers-types';
import { createHash, createPublicKey } from 'node:crypto';

export type ComputerIdentityEnv = TeamAccessEnv & { SCOPED_REMOTE_DEVICES?: KVNamespace };
export type ComputerIdentity = {
  deviceId: string; publicKey: string; publicKeyFingerprint: string;
  ownerUserId: string; ownerEmail?: string;
};
// Native phone project credentials do not identify remotely hosted computers.
export const isProjectPhoneDeviceId = (deviceId: string) => /^mobile-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(deviceId);
// Whether a public key text is a >=2048-bit RSA key with this SPKI fingerprint depends only
// on those two strings, so the parse is computed once per distinct pair.
const keyChecks = new Map<string, boolean>();
const KEY_CHECK_LIMIT = 1024;
function rsaKeyMatchesFingerprint(publicKey: string, fingerprint: string): boolean {
  const cacheKey = fingerprint + '\n' + publicKey;
  const known = keyChecks.get(cacheKey);
  if (known !== undefined) return known;
  let matches = false;
  try {
    const key = createPublicKey(publicKey);
    matches = key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 &&
      createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex') === fingerprint;
  } catch { matches = false; }
  if (keyChecks.size >= KEY_CHECK_LIMIT) keyChecks.clear();
  keyChecks.set(cacheKey, matches);
  return matches;
}

// Legacy tunnel records fingerprinted the PEM text. Require that exact digest
// AND the full SPKI fingerprint of the stored RSA key before accepting the same key.
export function matchesComputerPin(
  pin: { publicKey?: string; publicKeyFingerprint?: string },
  fingerprint: string
): boolean {
  const stored = pin.publicKeyFingerprint;
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) return false;
  if (stored === fingerprint) return true;
  const pem = pin.publicKey;
  return typeof stored === 'string' && /^[a-f0-9]{32}$/.test(stored) &&
    typeof pem === 'string' && pem.length <= 8192 &&
    createHash('sha256').update(pem).digest('hex').slice(0, 32) === stored &&
    rsaKeyMatchesFingerprint(pem, fingerprint);
}

const computerKey = (deviceId: string) => `workspace-device:global:device:${encodeURIComponent(deviceId)}`;
export async function hasPublishedComputer(env: ComputerIdentityEnv, deviceId: string) {
  return (await env.SCOPED_REMOTE_DEVICES?.get(computerKey(deviceId), { type: 'text', cacheTtlBypass: true } as any)) != null;
}

type IdentityOptions = { requireEnabled?: boolean };

async function readComputerIdentity(env: ComputerIdentityEnv, deviceId: string, options: IdentityOptions): Promise<ComputerIdentity | undefined> {
  if (isProjectPhoneDeviceId(deviceId)) return;
  const row = await env.SCOPED_REMOTE_DEVICES?.get<ComputerIdentity & { enabled?: boolean }>(
    computerKey(deviceId), { type: 'json', cacheTtlBypass: true } as any);
  if (!row || row.deviceId !== deviceId || row.enabled === false || !row.ownerUserId ||
      typeof row.publicKey !== 'string' || !row.publicKey.trim() ||
      typeof row.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(row.publicKeyFingerprint)) return;
  if (options.requireEnabled && (row.enabled !== true || row.publicKey.trim().length < 256 || row.publicKey.length > 16384 ||
      !/^-----BEGIN PUBLIC KEY-----[\r\nA-Za-z0-9+/=]+-----END PUBLIC KEY-----$/.test(row.publicKey.trim()))) return;
  if (options.requireEnabled && !rsaKeyMatchesFingerprint(row.publicKey, row.publicKeyFingerprint)) return;
  return { deviceId, publicKey: options.requireEnabled ? row.publicKey.trim() : row.publicKey, publicKeyFingerprint: row.publicKeyFingerprint,
    ownerUserId: row.ownerUserId, ownerEmail: row.ownerEmail };
}

/** Public keys are enrolled by the authenticated owner, never by a signed request itself. */
export async function enrolledComputerIdentity(env: ComputerIdentityEnv, deviceId: string, options: IdentityOptions = {}) {
  const identity = await readComputerIdentity(env, deviceId, options);
  if (identity && env.TEAM_ACCESS_STATE &&
      await transferredEnrollment(env, identity.ownerUserId, deviceId, identity.publicKeyFingerprint)) return;
  return identity;
}

/** The same identity check as `enrolledComputerIdentity`, with the computer's teams from the same directory call. */
export async function enrolledComputerIdentityAndTeams(env: ComputerIdentityEnv, deviceId: string, options: IdentityOptions = {}) {
  const identity = await readComputerIdentity(env, deviceId, options);
  if (!identity || !env.TEAM_ACCESS_STATE) return { identity, teams: await teamsForDevice(env, deviceId) };
  const { teams, blocked } = await teamsForEnrolledDevice(env, identity);
  return { identity: blocked ? undefined : identity, teams };
}

/** Keep the original order and check every present identity in a fresh, bounded batch. */
export async function enrolledComputerIdentities(env: ComputerIdentityEnv, deviceIds: readonly string[], options: IdentityOptions = {}) {
  const result: (ComputerIdentity | undefined)[] = [];
  for (let offset = 0; offset < deviceIds.length; offset += MAX_ENROLLMENT_CHECK_BATCH) {
    const ids = deviceIds.slice(offset, offset + MAX_ENROLLMENT_CHECK_BATCH);
    const rows = await Promise.all(ids.map(id => readComputerIdentity(env, id, options)));
    if (!env.TEAM_ACCESS_STATE) {
      result.push(...rows);
      continue;
    }
    const present = rows.filter((row): row is ComputerIdentity => row !== undefined);
    const blocked = await transferredEnrollments(env, present);
    let index = 0;
    for (const row of rows) {
      result.push(row && blocked[index++] === null ? row : undefined);
    }
  }
  return result;
}
