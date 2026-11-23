import { createHash, createPublicKey } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { createDesktopPublicApiClient, createBearerAuthHeaders } from '../../utils/public-api-client';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import type { EnrollmentTeam } from './remote-client-enrollment';

export type EnrolledAccountDevice = {
  deviceId: string; deviceName?: string; publicKey?: string; publicKeyFingerprint: string;
  enabled?: boolean; localOnly?: boolean;
  employeeTeam?: { id: string; kind: string; name?: string; ownerEmail?: string };
};

async function fetchEnrolledAccountDevices(storage: FileStorageManager): Promise<EnrolledAccountDevice[]> {
  const owner = await currentModelOwner(storage);
  const response = await fetch(createDesktopPublicApiClient().resolveUrl('/users/me/devices', {}), {
    headers: createBearerAuthHeaders(owner.token), redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(Error(`Registered private devices are unavailable (HTTP ${response.status})`), { status: response.status });
  }
  if (Number(response.headers.get('content-length') ?? 0) > 1024 * 1024) throw Error('Private device inventory is too large');
  const data = await response.json() as { devices?: unknown };
  if (!Array.isArray(data.devices) || data.devices.length > 256) throw Error('Invalid private device inventory');
  const current = await currentModelOwner(storage);
  if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Private device account changed');
  return data.devices.filter((device: any) => device && typeof device.deviceId === 'string' &&
    device.enabled !== false && !device.localOnly);
}

/**
 * One cached device list per signed-in account session. It is never re-read on a timer:
 * (it is cached only once the server has sent a revision on the account stream)
 * the account notification stream says when the list changed (devices_changed), a
 * reconnect replays the current revision (devices_ready), and a lookup that misses
 * re-reads once per revision. Removal may therefore lag until the notice arrives.
 */
type Roster = { scope: string; refreshed: boolean; devices: Promise<EnrolledAccountDevice[]> };
let roster: Roster | undefined;
let knownRevision: number | undefined;
let following: Promise<void> | undefined;

export function invalidateAccountDeviceRoster(): void {
  roster = undefined;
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
  options: { refreshOnce?: boolean } = {}): Promise<EnrolledAccountDevice[]> {
  const owner = await currentModelOwner(storage);
  const scope = JSON.stringify([owner.ownerId, owner.sessionId]);
  followAccountDeviceChanges(storage);
  let entry = roster?.scope === scope ? roster : undefined;
  if (!entry || (options.refreshOnce && !entry.refreshed)) {
    const devices = fetchEnrolledAccountDevices(storage);
    const next: Roster = { scope, refreshed: Boolean(entry || options.refreshOnce), devices };
    roster = entry = next;
    // Without a revision from the server (older Public API, or stream not yet up) there is
    // nothing to say when the list changes, so concurrent readers share one read only.
    devices.then(() => {
      if (knownRevision === undefined && roster === next) roster = undefined;
    }, () => {
      if (roster === next) roster = undefined;
    });
  }
  return abortable(entry.devices, signal);
}

/** Holds the account's notification stream open; reconnects when the server rotates it. */
function followAccountDeviceChanges(storage: FileStorageManager): void {
  following ??= (async () => {
    for (let failures = 0; ;) {
      let token: string;
      try {
        token = (await currentModelOwner(storage)).token;
      } catch {
        return; // Signed out: the next read starts following again.
      }
      try {
        const response = await fetch(createDesktopPublicApiClient().resolveUrl('/users/me/push/notifications/stream', {}), {
          headers: { ...createBearerAuthHeaders(token), Accept: 'text/event-stream' }, redirect: 'error', cache: 'no-store',
          signal: AbortSignal.timeout(5 * 60_000),
        });
        if (response.status === 401 || response.status === 403) {
          await response.body?.cancel();
          return;
        }
        if (!response.ok || !response.body) throw Error(`Account stream unavailable (HTTP ${response.status})`);
        await readDeviceRevisions(response.body, revision => {
          failures = 0;
          if (revision !== knownRevision) {
            // The first revision after (re)connecting replays any change made while away.
            knownRevision = revision;
            invalidateAccountDeviceRoster();
          }
        });
      } catch {
        failures++;
      }
      const delayMs = failures ? Math.min(60_000, 2_000 * 2 ** Math.min(failures, 5)) : 1_000;
      await new Promise(resolve => setTimeout(resolve, delayMs).unref?.());
    }
  })().finally(() => {
    following = undefined;
  });
}

async function readDeviceRevisions(body: ReadableStream<Uint8Array>, onRevision: (revision: number) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 2 * 1024 * 1024) throw Error('Account stream frame too large');
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const lines = buffer.slice(0, match.index).split(/\r?\n/);
        buffer = buffer.slice(match.index + match[0].length);
        if (!lines.includes('event: devices_ready') && !lines.includes('event: devices_changed')) continue;
        try {
          const data = JSON.parse(lines.filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n'));
          if (Number.isSafeInteger(data?.revision)) onRevision(data.revision);
        } catch { /* Malformed notice: keep the cached list. */ }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** Only enabled native keys enrolled on this account's Personal team. No browser
 * key, provider endpoint, workspace assignment or claimed employee establishes trust. */
export async function personalDeviceEnrollmentTeam(storage: FileStorageManager, deviceId: string,
  devices?: readonly EnrolledAccountDevice[]): Promise<EnrollmentTeam | null> {
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  let enrolled = devices ?? await readEnrolledAccountDevices(storage);
  let own = enrolled.find(device => device.deviceId === deviceId);
  // A miss or key mismatch may be a change whose notice has not arrived: re-read once.
  if (!devices && (!own || own.publicKeyFingerprint !== identity.fingerprint)) {
    enrolled = await readEnrolledAccountDevices(storage, undefined, { refreshOnce: true });
    own = enrolled.find(device => device.deviceId === deviceId);
  }
  if (!own || own.employeeTeam?.kind !== 'personal') return null;
  if (!own.publicKey || own.publicKeyFingerprint !== identity.fingerprint) throw Error('Original enrolled computer identity changed');
  const teamId = own.employeeTeam.id;
  if (!teamId) throw Error('Personal enrollment team unavailable');
  const computers = enrolled.filter(device => device.employeeTeam?.id === teamId && device.employeeTeam.kind === 'personal' &&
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
    throw Error('Invalid personal enrollment roster');
  const owner = await currentModelOwner(storage);
  return {teamId, account: owner.email, computers};
}
