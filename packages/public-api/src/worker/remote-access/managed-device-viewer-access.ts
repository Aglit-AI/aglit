import {
  isAllowedEmailForPatterns,
  normalizeRemoteAccessAllowedEmailPatterns,
} from './email-access-policy';
import { teamForDevice } from '../team-access-catalog';
import { requestTeamPolicy, type TeamAccessEnv } from '../team-access-state';
import managedDeviceRegistryRaw from '../managed-device-registry.json';
import {
  normalizeManagedDeviceRegistry,
  isManagedNativeWindowsRuntime,
  type ManagedDeviceRegistryEntry,
} from '../managed-device-registry-types';

const MANAGED_DEVICE_REGISTRY_BY_ID = new Map<string, ManagedDeviceRegistryEntry>(
  normalizeManagedDeviceRegistry(managedDeviceRegistryRaw)
    .filter(entry => typeof entry.deviceId === 'string' && entry.deviceId.trim().length > 0)
    .map(entry => [entry.deviceId!.trim().toLowerCase(), entry])
);

/** Same allowlist for the employee list and the desktop stream. */
export const isManagedDeviceViewerAuthorized = (
  deviceId: string,
  viewerEmail: string | null | undefined
): boolean => {
  const entry = MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId.trim().toLowerCase());
  if (!entry) return true;
  if (entry.remoteAccess?.enabled === false || (entry.runtimeTarget === 'host' && !isManagedNativeWindowsRuntime(entry))) return false;
  const email = viewerEmail?.trim().toLowerCase();
  if (!email) return false;
  return (
    email === entry.remoteAccess?.ownerEmail?.trim().toLowerCase() ||
    email === entry.remoteAccess?.registeredByEmail?.trim().toLowerCase() ||
    isAllowedEmailForPatterns(
      email,
      normalizeRemoteAccessAllowedEmailPatterns(entry.remoteAccessAllowedEmailPatterns)
    )
  );
};

/** Effective team policy is checked before list metadata, tunnel resolution and scoped dispatch. */
export async function isManagedDeviceViewerAuthorizedWithTeamAccess(
  env: TeamAccessEnv, deviceId: string, viewerEmail: string | null | undefined
): Promise<boolean> {
  const entry = MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId.trim().toLowerCase());
  if (!entry) return true; // Ordinary ownership middleware remains authoritative for unmanaged devices.
  if (entry.remoteAccess?.enabled === false || (entry.runtimeTarget === 'host' && !isManagedNativeWindowsRuntime(entry)) || !viewerEmail) return false;
  const team = teamForDevice(deviceId.trim().toLowerCase());
  if (!team) return isManagedDeviceViewerAuthorized(deviceId, viewerEmail);
  // Missing binding is a deployment error, never permission to use a stale allowlist.
  const result = await requestTeamPolicy<{ authorized: boolean }>(env, team, {
    action: 'authorize', email: viewerEmail, deviceId: deviceId.trim().toLowerCase(),
  });
  return result.authorized === true;
}
