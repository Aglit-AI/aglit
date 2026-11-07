import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentEnrollmentTeam } from './team-enrollment-trust';

/** Only the reconciled approved team or current account enrollment selects a team. */
export async function getConfiguredTeamId(storage: FileStorageManager): Promise<string | undefined> {
  const deviceId = getLocalSessionDeviceId();
  const team = await currentEnrollmentTeam(storage, deviceId);
  if (getLocalSessionDeviceId() !== deviceId) throw Error('Original team device changed');
  return team?.teamId;
}
export async function requireConfiguredTeamId(storage: FileStorageManager): Promise<string> {
  const teamId = await getConfiguredTeamId(storage);
  if (!teamId) throw Error('Current enrolled team unavailable');
  return teamId;
}
