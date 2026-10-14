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

/** One fresh policy snapshot per team for this catalog request; no permission TTL cache. */
export async function authorizedManagedDeviceIds(
  env: TeamAccessEnv, deviceIds: string[], viewerEmail: string
): Promise<Set<string>> {
  const allowed = new Set<string>();
  const groups = new Map<string, { team: NonNullable<ReturnType<typeof teamForDevice>>; ids: string[] }>();
  if (!viewerEmail.trim()) return allowed;
  for (const id of new Set(deviceIds.map(value => value.trim().toLowerCase()))) {
    const entry = MANAGED_DEVICE_REGISTRY_BY_ID.get(id);
    if (!entry) continue;
    if (entry.remoteAccess?.enabled === false || (entry.runtimeTarget === 'host' && !isManagedNativeWindowsRuntime(entry))) continue;
    const team = teamForDevice(id);
    if (!team) { if (isManagedDeviceViewerAuthorized(id, viewerEmail)) allowed.add(id); continue; }
    const key = JSON.stringify([team.companyId, team.teamId]);
    const group = groups.get(key) ?? { team, ids: [] };
    group.ids.push(id); groups.set(key, group);
  }
  await Promise.all([...groups.values()].map(async ({ team, ids }) => {
    for (let offset = 0; offset < ids.length; offset += 50) {
      const batch = ids.slice(offset, offset + 50);
      const result = await requestTeamPolicy<{ authorizedDeviceIds: string[] }>(env, team, {
        action: 'authorize_devices', email: viewerEmail, deviceIds: batch,
      });
      if (!Array.isArray(result.authorizedDeviceIds) || result.authorizedDeviceIds.some(id => !batch.includes(id)))
        throw new Error('Invalid team authorization response');
      for (const id of result.authorizedDeviceIds) allowed.add(id);
    }
  }));
  return allowed;
}
