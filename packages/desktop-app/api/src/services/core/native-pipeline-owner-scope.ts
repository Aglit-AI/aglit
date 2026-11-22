import { createHash, createPublicKey } from 'node:crypto';
import type { FileStorageManager } from './file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { createDesktopPublicApiClient, createBearerAuthHeaders } from '../../utils/public-api-client';
import { getAppBaseUrl } from '../../config/remote-config';

/** Public enrollment keys are usable only together with authenticated personal
 * membership. Team visibility and caller-supplied keys never establish ownership. */
export function ownerPipelineKeys(membership: any, catalog: any, email: string, deviceIds: string[]) {
  if (!Array.isArray(membership?.devices) || membership.devices.length > 256 ||
      !Array.isArray(catalog?.devices) || catalog.devices.length > 256 || catalog.authenticatedEmail !== email)
    throw Error('Native pipeline owner inventory denied');
  const keys = new Map<string, string>();
  for (const deviceId of deviceIds) {
    const members = membership.devices.filter((row: any) => row.deviceId === deviceId);
    const enrolled = catalog.devices.filter((row: any) => row.deviceId === deviceId);
    if (members.length !== 1 || members[0].registrationType !== 'personal' || members[0].enabled !== true ||
        members[0].shared || members[0].localOnly || enrolled.length !== 1 || enrolled[0].enabled !== true ||
        typeof enrolled[0].identityPublicKey !== 'string' || enrolled[0].identityPublicKey.length > 8192)
      throw Error('Native pipeline personal endpoint unavailable');
    const key = createPublicKey(enrolled[0].identityPublicKey);
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
        createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex') !== enrolled[0].identityFingerprint)
      throw Error('Native pipeline enrolled fingerprint denied');
    keys.set(deviceId, enrolled[0].identityPublicKey);
  }
  return keys;
}
export class NativePipelineOwnerInventoryUnavailable extends Error {
  constructor() {
    super('Waiting for the enrolled Pipeline owner inventory');
  }
}
async function boundedJson(response: globalThis.Response) {
  if (!response.ok || !response.body) throw Error('Native pipeline owner inventory unavailable');
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const item = await reader.read(); if (item.done) break;
    size += item.value.byteLength; if (size > 4 * 1024 * 1024) throw Error('Native pipeline inventory exceeds bound'); chunks.push(item.value);
  } } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
let sharedOwnerInventory: { key: string; promise: Promise<[any, any]> } | null = null;
export async function resolveOwnerPipelineEndpoints(storage: FileStorageManager, deviceIds: string[]) {
  if (!process.argv.includes('--computer-use') || process.env.AGLIT_MANAGED_DEVICE === '1' || process.env.AGLIT_LOCAL_GUEST === '1')
    throw Error('Native pipeline owner scope requires personal Computer Use');
  const owner = await currentModelOwner(storage), client = createDesktopPublicApiClient();
  const request = async (url: string) => {
    try {
      // The Staging relay can spend more than five seconds establishing TLS.
      const response = await fetch(url, {
        headers: createBearerAuthHeaders(owner.token), redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        await response.body?.cancel().catch(() => undefined);
        throw new NativePipelineOwnerInventoryUnavailable();
      }
      return await boundedJson(response);
    } catch (error) {
      const failure = error as { name?: string; cause?: { code?: string } } | null;
      if (failure?.name === 'TimeoutError' ||
          ['EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']
            .includes(failure?.cause?.code ?? '')) {
        throw new NativePipelineOwnerInventoryUnavailable();
      }
      throw error;
    }
  };
  // Every sealed pipeline request (authorizations, admissions, receipts, logs) resolves
  // this inventory. Concurrent requests for the same owner session share one in-flight
  // pair of reads; nothing is kept after it settles, so the next request reads again.
  const inventoryKey = JSON.stringify([owner.ownerId, owner.email, owner.sessionId]);
  if (sharedOwnerInventory?.key !== inventoryKey) {
    const promise = Promise.all([
      request(client.resolveUrl('/users/me/devices', {})),
      request(new URL('/users/me/remote-pipeline-devices', getAppBaseUrl()).toString()),
    ]).finally(() => { if (sharedOwnerInventory?.promise === promise) sharedOwnerInventory = null; });
    sharedOwnerInventory = { key: inventoryKey, promise };
  }
  const [membership, catalog] = await sharedOwnerInventory.promise;
  const keys = ownerPipelineKeys(membership, catalog, owner.email, deviceIds);
  const current = await currentModelOwner(storage);
  if (current.ownerId !== owner.ownerId || current.email !== owner.email || current.sessionId !== owner.sessionId)
    throw Error('Native pipeline owner account changed');
  // Runner selection uses this same authenticated inventory; shared/team-only
  // devices never become automatic execution targets.
  const devices: {deviceId:string;platform:string}[] = catalog.devices.filter((row: any) => {
    const matches = membership.devices.filter((member: any) => member.deviceId === row.deviceId);
    return matches.length === 1 && matches[0].registrationType === 'personal' && matches[0].enabled === true &&
      !matches[0].shared && !matches[0].localOnly && row.enabled === true;
  }).map((row: any) => ({ deviceId: String(row.deviceId), platform: String(row.platform) }));
  return { ownerId: owner.ownerId, email: owner.email, keys, devices };
}
export const ownerPipelineEmployeeId = (deviceId: string) => 'pipeline-device:' + deviceId;
