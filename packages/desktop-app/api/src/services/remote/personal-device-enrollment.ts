import { createHash, createPublicKey } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { createDesktopPublicApiClient, createBearerAuthHeaders } from '../../utils/public-api-client';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { accountDevicesWatch, followAccountRevisions } from './account-notification-revisions';
import type { EnrollmentTeam } from './remote-client-enrollment';

export type EnrolledAccountDevice = {
  deviceId: string; deviceName?: string; publicKey?: string; publicKeyFingerprint: string;
  enabled?: boolean; localOnly?: boolean;
  /** Enrolled by the signed-in account itself (not another team member's computer). */
  owned?: boolean;
  lastSeen?: string; isHealthy?: boolean;
  /** The computer reported, with its own device key, that its account session ended. */
  accountSignedOutAt?: string;
  employeeTeam?: { id: string; kind: string; name?: string; ownerEmail?: string };
};


type RosterOwner = Awaited<ReturnType<typeof currentModelOwner>>;
type PendingRoster = { scope: string; devices: Promise<EnrolledAccountDevice[]>; expiresAt: number; completedAt?: number;
  /** The account stream was connected at this devices epoch when the read started. */
  epoch?: number; refreshing?: PendingRoster; retryAfter?: number; superseded?: boolean };
// Model sync, employee tools and folder transfers read this roster for every
// private-device channel step. It is read once and kept until it changes: the
// account notice stream (devices_changed, a reconnect's devices_ready, a new
// account session) drops it at once. The server does not notify for every team
// change, so a completed read is also refetched after ROSTER_REUSE_MS (Allen,
// 2026-12-16: stale until refresh; was 5 s polling, the largest Staging load).
// refreshOnce and invalidateAccountDeviceRoster force a new read, and failures
// are never reused.
const ROSTER_REUSE_MS = 60_000;
// The server now announces every team and computer change on the account stream. A roster
// read while that stream is connected stays current until its devices revision moves, so
// it is kept that long instead of being refetched every minute; this cap only bounds a
// notice the server failed to send.
const ANNOUNCED_ROSTER_REUSE_MS = 10 * 60_000;
// Several checks force a refresh at once (health monitor, team admission, a key
// mismatch retry). A read that finished this recently already answers them; the
// server shares one roster snapshot per account for 30 s anyway.
const FORCED_REFRESH_REUSE_MS = 2_000;
type DeviceRosterView = 'full' | 'enrollment';
const pendingRosters = new Map<DeviceRosterView, PendingRoster>();
const rosterUrl = (view: DeviceRosterView) =>
  createDesktopPublicApiClient().resolveUrl('/users/me/devices', view === 'full' ? {} : { view });
const rosterScope = (storage: FileStorageManager, owner: RosterOwner, url: string) =>
  JSON.stringify([storage.userDataPath, url, owner.ownerId, owner.sessionId]);

async function assertRosterScope(storage: FileStorageManager, scope: string, view: DeviceRosterView): Promise<void> {
  const current = await currentModelOwner(storage);
  if (rosterScope(storage, current, rosterUrl(view)) !== scope)
    throw Error('Private device account or API origin changed');
}

async function fetchEnrolledAccountDevices(
  storage: FileStorageManager, owner: RosterOwner, url: string, scope: string, view: DeviceRosterView
): Promise<EnrolledAccountDevice[]> {
  await assertRosterScope(storage, scope, view);
  const response = await fetch(url, {
    headers: createBearerAuthHeaders(owner.token), redirect: 'error', cache: 'no-store',
    // SSH project tunnels share this read; 10 s tore down mounts on a loaded computer.
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(Error(`Registered private devices are unavailable (HTTP ${response.status})`), { status: response.status });
  }
  if (Number(response.headers.get('content-length') ?? 0) > 1024 * 1024) throw Error('Private device inventory is too large');
  const data = await response.json() as { devices?: unknown };
  if (!Array.isArray(data.devices) || data.devices.length > 256) throw Error('Invalid private device inventory');
  await assertRosterScope(storage, scope, view);
  return data.devices.filter((device: any) => device && typeof device.deviceId === 'string' &&
    device.enabled !== false && !device.localOnly);
}

/** Drop the shared roster so the next caller reads the server again. */
export function invalidateAccountDeviceRoster(): void {
  pendingRosters.clear();
}

const rosterFollowers = new WeakSet<FileStorageManager>();
function followRosterChanges(storage: FileStorageManager): void {
  if (rosterFollowers.has(storage)) return;
  rosterFollowers.add(storage);
  // Shares this computer's one account event stream (folder sync already follows it).
  let devicesRevision: number | undefined;
  followAccountRevisions(storage, notice => {
    // A reconnect repeats the current revision; only a new one means the list changed.
    if (notice.revision?.topic === 'devices' && notice.revision.revision === devicesRevision) return;
    if (notice.revision?.topic === 'devices') devicesRevision = notice.revision.revision;
    if (!notice.revision) devicesRevision = undefined;
    if (!notice.revision || notice.revision.topic === 'devices') invalidateAccountDeviceRoster();
  });
}

function abortable<T>(value: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return value;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    value.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function readEnrolledAccountDevices(storage: FileStorageManager, signal?: AbortSignal,
  options: { refreshOnce?: boolean; view?: DeviceRosterView; maxAgeMs?: number } = {}): Promise<EnrolledAccountDevice[]> {
  const owner = await currentModelOwner(storage);
  followRosterChanges(storage);
  const view = options.view ?? 'full';
  const url = rosterUrl(view), scope = rosterScope(storage, owner, url);
  const pendingRoster = pendingRosters.get(view);
  const watch = accountDevicesWatch(storage);
  const announced = (roster: PendingRoster) => watch.live && roster.epoch === watch.epoch &&
    roster.completedAt !== undefined && Date.now() - roster.completedAt < ANNOUNCED_ROSTER_REUSE_MS;
  let entry = pendingRoster?.scope === scope && (pendingRoster.expiresAt > Date.now() || announced(pendingRoster)) &&
    !(options.maxAgeMs !== undefined && pendingRoster.completedAt !== undefined &&
      Date.now() - pendingRoster.completedAt >= options.maxAgeMs) &&
    !(options.refreshOnce && pendingRoster.expiresAt !== Number.POSITIVE_INFINITY &&
      Date.now() - (pendingRoster.completedAt ?? 0) >= FORCED_REFRESH_REUSE_MS) ? pendingRoster : undefined;
  // Refresh one shared enrollment snapshot before live project checks
  // reach their 30s limit. A healthy stream never waits for this prefetch.
  // Replacing or invalidating the roster also discards any late result.
  if (entry && view === 'enrollment' && options.maxAgeMs === 30_000 &&
      entry.completedAt !== undefined && Date.now() - entry.completedAt >= 12_000 &&
      !entry.refreshing && Date.now() >= (entry.retryAfter ?? 0)) {
    const previous = entry;
    const devices = fetchEnrolledAccountDevices(storage, owner, url, scope, view);
    const next: PendingRoster = { scope, devices, expiresAt: Infinity,
      ...(watch.live ? { epoch: watch.epoch } : {}) };
    previous.refreshing = next;
    void devices.then(() => {
      next.completedAt = Date.now();
      next.expiresAt = next.completedAt + ROSTER_REUSE_MS;
      if (pendingRosters.get(view) === previous) {
        previous.superseded = true;
        pendingRosters.set(view, next);
      }
    }, error => {
      const current = pendingRosters.get(view);
      if (current === next) pendingRosters.delete(view);
      if (current !== previous) return;
      previous.refreshing = undefined;
      const temporary = error?.status !== undefined ? [408, 429, 500, 502, 503, 504].includes(error.status)
        : error?.name === 'TimeoutError' || (error instanceof TypeError && error.message === 'fetch failed');
      if (temporary) previous.retryAfter = Date.now() + 3000;
      else {
        previous.superseded = true;
        pendingRosters.delete(view);
      }
    });
  }
  // At expiry join the outstanding request. Never extend the previous grant.
  if (!entry && pendingRoster?.scope === scope && pendingRoster.refreshing && !options.refreshOnce) {
    entry = pendingRoster.refreshing;
    pendingRosters.set(view, entry);
  }
  if (!entry) {
    const devices = fetchEnrolledAccountDevices(storage, owner, url, scope, view);
    entry = { scope, devices, expiresAt: Number.POSITIVE_INFINITY, ...(watch.live ? { epoch: watch.epoch } : {}) };
    pendingRosters.set(view, entry);
    const admitted = entry;
    // Reuse starts when the read completes; a failed read leaves at once.
    void devices.then(() => { admitted.completedAt = Date.now(); admitted.expiresAt = Date.now() + ROSTER_REUSE_MS; },
      () => { if (pendingRosters.get(view) === admitted) pendingRosters.delete(view); });
  }
  const devices = await abortable(entry.devices, signal);
  signal?.throwIfAborted();
  await assertRosterScope(storage, scope, view);
  signal?.throwIfAborted();
  // A response or refusal may have landed during the local scope check.
  if (entry.superseded) {
    const replacement = pendingRosters.get(view);
    if (!replacement || replacement !== entry.refreshing) throw Error('Device enrollment changed');
    return abortable(replacement.devices, signal);
  }
  return devices;
}

const confirmedMisses = new WeakMap<FileStorageManager, { key: string; epoch: number; at: number }>();

/** Only enabled native keys owned by this account and assigned to the same team. No browser
 * key, provider endpoint, workspace assignment or claimed employee establishes trust. */
export async function personalDeviceEnrollmentTeam(storage: FileStorageManager, deviceId: string,
  devices?: readonly EnrolledAccountDevice[]): Promise<EnrollmentTeam | null> {
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  let enrolled = devices ?? await readEnrolledAccountDevices(storage, undefined, { view: 'enrollment' });
  let own = enrolled.find(device => device.deviceId === deviceId);
  // Enrollment may change during a lookup; re-read a miss or key mismatch once.
  if (!devices && (!own || own.publicKeyFingerprint !== identity.fingerprint)) {
    // A miss the server confirmed while the account stream was connected stays a miss
    // until the devices revision moves. Re-reading it on every lookup made a computer
    // that is not in this account's list ask the server once a minute, all day.
    const watch = accountDevicesWatch(storage);
    const key = deviceId + '\n' + identity.fingerprint;
    const miss = confirmedMisses.get(storage);
    if (!(miss && watch.live && miss.key === key && miss.epoch === watch.epoch &&
        Date.now() - miss.at < ANNOUNCED_ROSTER_REUSE_MS)) {
      const startedLive = watch.live, startedEpoch = watch.epoch;
      enrolled = await readEnrolledAccountDevices(storage, undefined, { refreshOnce: true, view: 'enrollment' });
      own = enrolled.find(device => device.deviceId === deviceId);
      if ((!own || own.publicKeyFingerprint !== identity.fingerprint) &&
          startedLive && watch.live && watch.epoch === startedEpoch)
        confirmedMisses.set(storage, { key, epoch: startedEpoch, at: Date.now() });
      else confirmedMisses.delete(storage);
    }
  }
  if (own?.owned !== true || !own.employeeTeam) return null;
  if (!own.publicKey || own.publicKeyFingerprint !== identity.fingerprint) throw Error('Original enrolled computer identity changed');
  const teamId = own.employeeTeam.id;
  if (!teamId) throw Error('Account enrollment team unavailable');
  const computers = enrolled.filter(device => device.owned === true && device.employeeTeam?.id === teamId &&
      typeof device.publicKey === 'string' && typeof device.publicKeyFingerprint === 'string')
    .map(device => {
      if (!device.publicKey) throw Error('Enrolled private device key unavailable');
      const key = createPublicKey(device.publicKey);
      if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
          createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex') !== device.publicKeyFingerprint)
        throw Error('Enrolled private device identity changed');
      return {deviceId: device.deviceId, publicKey: key.export({type:'spki',format:'pem'}).toString()};
    });
  if (computers.length > 50 || new Set(computers.map(device => device.deviceId)).size !== computers.length)
    throw Error('Invalid account enrollment roster');
  const owner = await currentModelOwner(storage);
  return {teamId, account: owner.email, computers};
}
