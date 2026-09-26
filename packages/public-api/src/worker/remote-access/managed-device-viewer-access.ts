import {
  isAllowedEmailForPatterns,
  normalizeRemoteAccessAllowedEmailPatterns,
} from './email-access-policy';
import managedDeviceRegistryRaw from '../managed-device-registry.json';
import {
  normalizeManagedDeviceRegistry,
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
  if (entry.remoteAccess?.enabled === false || entry.runtimeTarget === 'host') return false;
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
