import {
  readManagedDeviceIdentity,
  signedManagedDeviceRequest,
} from '@aglit-ai/crypto/managed-device-request';
import type { FileStorageManager } from '../core/file-storage-manager';
import { container } from 'tsyringe';
import { RemoteAccessService } from '../remote/remote-access-service';
import { createDesktopPublicApiClient } from '../../utils/public-api-client';

/** Caller supplies a verified login principal or provider-authenticated inbound sender. No stale allowlist fallback. */
export async function checkManagedTeamEmailAccess(
  storage: FileStorageManager,
  email: string
): Promise<boolean> {
  const deviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const identity = readManagedDeviceIdentity(storage.userDataPath, deviceId);
  const target = new URL(
    createDesktopPublicApiClient().resolveUrl('/companies/email-access', { email })
  );
  const policy = await signedManagedDeviceRequest({
    baseUrl: target.origin,
    path: target.pathname,
    method: 'POST',
    body: { email },
    deviceId: identity.deviceId,
    privateKey: identity.privateKey,
    timeoutMs: 10_000,
  });
  return policy.allowed === true;
}
