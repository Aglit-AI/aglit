import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { teamEnrollmentHash, verifyClientEnrollment, type TeamEnrollmentProposal,
  type RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import type { EnrollmentTeam } from './remote-client-enrollment';

const database = 'security/team-enrollment';
const freshness = 5 * 60 * 1000;
export type ApprovedEnrollmentTeam = EnrollmentTeam & {
  account: string; requestId: string; approvedAt: number; approvals: RemoteClientEnrollment[];
};
export const approvedEnrollmentTeam = async (storage: FileStorageManager) =>
  await storage.get<ApprovedEnrollmentTeam>(database, 'current') ?? undefined;

export async function rememberTeamApproval(storage: FileStorageManager, proposal: TeamEnrollmentProposal,
  certificate: RemoteClientEnrollment) {
  teamEnrollmentHash(proposal);
  await storage.put(database, 'pending', { proposal, certificate });
}

/** Preparing never installs peer trust. Every selected device must sign the same
 * code-bound roster before a client possessing the approved key can activate it.
 */
export async function verifyTeamActivation(storage: FileStorageManager, deviceId: string,
  proposal: TeamEnrollmentProposal, approvals: RemoteClientEnrollment[], own: RemoteClientEnrollment) {
  const hash = teamEnrollmentHash(proposal);
  if (!Array.isArray(approvals) || approvals.length !== proposal.computers.length ||
    new Set(approvals.map(value => value.issuerDeviceId)).size !== approvals.length)
    throw Error('Every selected computer must approve this roster');
  if (JSON.stringify(approvals).length > 1500000) throw Error('Team approval set is too large');
  const pending = await storage.get<{ proposal: TeamEnrollmentProposal; certificate: RemoteClientEnrollment }>(database, 'pending');
  const current = await approvedEnrollmentTeam(storage);
  if (!pending || teamEnrollmentHash(pending.proposal) !== hash ||
    pending.certificate.signature !== own.signature || own.issuerDeviceId !== deviceId ||
    Date.now() - own.issuedAt > freshness || own.issuedAt > Date.now() + 30000 ||
    current && current.requestId !== proposal.requestId && current.approvedAt >= own.issuedAt)
    throw Error('Fresh local code approval required');
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const local = proposal.computers.find(computer => computer.deviceId === deviceId);
  if (local?.publicKey !== identity.publicKey) throw Error('Local enrollment identity changed');
  for (const certificate of approvals) {
    const issuer = proposal.computers.find(computer => computer.deviceId === certificate.issuerDeviceId);
    if (!issuer || certificate.teamId !== proposal.teamId || certificate.teamRequestId !== proposal.requestId ||
      certificate.account !== own.account || certificate.clientInstanceId !== own.clientInstanceId ||
      certificate.signingPublicKey !== own.signingPublicKey || certificate.signingKeyAlgorithm !== own.signingKeyAlgorithm ||
      certificate.encryptionPublicKey !== own.encryptionPublicKey || Date.now() - certificate.issuedAt > freshness ||
      teamEnrollmentHash({ ...proposal, computers: certificate.computers }) !== hash)
      throw Error('Team approvals differ');
    const target = await verifyClientEnrollment(certificate, { account: own.account,
      signingPublicKey: own.signingPublicKey, encryptionPublicKey: own.encryptionPublicKey,
      targetDeviceId: deviceId, issuerFingerprint: createHash('sha256').update(Buffer.from(issuer.publicKey, 'base64')).digest('hex') }, {
      sha256: bytes => createHash('sha256').update(bytes).digest('hex'),
      verifyRsa: (key, data, signature) => verify('RSA-SHA256', Buffer.from(data),
        createPublicKey({ key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' }), Buffer.from(signature, 'base64')),
    });
    if (target !== identity.fingerprint) throw Error('Team approval destination changed');
  }
  return { teamId: proposal.teamId, computers: proposal.computers };
}

// One installation owns one active roster. Serialize activation so an older
// concurrent request cannot overwrite a newer locally approved team move.
const activations = new WeakMap<FileStorageManager, Promise<unknown>>();
export function activateEnrollmentTeam(storage: FileStorageManager, deviceId: string,
  proposal: TeamEnrollmentProposal, approvals: RemoteClientEnrollment[], own: RemoteClientEnrollment) {
  const activation = (activations.get(storage) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const team = await verifyTeamActivation(storage, deviceId, proposal, approvals, own);
    await storage.put(database, 'current', { ...team, account: own.account, requestId: proposal.requestId,
      approvedAt: own.issuedAt, approvals } satisfies ApprovedEnrollmentTeam);
  });
  activations.set(storage, activation);
  return activation;
}

export function pruneEnrollmentTeam(storage: FileStorageManager, expected: ApprovedEnrollmentTeam, deviceIds: string[],
  reason: 'membership' | 'membership_denied' = 'membership') {
  const operation = (activations.get(storage) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const current = await approvedEnrollmentTeam(storage);
    if (!current || current.requestId !== expected.requestId) return current;
    const allowed = new Set(deviceIds);
    const computers = current.computers.filter(computer => allowed.has(computer.deviceId));
    if (computers.length === current.computers.length) return current;
    // Withhold, never forget: a removed computer's locally approved key is kept for
    // this roster so a later signed membership read that lists it again can restore it.
    const removed = current.computers.filter(computer => !allowed.has(computer.deviceId));
    const withheld = await withheldComputers(storage, current.requestId);
    await storage.put(database, withheldKey, { requestId: current.requestId,
      computers: [...withheld.filter(computer => !removed.some(peer => peer.deviceId === computer.deviceId)), ...removed] });
    const next = { ...current, computers };
    await storage.put(database, 'current', next);
    console.warn('[TeamEnrollment] Roster computers withheld', { reason, teamId: current.teamId, requestId: current.requestId,
      removed: removed.map(computer => computer.deviceId), remaining: computers.length });
    return next;
  });
  activations.set(storage, operation);
  return operation;
}

const withheldKey = 'withheld';
const withheldComputers = async (storage: FileStorageManager, requestId: string) => {
  const record = await storage.get<{ requestId: string; computers: ApprovedEnrollmentTeam['computers'] }>(database, withheldKey);
  return record?.requestId === requestId && Array.isArray(record.computers) ? record.computers : [];
};

/** Computers this roster approved locally that are no longer in it: those withheld by
 * a membership read, and, for rosters emptied before withholding existed, the roster
 * every member signed at activation and the admissions this computer issued for it.
 * A deviceId with conflicting keys is never offered. */
export async function restorableEnrollmentComputers(storage: FileStorageManager, team: ApprovedEnrollmentTeam) {
  const issued = await storage.get<Array<{ admission?: { teamId?: unknown; requestId?: unknown; computers?: unknown } }>>(
    'security/team-admission', 'outbox');
  const candidates: Array<{ deviceId?: unknown; publicKey?: unknown }> = [...await withheldComputers(storage, team.requestId),
    ...(Array.isArray(team.approvals) ? team.approvals : []).flatMap(approval =>
      approval?.teamRequestId === team.requestId && Array.isArray(approval.computers) ? approval.computers : []),
    ...(Array.isArray(issued) ? issued : []).flatMap(entry => entry?.admission?.teamId === team.teamId &&
      entry.admission.requestId === team.requestId && Array.isArray(entry.admission.computers) ? entry.admission.computers : [])];
  const keys = new Map<string, Set<string>>();
  for (const computer of candidates) {
    if (typeof computer?.deviceId !== 'string' || typeof computer.publicKey !== 'string') continue;
    keys.set(computer.deviceId, (keys.get(computer.deviceId) ?? new Set()).add(computer.publicKey));
  }
  return [...keys].filter(([deviceId, publicKeys]) => publicKeys.size === 1 &&
    !team.computers.some(computer => computer.deviceId === deviceId))
    .map(([deviceId, publicKeys]) => ({ deviceId, publicKey: [...publicKeys][0] }));
}

/** Server membership still cannot introduce keys: only computers this roster approved
 * locally, and only those the current signed membership read lists, come back. */
export function restoreEnrollmentComputers(storage: FileStorageManager, expected: ApprovedEnrollmentTeam, deviceIds: string[]) {
  const operation = (activations.get(storage) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const current = await approvedEnrollmentTeam(storage);
    if (!current || current.requestId !== expected.requestId) return current;
    const listed = new Set(deviceIds);
    const restored = (await restorableEnrollmentComputers(storage, current)).filter(computer => listed.has(computer.deviceId));
    if (!restored.length || current.computers.length + restored.length > 50) return current;
    const next = { ...current, computers: [...current.computers, ...restored] };
    await storage.put(database, 'current', next);
    const withheld = await withheldComputers(storage, current.requestId);
    await storage.put(database, withheldKey, { requestId: current.requestId,
      computers: withheld.filter(computer => !restored.some(peer => peer.deviceId === computer.deviceId)) });
    console.warn('[TeamEnrollment] Roster computers restored from local approvals', { teamId: current.teamId,
      requestId: current.requestId, restored: restored.map(computer => computer.deviceId), computers: next.computers.length });
    return next;
  });
  activations.set(storage, operation);
  return operation;
}

/** A device-signed admission (team-admission.ts) adds one computer to this approved
 * roster. Only the issuer's own request or a verified admission from a current
 * roster computer reaches here; the account registry never does. */
export function admitEnrollmentComputer(storage: FileStorageManager, requestId: string,
  computer: { deviceId: string; publicKey: string }) {
  const operation = (activations.get(storage) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const current = await approvedEnrollmentTeam(storage);
    if (!current || current.requestId !== requestId) throw Error('Approved team roster changed');
    const existing = current.computers.find(peer => peer.deviceId === computer.deviceId);
    if (existing) {
      if (existing.publicKey !== computer.publicKey) throw Error('Team computer key changed');
      return current;
    }
    if (current.computers.length >= 50) throw Error('A team can hold 50 computers');
    const next = { ...current, computers: [...current.computers, { deviceId: computer.deviceId, publicKey: computer.publicKey }] };
    await storage.put(database, 'current', next);
    return next;
  });
  activations.set(storage, operation);
  return operation;
}

// A newly assigned manager has no peer to admit it. Only after local confirmation
// and fresh proof of the sole assignment can it start a roster with its own key.
// Keep this separate from peer admission. No client grants or peer keys transfer.
export function activateFirstManager(storage: FileStorageManager, input: {
  teamId: string; deviceId: string; account: string; publicKey: string;
  previous?: ApprovedEnrollmentTeam; signal: AbortSignal; revalidate: () => Promise<void>;
}) {
  const operation = (activations.get(storage) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    input.signal.throwIfAborted();
    await input.revalidate();
    const current = await approvedEnrollmentTeam(storage);
    if (current?.teamId === input.teamId || current?.requestId !== input.previous?.requestId ||
        current?.teamId !== input.previous?.teamId || current?.approvedAt !== input.previous?.approvedAt)
      throw Error('Local team approval changed. Run aglit teams check again.');
    const { publicKey } = await readRemoteDeviceIdentity(storage.userDataPath);
    if (publicKey !== input.publicKey) throw Error('The enrolled computer key changed during approval.');
    input.signal.throwIfAborted();
    await storage.put(database, 'current', {
      teamId: input.teamId, requestId: randomUUID(), account: input.account, approvedAt: Date.now(),
      approvals: [], computers: [{ deviceId: input.deviceId, publicKey }],
    } satisfies ApprovedEnrollmentTeam);
  });
  activations.set(storage, operation);
  return operation;
}

/** The joiner installs a signed admission roster only after its local approval. */
export function installAdmittedEnrollmentTeam(storage: FileStorageManager, team: ApprovedEnrollmentTeam) {
  const operation = (activations.get(storage) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    await storage.put(database, 'current', team);
  });
  activations.set(storage, operation);
  return operation;
}
