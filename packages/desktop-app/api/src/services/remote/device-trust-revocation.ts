import { createHash, createPublicKey } from 'node:crypto';
import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import { teamPeerOrigins } from './team-peer-transport';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { RemoteSessionService } from './remote-session-service';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { currentEnrollmentTeam } from './team-enrollment-trust';
import { approvedEnrollmentTeam } from './team-enrollment-state';
import { teamEnrollmentBroadcastPath } from './team-enrollment-route';

export type ClientKeyRevocation = {
  type: 'client_revocation'; account: string; signingPublicKey: string; revokedAt: number;
};
const namespace = 'security/client-revocation-outbox';
type PendingItem = { revocation: ClientKeyRevocation; teamId: string | null;
  peers: Array<{ deviceId: string; publicKey: string }>; acknowledged: string[]; scopeCaptured?: boolean };
type Pending = Record<string, PendingItem>;
const running = new WeakMap<FileStorageManager, Promise<unknown>>();
function serialize<T>(storage: FileStorageManager, work: () => Promise<T>): Promise<T> {
  const next = (running.get(storage) ?? Promise.resolve()).catch(() => undefined).then(work);
  running.set(storage, next);
  return next;
}
export function parseClientKeyRevocation(value: unknown): ClientKeyRevocation {
  const v = value as ClientKeyRevocation;
  if (!v || Object.keys(v).sort().join(',') !== 'account,revokedAt,signingPublicKey,type' ||
      v.type !== 'client_revocation' || typeof v.account !== 'string' || !v.account ||
      v.account !== v.account.trim().toLowerCase() || v.account.length > 320 ||
      typeof v.signingPublicKey !== 'string' || v.signingPublicKey.length > 4096 ||
      !Number.isSafeInteger(v.revokedAt) || v.revokedAt <= 0 || v.revokedAt > Date.now() + 30000)
    throw Error('Invalid device revocation');
  const key = createPublicKey({ key: Buffer.from(v.signingPublicKey, 'base64'), type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== 'ed25519' && (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048))
    throw Error('Invalid revoked signing key');
  if (key.export({ type: 'spki', format: 'der' }).toString('base64') !== v.signingPublicKey)
    throw Error('Canonical revoked key required');
  return v;
}
/** Called only after sealed peer authentication, current team and nonce admission.
 * A revocation can only deny, so a current team peer may revoke any account's key here:
 * team members' sessions carry their own email, not this computer's owner. */
export async function receiveClientKeyRevocation(storage: FileStorageManager, sessions: RemoteSessionService,
  value: unknown, sourceDeviceId?: string) {
  const revocation = parseClientKeyRevocation(value);
  await sessions.revokeClientKey(revocation.account, revocation.signingPublicKey, revocation.revokedAt,
    sourceDeviceId ? `peer:${sourceDeviceId}` : 'peer');
}
async function deliver(storage: FileStorageManager, deviceId: string, pending: Pending,
  sessions: RemoteSessionService): Promise<number> {
  const entry = Object.entries(pending)[0];
  if (!entry) return 0;
  const [id, item] = entry;
  await sessions.revokeClientKey(item.revocation.account, item.revocation.signingPublicKey, item.revocation.revokedAt);
  const team = await currentEnrollmentTeam(storage, deviceId, true);
  if (item.scopeCaptured === false) {
    item.teamId = team?.teamId ?? null;
    item.peers = team?.computers.filter(peer => peer.deviceId !== deviceId) ?? [];
    item.scopeCaptured = true;
    await storage.put(namespace, 'pending', pending);
  }
  if (item.teamId !== (team?.teamId ?? null)) throw Error('Revocation is pending for the previously trusted team');
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const own = team?.computers.find(peer => peer.deviceId === deviceId);
  if (team && (!own || createPublicKey(own.publicKey).export({ type: 'spki', format: 'der' }).toString('base64') !== identity.publicKey))
    throw Error('Revocation source identity changed');
  const remaining = item.peers.filter(peer => !item.acknowledged.includes(peer.deviceId));
  const attempted = remaining.slice(0, 4);
  const originForPeer = team && attempted.length ? await teamPeerOrigins(storage, team.teamId) : undefined;
  await Promise.all(attempted.map(async peer => {
    if (!originForPeer || !team?.computers.some(current => current.deviceId === peer.deviceId && current.publicKey === peer.publicKey)) return;
    try {
      const reply = await signedManagedDeviceRequest({ baseUrl: originForPeer(peer),
        path: teamEnrollmentBroadcastPath(team.teamId), method: 'POST',
        deviceId, privateKey: identity.key.export({ type: 'pkcs8', format: 'pem' }).toString(),
        targetDeviceId: peer.deviceId, targetPublicKey: peer.publicKey,
        body: item.revocation, timeoutMs: 1500 });
      if (reply.accepted === true) item.acknowledged.push(peer.deviceId);
    } catch { /* Keep the exact peer and revocation queued until it acknowledges. */ }
  }));
  delete pending[id];
  if (item.peers.some(peer => !item.acknowledged.includes(peer.deviceId))) {
    // Rotate failed peers and jobs so an offline peer cannot starve reachable peers.
    const tried = new Set(attempted.map(peer => peer.deviceId));
    item.peers = [...item.peers.filter(peer => !tried.has(peer.deviceId)), ...attempted];
    pending[id] = item;
  }
  await storage.put(namespace, 'pending', pending);
  return Object.keys(pending).length;
}
/** Write the exact peer scope before revoking locally. Retries never expand a
 * revocation into a newly joined team and never use cloud persistence. */
export function broadcastClientKeyRevocation(storage: FileStorageManager, deviceId: string,
  value: ClientKeyRevocation, sessions: RemoteSessionService) {
  return serialize(storage, async () => {
    const parsed = parseClientKeyRevocation(value);
    const revocation = parseClientKeyRevocation({ ...parsed,
      revokedAt: await sessions.nextRevocationTimestamp(parsed.account, parsed.signingPublicKey) });
    const pending = await storage.get<Pending>(namespace, 'pending') ?? {};
    const id = createHash('sha256').update(JSON.stringify([revocation.account, revocation.signingPublicKey, revocation.revokedAt])).digest('hex');
    const approved = await approvedEnrollmentTeam(storage);
    pending[id] = { revocation, teamId: approved?.teamId ?? null,
      peers: approved?.computers.filter(peer => peer.deviceId !== deviceId).map(peer => ({
        deviceId: peer.deviceId,
        publicKey: createPublicKey({ key: Buffer.from(peer.publicKey, 'base64'), type: 'spki', format: 'der' })
          .export({ type: 'spki', format: 'pem' }).toString(),
      })) ?? [], acknowledged: [], scopeCaptured: !!approved };
    await storage.put(namespace, 'pending', pending);
    // Local denial never waits for a reachable peer, fresh membership or an older job.
    await sessions.revokeClientKey(revocation.account, revocation.signingPublicKey, revocation.revokedAt);
    try { return await deliver(storage, deviceId, pending, sessions); }
    catch {
      const first = Object.keys(pending)[0];
      if (first) { const item = pending[first]; delete pending[first]; pending[first] = item; await storage.put(namespace, 'pending', pending); }
      return Object.keys(pending).length;
    }

  });
}
export function retryClientKeyRevocations(storage: FileStorageManager, deviceId: () => Promise<string>,
  sessions: RemoteSessionService) {
  return serialize(storage, async () => {
    const pending = await storage.get<Pending>(namespace, 'pending') ?? {};
    if (!Object.keys(pending).length) return 0;
    try { return await deliver(storage, await deviceId(), pending, sessions); }
    catch {
      const first = Object.keys(pending)[0];
      if (first) { const item = pending[first]; delete pending[first]; pending[first] = item; await storage.put(namespace, 'pending', pending); }
      return Object.keys(pending).length;
    }
  });
}

export async function pendingClientKeyRevocations(storage: FileStorageManager): Promise<number> {
  return Object.keys(await storage.get<Pending>(namespace, 'pending') ?? {}).length;
}

/** Runtime-owned retry lifecycle; independent of settings visibility. */
export function startClientKeyRevocationRetries(storage: FileStorageManager,
  deviceId: () => Promise<string>, sessions: RemoteSessionService) {
  let stopped = false;
  let work: Promise<unknown> | null = null;
  const run = () => {
    if (stopped || work) return;
    work = Promise.allSettled([
      retryClientKeyRevocations(storage, deviceId, sessions),
      import('./team-member-removal').then(module => module.reconcileRemovedTeamMembersWhenDue(storage, deviceId, sessions)),
    ])
      .then(async () => { const { retryTeamSecurity } = await import('./team-security'); await retryTeamSecurity(storage, await deviceId()); })
      .catch(() => { console.warn('[DeviceTrust] Pending revocation retry unavailable'); })
      .finally(() => { work = null; });
  };
  const timer = setInterval(run, 5000);
  timer.unref();
  run();
  return { async stop() { stopped = true; clearInterval(timer); await work; } };
}
