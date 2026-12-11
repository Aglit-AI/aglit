import { randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import { APP_SCHEME } from '@aglit-ai/runtime-api/node/conversations/app-scheme';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readInstalledEmployeeIdentity } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveLocalAttentionOwner } from '../remote/notification-session-scope';
import { readEnrolledAccountDevices } from '../remote/personal-device-enrollment';
import { resumeVmsInterruptedByHost } from './control';

const STARTUP_DELAY_MS = 5_000;

/**
 * A VM's engine runs as a child of this Desktop. When the previous Desktop was
 * killed, crashed or the computer restarted while a VM ran, start that VM again
 * and tell the owner (and the team owner) which VM it was and why it stopped.
 */
export function resumeInterruptedVmsAfterStartup(storage: FileStorageManager): void {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  const timer = setTimeout(() => { void run(storage); }, STARTUP_DELAY_MS);
  timer.unref?.();
}

async function run(storage: FileStorageManager): Promise<void> {
  let resumed: Awaited<ReturnType<typeof resumeVmsInterruptedByHost>>;
  try {
    const identity = readInstalledEmployeeIdentity(storage.userDataPath);
    if (!identity || storage.userDataPath !== process.env.AGLIT_USER_DATA_PATH) return;
    resumed = await resumeVmsInterruptedByHost({
      employeeId: identity.employeeId,
      async assertCurrent() {
        const current = readInstalledEmployeeIdentity(storage.userDataPath);
        if (current?.employeeId !== identity.employeeId || current.deviceId !== identity.deviceId ||
            current.deviceIdentityFingerprint !== identity.deviceIdentityFingerprint)
          throw Error('The VM owner changed during startup recovery.');
      },
    });
  } catch (error) {
    console.warn('[ComputerResume] Interrupted VM check failed:', error instanceof Error ? error.message : 'unavailable');
    return;
  }
  if (!resumed.length) return;
  for (const { computer, result } of resumed)
    console.warn('[ComputerResume]', computer.id, result.ok ? 'restarted after its host Desktop exited' : 'restart failed: ' + result.reason);
  try {
    const deviceId = getLocalSessionDeviceId();
    const identity = readInstalledEmployeeIdentity(storage.userDataPath);
    const owner = deviceId ? (await resolveLocalAttentionOwner(storage, deviceId))?.trim().toLowerCase() : undefined;
    if (!deviceId || !identity || !owner) return;
    const devices = await readEnrolledAccountDevices(storage, undefined, { refreshOnce: true }).catch(() => []);
    const own = devices.find(device => device.deviceId === deviceId);
    const teamOwner = own?.employeeTeam?.ownerEmail?.trim().toLowerCase();
    const host = own?.deviceName?.replace(/\s+/g, ' ').trim().slice(0, 100) || 'this host';
    const recipients = [...new Set([owner, teamOwner].filter((email): email is string => Boolean(email)))];
    const { PushNotificationService } = await import('../remote/push-notification-service');
    const push = container.resolve(PushNotificationService);
    for (const { computer, result } of resumed) {
      const name = computer.name.replace(/\s+/g, ' ').trim().slice(0, 100) || 'A VM';
      const cause = 'The Aglit app on ' + host + ' exited (it was stopped, crashed or the computer restarted) while ' + name + ' was running, which stopped the VM.';
      const title = result.ok ? name + ' was restarted' : name + ' is stopped';
      const body = result.ok
        ? cause + ' Aglit started it again; it reconnects once ' + (process.platform === 'darwin' ? 'macOS' : 'Windows') + ' finishes booting.'
        : cause + ' Restarting it failed: ' + result.reason.slice(0, 200) + ' Start it from Computers on ' + host + '.';
      const data = {
        employeeId: identity.employeeId, deviceId, eventId: 'computer-resume:' + randomUUID(),
        createdAt: new Date().toISOString(), preferenceCategory: 'employeeHealth' as const, urgent: !result.ok,
        deepLink: APP_SCHEME + '://dashboard?' + new URLSearchParams({ deviceId }),
      };
      await push.sendToUser(null, { type: 'task_updated', title, body, actionable: false, data },
        { type: 'task_updated', title, body, ...data }, { recipientEmails: recipients });
    }
  } catch (error) {
    console.warn('[ComputerResume] Notification failed:', error instanceof Error ? error.message : 'unavailable');
  }
}
