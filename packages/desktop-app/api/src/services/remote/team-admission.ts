import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import { hostname } from 'node:os';
import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import type { FileStorageManager } from '../core/file-storage-manager';
import { publishDeviceChange } from '../core/device-change-bus';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { readEnrolledAccountDevices } from './personal-device-enrollment';
import { admitEnrollmentComputer, approvedEnrollmentTeam, installAdmittedEnrollmentTeam } from './team-enrollment-state';
import { currentEnrollmentTeam } from './team-enrollment-trust';
import { teamPeerOrigins } from './team-peer-transport';
import { teamEnrollmentBroadcastPath } from './team-enrollment-route';

/**
 * Device-signed team admission. The account registry never adds a computer to a
 * trusted roster or moves one into a team by itself:
 * - An approved team computer signs an admission only for a request from the
 *   team's current administrator, binding the joiner to the key fingerprint the
 *   administrator selected.
 * - Other approved computers accept it only when the issuer is in their own
 *   approved roster with the same key.
 * - The joiner installs the signed roster only after a person approves it on
 *   the joiner's own screen, which shows the issuer's name and key fingerprint.
 */
export type TeamAdmission = {
  version: 1; teamId: string; teamName: string; requestId: string; account: string;
  issuerDeviceId: string; issuerName: string; issuerPublicKey: string;
  joinerDeviceId: string; joinerPublicKey: string;
  computers: Array<{ deviceId: string; publicKey: string }>;
  issuedAt: number; signature: string;
};
export type PendingTeamAdmission = { admission: TeamAdmission; receivedAt: number };
type Outbox = {
  admission: TeamAdmission;
  delivered: string[];
  retries?: Array<{ deviceId: string; failures: number; after: number }>;
};

const database = 'security/team-admission';
const outboxOperations = new WeakMap<FileStorageManager, Promise<unknown>>();
function withAdmissionOutbox<T>(storage: FileStorageManager, operation: () => Promise<T>): Promise<T> {
  const result = (outboxOperations.get(storage) ?? Promise.resolve()).catch(() => undefined).then(operation);
  outboxOperations.set(storage, result);
  return result;
}
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
/** A joiner must approve within this window; a later approval needs a fresh admission. */
const APPROVAL_WINDOW_MS = 30 * 60 * 1000;
/** Undelivered peer copies are retried this long. */
const DELIVERY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const der = (key: string) => {
  const value = key.startsWith('-----BEGIN') ? createPublicKey(key)
    : createPublicKey({ key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' });
  if (value.asymmetricKeyType !== 'rsa' || (value.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
    throw Error('Team computer key must be RSA-2048 or stronger');
  return value.export({ type: 'spki', format: 'der' }).toString('base64');
};
const pem = (key: string) => createPublicKey({ key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' })
  .export({ type: 'spki', format: 'pem' }).toString();
export const keyFingerprint = (key: string) => createHash('sha256').update(Buffer.from(der(key), 'base64')).digest('hex');
/** Grouped for reading aloud and comparing on screen. */
export const displayFingerprint = (fingerprint: string) => (fingerprint.toUpperCase().match(/.{1,4}/g) ?? []).join(' ');

function admissionData(admission: TeamAdmission) {
  return JSON.stringify(['aglit-team-admission-v1', admission.teamId, admission.teamName, admission.requestId,
    admission.account, admission.issuerDeviceId, admission.issuerName, admission.issuerPublicKey,
    admission.joinerDeviceId, admission.joinerPublicKey,
    [...admission.computers].map(peer => [peer.deviceId, peer.publicKey]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
    admission.issuedAt]);
}

/** Shape, roster and issuer signature. Trust in the issuer key is the caller's decision. */
export function verifyTeamAdmission(value: unknown): TeamAdmission {
  const admission = value as TeamAdmission;
  const keys = ['account', 'computers', 'issuedAt', 'issuerDeviceId', 'issuerName', 'issuerPublicKey', 'joinerDeviceId',
    'joinerPublicKey', 'requestId', 'signature', 'teamId', 'teamName', 'version'];
  if (!admission || typeof admission !== 'object' || Object.keys(admission).sort().join(',') !== keys.join(',') ||
      admission.version !== 1 || !ID.test(admission.teamId) || !ID.test(admission.issuerDeviceId) || !ID.test(admission.joinerDeviceId) ||
      admission.issuerDeviceId === admission.joinerDeviceId || typeof admission.requestId !== 'string' || admission.requestId.length > 200 ||
      typeof admission.account !== 'string' || admission.account.length > 320 ||
      typeof admission.teamName !== 'string' || admission.teamName.length > 200 ||
      typeof admission.issuerName !== 'string' || admission.issuerName.length > 200 ||
      !Number.isSafeInteger(admission.issuedAt) || admission.issuedAt > Date.now() + 30000 ||
      typeof admission.signature !== 'string' || admission.signature.length > 16384 ||
      !Array.isArray(admission.computers) || admission.computers.length < 2 || admission.computers.length > 50)
    throw Error('Invalid team admission');
  if (new Set(admission.computers.map(peer => peer.deviceId)).size !== admission.computers.length ||
      admission.computers.some(peer => !peer || Object.keys(peer).sort().join(',') !== 'deviceId,publicKey' ||
        !ID.test(peer.deviceId) || der(peer.publicKey) !== peer.publicKey) ||
      der(admission.issuerPublicKey) !== admission.issuerPublicKey || der(admission.joinerPublicKey) !== admission.joinerPublicKey ||
      !admission.computers.some(peer => peer.deviceId === admission.issuerDeviceId && peer.publicKey === admission.issuerPublicKey) ||
      !admission.computers.some(peer => peer.deviceId === admission.joinerDeviceId && peer.publicKey === admission.joinerPublicKey))
    throw Error('Invalid team admission roster');
  if (!verify('RSA-SHA256', Buffer.from(admissionData(admission)), pem(admission.issuerPublicKey), Buffer.from(admission.signature, 'base64')))
    throw Error('Invalid team admission signature');
  return admission;
}

/** On an approved team computer, for the team's current administrator only (checked by the caller). */
export async function issueTeamAdmission(storage: FileStorageManager, deviceId: string,
  input: { teamId: string; joinerDeviceId: string; joinerFingerprint: string }) {
  if (!ID.test(input.teamId) || !ID.test(input.joinerDeviceId) || !/^[a-f0-9]{64}$/.test(input.joinerFingerprint))
    throw Error('Invalid team admission request');
  if (input.joinerDeviceId === deviceId) throw Error('Ask another approved team computer to admit this one');
  return withAdmissionOutbox(storage, () => issueAndDeliver(storage, deviceId, input));
}

async function issueAndDeliver(storage: FileStorageManager, deviceId: string,
  input: { teamId: string; joinerDeviceId: string; joinerFingerprint: string }) {
  const approved = await approvedEnrollmentTeam(storage);
  const team = await currentEnrollmentTeam(storage, deviceId, 'required');
  if (!approved || !team || approved.teamId !== input.teamId || team.teamId !== input.teamId)
    throw Error('This computer has no approved roster for this team. Choose a computer that does.');
  // The registry is only a key directory here: the administrator chose the fingerprint,
  // and the joiner confirms this issuer on its own screen before trusting anything.
  const devices = await readEnrolledAccountDevices(storage, undefined, { view: 'enrollment', refreshOnce: true });
  const row = devices.find(device => device.deviceId === input.joinerDeviceId);
  if (!row?.publicKey || row.publicKeyFingerprint !== input.joinerFingerprint || row.employeeTeam?.id !== input.teamId)
    throw Error('That computer is not in this team with the selected key. Bring it in first, then admit it.');
  const joinerPublicKey = der(row.publicKey);
  if (keyFingerprint(joinerPublicKey) !== input.joinerFingerprint) throw Error('Selected computer key changed');
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const self = devices.find(device => device.deviceId === deviceId);
  const existing = team.computers.map(peer => ({ deviceId: peer.deviceId, publicKey: der(peer.publicKey) }));
  const previous = existing.find(peer => peer.deviceId === input.joinerDeviceId);
  if (previous && previous.publicKey !== joinerPublicKey) throw Error('That computer has a different key in this team roster');
  const computers = [...existing.filter(peer => peer.deviceId !== input.joinerDeviceId), { deviceId: input.joinerDeviceId, publicKey: joinerPublicKey }];
  if (computers.length > 50) throw Error('A team can hold 50 computers');
  const admission: TeamAdmission = { version: 1, teamId: input.teamId,
    teamName: (self?.employeeTeam?.name || row.employeeTeam?.name || input.teamId).slice(0, 200),
    requestId: approved.requestId, account: approved.account,
    issuerDeviceId: deviceId, issuerName: (self?.deviceName || hostname()).slice(0, 200), issuerPublicKey: identity.publicKey,
    joinerDeviceId: input.joinerDeviceId, joinerPublicKey, computers, issuedAt: Date.now(), signature: 'AA==' };
  admission.signature = sign('RSA-SHA256', Buffer.from(admissionData(admission)), identity.key).toString('base64');
  await admitEnrollmentComputer(storage, approved.requestId, { deviceId: input.joinerDeviceId, publicKey: joinerPublicKey });
  const outbox = ((await storage.get<Outbox[]>(database, 'outbox')) ?? [])
    .filter(entry => entry.admission.teamId !== input.teamId || entry.admission.joinerDeviceId !== input.joinerDeviceId);
  await storage.put(database, 'outbox', [...outbox, { admission, delivered: [] }]);
  publishDeviceChange('team-security');
  const receipts = await deliverOutbox(storage, deviceId).catch(() => undefined);
  const others = computers.map(peer => peer.deviceId).filter(id => id !== deviceId);
  const delivered = receipts?.get(admission.signature) ?? [];
  return { action: 'team_admission', teamId: input.teamId, deviceId: input.joinerDeviceId,
    issuerDeviceId: deviceId, issuerFingerprint: displayFingerprint(identity.fingerprint),
    joinerNotified: delivered.includes(input.joinerDeviceId),
    peersNotified: delivered.filter(id => id !== input.joinerDeviceId).length, peersTotal: others.length - 1 };
}

/** Sends each admission to the joiner and every other team computer; retried until delivered. */
export async function deliverTeamAdmissions(storage: FileStorageManager, deviceId: string) {
  await withAdmissionOutbox(storage, () => deliverOutbox(storage, deviceId));
}

async function deliverOutbox(storage: FileStorageManager, deviceId: string) {
  const receipts = new Map<string, string[]>();
  const outbox = (await storage.get<Outbox[]>(database, 'outbox')) ?? [];
  if (!outbox.length) return receipts;
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const privateKey = identity.key.export({ type: 'pkcs8', format: 'pem' }).toString();
  const next: Outbox[] = [];
  for (const entry of outbox) {
    const { admission } = entry;
    if (admission.issuerDeviceId !== deviceId || Date.now() - admission.issuedAt > DELIVERY_WINDOW_MS) continue;
    const joinerOpen = Date.now() - admission.issuedAt <= APPROVAL_WINDOW_MS;
    const delivered = new Set(entry.delivered);
    const retries = new Map(entry.retries?.map(item => [item.deviceId, item] as const));
    let origin: Awaited<ReturnType<typeof teamPeerOrigins>> | undefined;
    try { origin = await teamPeerOrigins(storage, admission.teamId); } catch { /* retry later */ }
    for (const peer of admission.computers) {
      if (!origin || peer.deviceId === deviceId || delivered.has(peer.deviceId)) continue;
      // The joiner only needs it while its local approval window is open.
      if (peer.deviceId === admission.joinerDeviceId && !joinerOpen) continue;
      const previous = retries.get(peer.deviceId);
      if (previous && previous.after > Date.now()) continue;
      try {
        const targetPublicKey = pem(peer.publicKey);
        const result = await signedManagedDeviceRequest({ baseUrl: origin({ deviceId: peer.deviceId, publicKey: targetPublicKey }),
          path: teamEnrollmentBroadcastPath(admission.teamId), method: 'POST', deviceId, privateKey,
          targetDeviceId: peer.deviceId, targetPublicKey, body: { type: 'team_admission', admission }, timeoutMs: 10000 }) as { accepted?: unknown };
        if (result?.accepted === true) {
          delivered.add(peer.deviceId);
          retries.delete(peer.deviceId);
          continue;
        }
      } catch { /* Retry this peer without holding up any of the others. */ }
      const failures = Math.min(6, (previous?.failures ?? 0) + 1);
      const limit = peer.deviceId === admission.joinerDeviceId ? 15_000 : 120_000;
      const delay = Math.min(limit, 5000 * 2 ** (failures - 1));
      retries.set(peer.deviceId, { deviceId: peer.deviceId, failures,
        after: Date.now() + Math.round(delay * (0.8 + Math.random() * 0.2)) });
    }
    const remaining = admission.computers.filter(peer => peer.deviceId !== deviceId && !delivered.has(peer.deviceId) &&
      (peer.deviceId !== admission.joinerDeviceId || joinerOpen));
    receipts.set(admission.signature, [...delivered]);
    if (remaining.length) next.push({ admission, delivered: [...delivered], retries: [...retries.values()] });
  }
  if (JSON.stringify(next) !== JSON.stringify(outbox)) await storage.put(database, 'outbox', next);
  return receipts;
}

/** A current team computer forwards an admission it issued. The sender was verified against this roster. */
export async function receiveTeamAdmissionFromPeer(storage: FileStorageManager, deviceId: string, sourceDeviceId: string, value: unknown) {
  const body = value as { type?: unknown; admission?: unknown };
  if (!body || Object.keys(body).sort().join(',') !== 'admission,type') throw Error('Invalid team admission message');
  const admission = verifyTeamAdmission(body.admission);
  if (admission.issuerDeviceId !== sourceDeviceId) throw Error('Admission issuer changed');
  if (admission.joinerDeviceId === deviceId) return offerTeamAdmission(storage, deviceId, admission);
  const approved = await approvedEnrollmentTeam(storage);
  const team = await currentEnrollmentTeam(storage, deviceId, 'required');
  if (!approved || !team || approved.teamId !== admission.teamId || team.teamId !== admission.teamId) return { accepted: false };
  const issuer = team.computers.find(peer => peer.deviceId === admission.issuerDeviceId);
  if (!issuer || der(issuer.publicKey) !== admission.issuerPublicKey) throw Error('Admission issuer is not a current team computer');
  // Bound to the roster both computers approved, so a retried copy cannot re-add a computer after the roster changed.
  if (admission.requestId !== approved.requestId) return { accepted: false };
  await admitEnrollmentComputer(storage, approved.requestId, { deviceId: admission.joinerDeviceId, publicKey: admission.joinerPublicKey });
  publishDeviceChange('team-security');
  return { accepted: true };
}

/** The joiner holds the offer until a person approves it on this computer's screen. */
export async function offerTeamAdmission(storage: FileStorageManager, deviceId: string, admission: TeamAdmission) {
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  if (admission.joinerDeviceId !== deviceId || admission.joinerPublicKey !== identity.publicKey) throw Error('Admission is for another computer');
  if (Date.now() - admission.issuedAt > APPROVAL_WINDOW_MS) throw Error('Team admission expired');
  const approved = await approvedEnrollmentTeam(storage);
  if (approved?.teamId === admission.teamId && admission.computers.every(peer =>
    approved.computers.some(own => own.deviceId === peer.deviceId && der(own.publicKey) === peer.publicKey)))
    return { accepted: true, status: 'already_trusted' };
  await storage.put(database, 'pending', { admission, receivedAt: Date.now() } satisfies PendingTeamAdmission);
  publishDeviceChange('team-security');
  return { accepted: true, status: 'awaiting_local_approval' };
}

export type TeamAdmissionPrompt = {
  signature: string; teamId: string; teamName: string; issuerDeviceId: string; issuerName: string;
  issuerFingerprint: string; computers: number; expiresAt: number;
};
/** For the local approval prompt only. */
export async function pendingTeamAdmission(storage: FileStorageManager, deviceId: string): Promise<TeamAdmissionPrompt | null> {
  const pending = await storage.get<PendingTeamAdmission>(database, 'pending');
  if (!pending) return null;
  try {
    const admission = verifyTeamAdmission(pending.admission);
    if (admission.joinerDeviceId !== deviceId || Date.now() - admission.issuedAt > APPROVAL_WINDOW_MS) throw Error('expired');
    return { signature: admission.signature, teamId: admission.teamId, teamName: admission.teamName,
      issuerDeviceId: admission.issuerDeviceId, issuerName: admission.issuerName,
      issuerFingerprint: displayFingerprint(keyFingerprint(admission.issuerPublicKey)),
      computers: admission.computers.length, expiresAt: admission.issuedAt + APPROVAL_WINDOW_MS };
  } catch {
    await storage.delete(database, 'pending');
    return null;
  }
}

/** Called only from the local approval prompt after a person clicks Approve on this computer. */
export async function acceptTeamAdmission(storage: FileStorageManager, deviceId: string, signature: string) {
  const pending = await storage.get<PendingTeamAdmission>(database, 'pending');
  if (!pending || pending.admission.signature !== signature) throw Error('Team admission changed');
  const admission = verifyTeamAdmission(pending.admission);
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  if (admission.joinerDeviceId !== deviceId || admission.joinerPublicKey !== identity.publicKey) throw Error('Admission is for another computer');
  if (Date.now() - admission.issuedAt > APPROVAL_WINDOW_MS) throw Error('Team admission expired');
  await installAdmittedEnrollmentTeam(storage, { teamId: admission.teamId, account: admission.account,
    requestId: admission.requestId, approvedAt: admission.issuedAt, approvals: [],
    computers: admission.computers.map(peer => ({ deviceId: peer.deviceId, publicKey: peer.publicKey })) });
  await storage.delete(database, 'pending');
  await storage.put(database, 'accepted', { admission, acceptedAt: Date.now() });
  publishDeviceChange('team-security');
  console.info('[TeamAdmission] Joined the team roster after local approval', { teamId: admission.teamId,
    issuerDeviceId: admission.issuerDeviceId, computers: admission.computers.length });
  // Adopt the team's committed security policy from the new peers right away.
  void import('./team-security').then(module => module.retryTeamSecurity(storage, deviceId)).catch(() => undefined);
}

export async function declineTeamAdmission(storage: FileStorageManager, signature: string) {
  const pending = await storage.get<PendingTeamAdmission>(database, 'pending');
  if (pending?.admission.signature === signature) {
    await storage.delete(database, 'pending');
    publishDeviceChange('team-security');
  }
}
