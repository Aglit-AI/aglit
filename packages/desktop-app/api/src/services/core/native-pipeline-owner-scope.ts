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
// Native Pipeline authorizations, admissions, receipts and logs, and the
// target's channel check, each re-read both inventories (about four Public API
// reads per observation of every active native step, ~260 requests/min on
// Staging). Overlapping reads for the same owner session share one result, and
// a completed result is reused for 5 s, the roster window accepted by Allen on
// 2026-11-23: a removed or disabled computer may stay eligible that long.
// Failures are never reused. The target still verifies both device keys.
const OWNER_INVENTORY_REUSE_MS = 5_000;
type SharedOwnerInventory = { scope: string; expiresAt: number; value: Promise<[any, any]> };
let sharedOwnerInventory: SharedOwnerInventory | undefined;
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
  const membershipUrl = client.resolveUrl('/users/me/devices', {});
  const catalogUrl = new URL('/users/me/remote-pipeline-devices', getAppBaseUrl()).toString();
  const scope = JSON.stringify([owner.ownerId, owner.sessionId, owner.email, membershipUrl, catalogUrl]);
  const read = (fresh: boolean) => {
    const current = sharedOwnerInventory;
    if (current?.scope === scope && current.expiresAt > Date.now() &&
        !(fresh && current.expiresAt !== Number.POSITIVE_INFINITY))
      return { value: current.value, reused: current.expiresAt !== Number.POSITIVE_INFINITY };
    const value = Promise.all([request(membershipUrl), request(catalogUrl)]) as Promise<[any, any]>;
    const admitted: SharedOwnerInventory = { scope, expiresAt: Number.POSITIVE_INFINITY, value };
    sharedOwnerInventory = admitted;
    // Reuse starts when both reads complete; a failed read leaves at once.
    value.then(() => { admitted.expiresAt = Date.now() + OWNER_INVENTORY_REUSE_MS; },
      () => { if (sharedOwnerInventory === admitted) sharedOwnerInventory = undefined; });
    return { value, reused: false };
  };
  const first = read(false);
  let [membership, catalog] = await first.value;
  let keys: Map<string, string>;
  try {
    keys = ownerPipelineKeys(membership, catalog, owner.email, deviceIds);
  } catch (error) {
    // A device enrolled or re-keyed within the reuse window must not be denied
    // from a reused inventory: check a fresh read before refusing.
    if (!first.reused) throw error;
    [membership, catalog] = await read(true).value;
    keys = ownerPipelineKeys(membership, catalog, owner.email, deviceIds);
  }
  const current = await currentModelOwner(storage);
  if (current.ownerId !== owner.ownerId || current.email !== owner.email || current.sessionId !== owner.sessionId)
    throw Error('Native pipeline owner account changed');
  // Runner selection uses this same authenticated inventory; shared/team-only
  // devices never become automatic execution targets.
  const devices: {deviceId:string;platform:string;employeeId?:string}[] = [];
  const seenDevices = new Set<string>();
  for (const row of catalog.devices) {
    const matches = membership.devices.filter((member: any) => member.deviceId === row.deviceId);
    if (matches.length > 1) throw Error('Duplicate native pipeline owner device');
    if (matches.length !== 1 || matches[0].registrationType !== 'personal' || matches[0].enabled !== true ||
        matches[0].shared || matches[0].localOnly || row.enabled !== true) continue;
    if (typeof row.deviceId !== 'string' || !row.deviceId || typeof row.platform !== 'string' || !row.platform ||
        seenDevices.has(row.deviceId)) throw Error('Invalid native pipeline owner device');
    const employeeId = matches[0].employeeId;
    if (employeeId !== undefined && (typeof employeeId !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(employeeId)))
      throw Error('Invalid enrolled pipeline employee');
    seenDevices.add(row.deviceId);
    devices.push({deviceId:row.deviceId,platform:row.platform,...(employeeId === undefined ? {} : {employeeId})});
  }
  return { ownerId: owner.ownerId, email: owner.email, keys, devices };
}
export const ownerPipelineEmployeeId = (deviceId: string) => 'pipeline-device:' + deviceId;
