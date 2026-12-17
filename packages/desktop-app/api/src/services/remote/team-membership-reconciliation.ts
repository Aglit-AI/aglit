import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import type { FileStorageManager } from '../core/file-storage-manager';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { approvedEnrollmentTeam, pruneEnrollmentTeam, restorableEnrollmentComputers, restoreEnrollmentComputers,
  type ApprovedEnrollmentTeam } from './team-enrollment-state';

// This signed read includes the gateway's live team and device authorization.
const TEAM_MEMBERSHIP_REQUEST_TIMEOUT_MS = 5_000;

const reads = new WeakMap<FileStorageManager, { requestId: string; at: number; pending: Promise<ApprovedEnrollmentTeam | undefined> }>();
/** Piggyback on actual use/reconnect, never poll. Server membership can only remove
 * keys approved locally; it cannot introduce keys, replace them, or erase client pins.
 */
export function reconcileTeamMembership(storage: FileStorageManager, deviceId: string,
  team: ApprovedEnrollmentTeam, fresh: boolean | 'required' = false): Promise<ApprovedEnrollmentTeam | undefined> {
  const last = reads.get(storage);
  if (!fresh && last?.requestId === team.requestId && Date.now() - last.at < 30000) return last.pending;
  const invalidateCachedRoster = () => {
    if (reads.get(storage)?.requestId === team.requestId) reads.delete(storage);
  };
  const pending = (async () => {
    try {
      const identity = await readRemoteDeviceIdentity(storage.userDataPath);
      const own = (computer: { deviceId: string; publicKey: string }) => computer.deviceId === deviceId && computer.publicKey === identity.publicKey;
      // A roster that withheld this computer itself may still recover through the read below.
      if (!team.computers.some(own) && !(await restorableEnrollmentComputers(storage, team)).some(own)) return;
      const result = await signedManagedDeviceRequest({ baseUrl: getPublicApiBaseUrl(),
        path: `/remote-access/api/teams/${encodeURIComponent(team.teamId)}/membership`, method: 'GET',
        deviceId, privateKey: identity.key.export({ type: 'pkcs8', format: 'pem' }).toString(), timeoutMs: TEAM_MEMBERSHIP_REQUEST_TIMEOUT_MS });
      if (Object.keys(result).join(',') !== 'deviceIds' || !Array.isArray(result.deviceIds) || result.deviceIds.length > 50 ||
        result.deviceIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(id)) ||
        new Set(result.deviceIds).size !== result.deviceIds.length) {
        if (fresh === 'required') throw new Error('Fresh team roster unavailable');
        return fresh ? undefined : await approvedEnrollmentTeam(storage);
      }
      if (!result.deviceIds.includes(deviceId)) {
        invalidateCachedRoster();
        return fresh ? undefined : await approvedEnrollmentTeam(storage);
      }
      const restored = await restoreEnrollmentComputers(storage, team, result.deviceIds);
      const reconciled = await pruneEnrollmentTeam(storage, restored ?? team, result.deviceIds);
      if (reconciled?.computers.length !== team.computers.length) invalidateCachedRoster();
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
  return pending;
}
