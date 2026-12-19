import { createPublicKey } from 'node:crypto';
import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentEnrollmentTeam } from './team-enrollment-trust';
import { readRemoteDeviceIdentity } from './remote-device-identity';

/** Reuse the installed team's signed channel. Never take an enabled flag from tool arguments. */
async function teamAutopilot(storage: FileStorageManager, employeeId: string,
  change?: { teamId: string; requestId: string }): Promise<boolean> {
  const deviceId = getLocalSessionDeviceId();
  // Resolve the same trusted roster used by the rest of Computer Use. An
  // account-owned computer can be enrolled without a local pairing proposal.
  const team = await currentEnrollmentTeam(storage, deviceId);
  if (!team || !/^(?!\.{1,2}$)[A-Za-z0-9._:-]{1,128}$/.test(team.teamId) ||
      (change && team.teamId !== change.teamId)) throw Error('Current enrolled team required');
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const member = team.computers.find(c => c.deviceId === deviceId);
  if (!member || createPublicKey(member.publicKey).export({type: 'spki', format: 'der'}).toString('base64') !== identity.publicKey)
    throw Error('Current enrolled computer required');
  const result = await signedManagedDeviceRequest({
    baseUrl: getPublicApiBaseUrl(), path: `/remote-access/api/teams/${team.teamId}/autopilot`,
    deviceId, privateKey: identity.key.export({ type: 'pkcs8', format: 'pem' }).toString(),
    ...(change ? { method: 'POST', body: { requestId: change.requestId } } : { method: 'GET' }),
    timeoutMs: change ? 5000 : 2500,
  });
  const current = await currentEnrollmentTeam(storage, deviceId);
  if (deviceId !== getLocalSessionDeviceId() || current?.teamId !== team.teamId || current.account !== team.account ||
      !current.computers.some(c => c.deviceId === deviceId && c.publicKey === member.publicKey) ||
      result.deviceId !== deviceId || result.employeeId !== employeeId || result.teamId !== team.teamId ||
      typeof result.enabled !== 'boolean') throw Error('Could not verify team Autopilot on this computer');
  return result.enabled;
}

export function applyTeamAutopilot(storage: FileStorageManager, employeeId: string, teamId: string, requestId: string) {
  return teamAutopilot(storage, employeeId, { teamId, requestId });
}

// Only a call that would otherwise stop for a decision pays for a live policy read.
// No positive cache. Changes, removal and network failures take effect at the next decision.
export async function teamApprovesTools(storage: FileStorageManager, employeeId: string): Promise<boolean> {
  return teamAutopilot(storage, employeeId).catch(() => false);
}
