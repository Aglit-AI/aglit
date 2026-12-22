import { container } from 'tsyringe';
import { desktopTeamExtension } from '../../edition';
import type { FileStorageManager } from '../core/file-storage-manager';
import { personalDeviceEnrollmentTeam } from './personal-device-enrollment';
import type { RemoteAccessService } from './remote-access-service';
import { RemoteSessionService } from './remote-session-service';
import { approvedEnrollmentTeam } from './team-enrollment-state';

/** One signed read answers for every live stream on this computer. */
const MIN_INTERVAL_MS = 10_000;
let lastStartedAt = 0;

/**
 * A live desktop stream renews its own signaling lease without any request from the
 * viewer, so no admission check ever runs for it again. Before each renewal for another
 * person's stream, apply the team's signed removal list. A removed account is revoked
 * through the existing cutoff, which ends its sessions, open responses and live streams.
 * A failed read changes nothing: it never ends or restores access.
 */
export async function recheckLiveViewerTeamRemoval(viewerEmail: string | undefined): Promise<void> {
  const viewer = viewerEmail?.trim().toLowerCase();
  const extension = desktopTeamExtension();
  const now = Date.now();
  if (!viewer || !extension || now - lastStartedAt < MIN_INTERVAL_MS) return;
  const previousStartedAt = lastStartedAt;
  lastStartedAt = now;
  let deviceId = '';
  let teamId = '';
  try {
    const storage = container.resolve<FileStorageManager>('StorageManager');
    deviceId = await container.resolve<RemoteAccessService>('RemoteAccessService').getRegisteredDeviceId();
    const team = deviceId
      ? await approvedEnrollmentTeam(storage) ?? await personalDeviceEnrollmentTeam(storage, deviceId) : null;
    const owner = team?.account?.trim().toLowerCase();
    // This computer's own account is never removed through its team roster.
    if (!team?.teamId || !owner || owner === viewer) {
      // No read was made, so the owner's own stream must not use up another viewer's turn.
      if (lastStartedAt === now) lastStartedAt = previousStartedAt;
      return;
    }
    teamId = team.teamId;
    const revoked = await extension.reconcileRemovedTeamMembers(storage, deviceId,
      container.resolve(RemoteSessionService), team);
    // The accounts are named in this computer's client-key audit journal.
    if (revoked > 0) console.warn('[TeamRemoval] live_stream_recheck_revoked', {
      at: Date.now(), deviceId, teamId, accounts: revoked });
  } catch (error) {
    console.warn('[TeamRemoval] live_stream_recheck_failed', { at: Date.now(), deviceId, teamId,
      reason: (error instanceof Error ? error.message : String(error)).slice(0, 200) });
  }
}
