import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import type { FileStorageManager } from '../core/file-storage-manager';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { accountDevicesWatch } from './account-notification-revisions';
import { approvedEnrollmentTeam, pruneEnrollmentTeam, restorableEnrollmentComputers, restoreEnrollmentComputers,
  type ApprovedEnrollmentTeam } from './team-enrollment-state';

// This signed read includes the gateway's live team and device authorization.
const TEAM_MEMBERSHIP_REQUEST_TIMEOUT_MS = 5_000;

async function signedMembership(deviceId: string, teamId: string,
  identity: Awaited<ReturnType<typeof readRemoteDeviceIdentity>>): Promise<string[] | undefined> {
  const result = await signedManagedDeviceRequest({ baseUrl: getPublicApiBaseUrl(),
    path: `/remote-access/api/teams/${encodeURIComponent(teamId)}/membership`, method: 'GET',
    deviceId, privateKey: identity.key.export({ type: 'pkcs8', format: 'pem' }).toString(), timeoutMs: TEAM_MEMBERSHIP_REQUEST_TIMEOUT_MS });
  if (Object.keys(result).join(',') !== 'deviceIds' || !Array.isArray(result.deviceIds) || result.deviceIds.length > 50 ||
    result.deviceIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(id)) ||
    new Set(result.deviceIds).size !== result.deviceIds.length) return;
  return result.deviceIds;
}

/** Only the key on this installation can prove a one-computer assignment.
 * Neither a denial on the old team nor a directory listing is proof. */
export async function verifySoleTeamComputer(storage: FileStorageManager, deviceId: string, teamId: string) {
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const ids = await signedMembership(deviceId, teamId, identity);
  if (ids?.length !== 1 || ids[0] !== deviceId)
    throw Error('Could not verify this computer as the only enrolled device in the team.');
  return { publicKey: identity.publicKey, fingerprint: identity.fingerprint };
}

const reads = new WeakMap<FileStorageManager, { requestId: string; at: number; pending: Promise<ApprovedEnrollmentTeam | undefined> }>();
// The server announces every team change on the account stream. A roster the server
// confirmed while that stream was connected is current until the devices revision moves,
// so it answers ordinary and fresh reads alike without another signed request. The cap
// only bounds a notice the server failed to send.
const ANNOUNCED_ROSTER_REUSE_MS = 10 * 60_000;
const confirmed = new WeakMap<FileStorageManager, { key: string; epoch: number; at: number; team: ApprovedEnrollmentTeam }>();
// Fresh reads that overlap share one signed request. A settled result is never reused.
const freshReads = new WeakMap<FileStorageManager, Map<string, Promise<ApprovedEnrollmentTeam | undefined>>>();
/** Piggyback on actual use/reconnect, never poll. Server membership can only remove
 * keys approved locally; it cannot introduce keys, replace them, or erase client pins.
 */
export function reconcileTeamMembership(storage: FileStorageManager, deviceId: string,
  team: ApprovedEnrollmentTeam, fresh: boolean | 'required' = false): Promise<ApprovedEnrollmentTeam | undefined> {
  const watch = accountDevicesWatch(storage);
  const confirmedKey = `${deviceId}:${team.requestId}:${team.computers.length}`;
  const known = confirmed.get(storage);
  if (known && watch.live && known.epoch === watch.epoch && known.key === confirmedKey &&
      Date.now() - known.at < ANNOUNCED_ROSTER_REUSE_MS) return Promise.resolve(known.team);
  const startedLive = watch.live, startedEpoch = watch.epoch;
  const last = reads.get(storage);
  if (!fresh && last?.requestId === team.requestId && Date.now() - last.at < 30000) return last.pending;
  const freshKey = `${fresh}:${deviceId}:${team.requestId}`;
  const inFlight = fresh ? freshReads.get(storage)?.get(freshKey) : undefined;
  if (inFlight) return inFlight;
  const invalidateCachedRoster = () => {
    if (reads.get(storage)?.requestId === team.requestId) reads.delete(storage);
  };
  const pending = (async () => {
    try {
      const identity = await readRemoteDeviceIdentity(storage.userDataPath);
      const own = (computer: { deviceId: string; publicKey: string }) => computer.deviceId === deviceId && computer.publicKey === identity.publicKey;
      // A roster that withheld this computer itself may still recover through the read below.
      if (!team.computers.some(own) && !(await restorableEnrollmentComputers(storage, team)).some(own)) return;
      const deviceIds = await signedMembership(deviceId, team.teamId, identity);
      if (!deviceIds) {
        if (fresh === 'required') throw new Error('Fresh team roster unavailable');
        return fresh ? undefined : await approvedEnrollmentTeam(storage);
      }
      if (!deviceIds.includes(deviceId)) {
        invalidateCachedRoster();
        return fresh ? undefined : await approvedEnrollmentTeam(storage);
      }
      // A delayed response for a previous assignment must never prune a newly approved roster.
      const restored = await restoreEnrollmentComputers(storage, team, deviceIds);
      if (restored?.requestId !== team.requestId) return;
      const reconciled = await pruneEnrollmentTeam(storage, team, deviceIds);
      if (reconciled?.requestId !== team.requestId) return;
      if (reconciled?.computers.length !== team.computers.length) invalidateCachedRoster();
      // Only an unchanged roster the server just confirmed is kept, and only if no change
      // was announced while the request was in flight.
      else if (reconciled && startedLive && watch.live && watch.epoch === startedEpoch)
        confirmed.set(storage, { key: confirmedKey, epoch: startedEpoch, at: Date.now(), team: reconciled });
      return reconciled;
    } catch (error) {
      if ((error as { status?: number })?.status === 403) {
        // The gateway also answers 403 for a request it could not verify (for example a
        // skewed clock), so the computers are withheld for a later read, not forgotten.
        console.warn('[TeamEnrollment] Signed membership read denied (403); withholding roster', { teamId: team.teamId });
        invalidateCachedRoster();
        await pruneEnrollmentTeam(storage, team, [], 'membership_denied');
        return;
      }
      // Keep saved approvals on outages, but require a current roster for authorization.
      if (fresh === 'required') throw error;
      return fresh ? undefined : await approvedEnrollmentTeam(storage);
    }
  })();
  // A strict read deliberately fails closed on transport errors. Its result
  // cannot replace the approval used by ordinary reads during a brief outage.
  if (!fresh) reads.set(storage, { requestId: team.requestId, at: Date.now(), pending });
  else {
    const shared = freshReads.get(storage) ?? new Map<string, Promise<ApprovedEnrollmentTeam | undefined>>();
    freshReads.set(storage, shared.set(freshKey, pending));
    const settled = () => { if (shared.get(freshKey) === pending) shared.delete(freshKey); };
    pending.then(settled, settled);
  }
  return pending;
}
