import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { requestPrivateDevice } from '../provider/remote-model-connection-client';
import { readEnrolledAccountDevices } from '../remote/personal-device-enrollment';
import { privateAccountDeviceChannel } from '../remote/private-account-device-channel';
import { prepareNativeRuntimeOperation, type PreparedNativeRuntimeOperation } from './native-runtime-operation';

// Routing metadata only. Every operation retains the signed/encrypted peer's
// live authorization boundary. Coalesce the account catalog across input and
// signaling requests instead of fetching it several times per pointer event.
const nativeRosters = new WeakMap<FileStorageManager, { scope: string; expiresAt: number;
  pending: ReturnType<typeof readEnrolledAccountDevices> }>();
async function nativeRoster(storage: FileStorageManager) {
  const owner = await currentModelOwner(storage);
  const scope = JSON.stringify([owner.ownerId, owner.sessionId, owner.email]);
  const held = nativeRosters.get(storage);
  if (held?.scope === scope && held.expiresAt > Date.now()) return held.pending;
  // Input and signaling need team membership and enrolled keys. Avoid waiting
  // for every computer's telemetry, sign-out state and relay presence here.
  const entry = {
    scope, expiresAt: Date.now() + 15000,
    pending: readEnrolledAccountDevices(storage, undefined, { view: 'enrollment' }),
  };
  nativeRosters.set(storage, entry);
  try { const devices = await entry.pending; entry.expiresAt = Date.now() + 15000; return devices; }
  catch (error) { if (nativeRosters.get(storage) === entry) nativeRosters.delete(storage); throw error; }
}

/** Native transport adapter to the same remote operation used by Console.
 * Native credentials remain in the original process; the peer independently
 * checks account/device, encrypted request, chat ownership and approvals. */
export async function requestNativeWorkspace(storage: FileStorageManager, input: unknown,
  requestOriginal: (operation: PreparedNativeRuntimeOperation) => Promise<Response>, signal?: AbortSignal): Promise<Response> {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).sort().join(',') !== 'operation,target_device_id') throw Error('Closed native workspace request required');
  const { target_device_id: target, operation } = input as Record<string, unknown>;
  const originalDevice = getLocalSessionDeviceId();
  if (typeof target !== 'string' || !target || target.length > 128)
    throw Error('Explicit computer required');
  const request = prepareNativeRuntimeOperation(operation, target);
  if (target === originalDevice) return requestOriginal(request);
  const originalOwner = await currentModelOwner(storage);
  // Only the account device list can time out here; label it so a slow Public API read is
  // not mistaken for the target computer being slow (both used to read inventory_timeout).
  const devices = await nativeRoster(storage).catch(error => {
    if (error instanceof Error && error.name === 'TimeoutError') throw Object.assign(Error('Account device list timed out'), { code: 'ACCOUNT_DEVICES_TIMEOUT' });
    throw error;
  });
  const peer = devices.find(device => device.deviceId === target);
  if (!peer || typeof peer.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(peer.publicKeyFingerprint))
    throw Error('Enrolled peer identity required');
  // The signed employee tool route requires the path and query employee to
  // agree. Derive both from the same validated operation, never a caller URL.
  const op = operation as { operationId: string; pathParams: Record<string,string> };
  const rpc = request.body as { _meta?: { cliOwnerChatRead?: boolean }; method?: string; params?: { name?: string;
    arguments?: { action?: string; employee_id?: string } } } | undefined;
  const args = rpc?.params?.arguments;
  const chatRead = op.operationId === 'executeAgentTool' && !request.stream &&
    rpc?._meta?.cliOwnerChatRead === true && rpc.method === 'tools/call' && rpc.params?.name === 'p1_chat' &&
    (args?.action === 'list' || args?.action === 'get');
  const employeeId = op.pathParams.employeeId;
  if (chatRead && (!employeeId || employeeId !== args?.employee_id || peer.owned !== true ||
      !peer.employeeTeam?.id || !devices.some(local => local.deviceId === originalDevice &&
        local.owned === true && local.employeeTeam?.id === peer.employeeTeam?.id)))
    throw Error('An enrolled employee on an owned team computer is required');
  return requestPrivateDevice({
    ...privateAccountDeviceChannel(storage, { device_id: target, identity_fingerprint: peer.publicKeyFingerprint },
      chatRead ? { employeeId } : undefined, undefined, devices),
    identity: async () => {
      const owner = await currentModelOwner(storage);
      if (owner.ownerId !== originalOwner.ownerId || owner.sessionId !== originalOwner.sessionId || owner.email !== originalOwner.email)
        throw Error('Original native account changed');
      return owner;
    },
    nativeRuntimeOperation: operation,
    assertDevice: async deviceId => {
      const current = (await nativeRoster(storage)).find(device => device.deviceId === deviceId);
      if (deviceId !== target || current?.publicKeyFingerprint !== peer.publicKeyFingerprint)
        throw Error('Native peer enrollment changed');
    },
  }, 'nativeRuntimeRequest', undefined, signal, undefined, { ownerChatRead: chatRead });
}
