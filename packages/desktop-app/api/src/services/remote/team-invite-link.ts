import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readRemoteDeviceIdentity } from './remote-device-identity';

type Policy = components['schemas']['TeamInviteLinkPolicy'];
const ledger = 'security/team-security';
const writes = new WeakMap<FileStorageManager, Promise<void>>();

/** The signed registry response is mirrored locally. Local copies never grant membership. */
export async function syncTeamInviteLink(storage: FileStorageManager, deviceId: string, teamId: string, requestId?: string): Promise<Policy> {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(teamId) || teamId === '.' || teamId === '..')
    throw Error('Invalid team identifier');
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const result = await signedManagedDeviceRequest({
    baseUrl: getPublicApiBaseUrl(),
    path: `/remote-access/api/teams/${teamId}/invite-link`,
    deviceId, privateKey: identity.key.export({ type: 'pkcs8', format: 'pem' }).toString(),
    ...(requestId ? { method: 'POST', body: { requestId } } : { method: 'GET' }),
    timeoutMs: 5000,
  });
  const { enabled, patterns, revision } = result;
  if (typeof enabled !== 'boolean' || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 ||
      !Array.isArray(patterns) || patterns.length > 250 ||
      patterns.some(pattern => typeof pattern !== 'string' || !pattern.length || pattern.length > 254) ||
      (enabled && !patterns.length)) throw Error('Invalid team invite-link response');
  const value = { enabled, patterns, revision } satisfies Policy;
  const key = `invite-link:${teamId}`;
  const write = (writes.get(storage) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const previous = await storage.get<Policy>(ledger, key);
    if (!previous || value.revision > previous.revision) await storage.put(ledger, key, value);
  });
  writes.set(storage, write);
  await write;
  return value;
}
