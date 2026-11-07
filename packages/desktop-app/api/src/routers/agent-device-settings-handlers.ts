import { isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import type { RequestHandler } from 'express';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { attachAgentDevice, getAgentDeviceSettings, DeviceSettingsError } from '../services/devices/agent-device-settings';
import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { container } from 'tsyringe';
import { SystemSettingsService } from '../services/system-settings-service';
import { FileStorageManager as StorageManager } from '../services/core/file-storage-manager';
import { customerPhoneScope } from '../services/devices/customer-phone-scope';

type DeviceSettingsScope = NonNullable<RemoteAccessRequest['authorizedDeviceSettingsScope']>;
const nativeScopes = new WeakMap<object, DeviceSettingsScope>();

/** Called only by the native IPC dispatcher after its OS/runtime admission. */
export async function admitNativeAgentDeviceSettings(req: Parameters<RequestHandler>[0]) {
  const storage = container.resolve<StorageManager>('StorageManager');
  const settings = container.resolve(SystemSettingsService);
  await settings.admitLocalExecution();
  const personal = await customerPhoneScope(storage, req.params.employeeId);
  if (!personal) throw Error('Original native device owner required');
  nativeScopes.set(req, Object.freeze({ ...personal.scope, assertCurrent: async () => {
    await settings.admitLocalExecution(); await personal.scope.assertCurrent();
  } }));
}

async function deviceSettingsScope(req: Parameters<RequestHandler>[0]) {
  const remote = (req as RemoteAccessRequest).authorizedDeviceSettingsScope;
  if (remote) return remote;
  const personal = (req as RemoteAccessRequest).authorizedAgentSettingsScope;
  if (personal) {
    await personal.assertCurrent();
    const local = await customerPhoneScope(container.resolve<StorageManager>('StorageManager'), personal.employeeId);
    if (!local || local.scope.primaryLaptopDeviceId !== personal.primaryLaptopDeviceId) return undefined;
    return { ...local.scope, assertCurrent: async () => {
      await personal.assertCurrent(); await local.scope.assertCurrent();
    } };
  }
  const manager = container.resolve<StorageManager>('StorageManager');
  if (isAuthenticatedLocalSdkRequest(req)) {
    // Source SDK authority alone is insufficient: require the same mounted,
    // signed-in native owner capability as the private tunnel.
    try {
      return (await customerPhoneScope(manager, req.params.employeeId))?.scope;
    } catch (error) {
      if ((error as { status?: number })?.status === 403) return undefined;
      throw error;
    }
  }
  const ipc = nativeScopes.get(req);
  if (ipc) return ipc;
  const native = customerGuestConsoleReceipt(req);
  if (!native) return undefined;
  await native.assertCurrent();
  const local = await customerPhoneScope(manager, native.employeeId);
  if (!local || local.scope.primaryLaptopDeviceId !== native.deviceId ||
      native.attachmentOwnerKey && native.attachmentOwnerKey !== local.scope.attachmentOwnerKey) return undefined;
  return { ...local.scope, assertCurrent: async () => {
    await native.assertCurrent(); await local.scope.assertCurrent();
  } };
}

/** Authority is minted by consolidated middleware, including for local callers. */
type AsyncRequestHandler = (req: Parameters<RequestHandler>[0], res: Parameters<RequestHandler>[1]) => Promise<void>;

export function createAgentDeviceSettingsHandlers(storage: () => FileStorageManager): {
  get: AsyncRequestHandler; attach: AsyncRequestHandler;
} {
  return {
    get: async (req, res) => {
      const scope = await deviceSettingsScope(req);
      if (!scope || scope.employeeId !== req.params.employeeId) {
        res.status(403).json({ error: 'Authenticated device owner required' }); return;
      }
      try {
        const manager = storage();
        const local = await customerPhoneScope(manager, scope.employeeId);
        if (!local || local.scope.attachmentOwnerKey !== scope.attachmentOwnerKey ||
            local.scope.primaryLaptopDeviceId !== scope.primaryLaptopDeviceId)
          throw new DeviceSettingsError('Original device owner required', 409);
        res.json(await getAgentDeviceSettings(manager, scope, local.assignments, local.registry));
      } catch (error) { res.status(503).json({ error: error instanceof Error ? error.message : 'Phone bridge unavailable' }); }
    },
    attach: async (req, res) => {
      const scope = await deviceSettingsScope(req);
      if (!scope || scope.employeeId !== req.params.employeeId) {
        res.status(403).json({ error: 'Authenticated device owner required' }); return;
      }
      try {
        const manager = storage();
        const local = await customerPhoneScope(manager, scope.employeeId);
        if (!local || local.scope.attachmentOwnerKey !== scope.attachmentOwnerKey ||
            local.scope.primaryLaptopDeviceId !== scope.primaryLaptopDeviceId)
          throw new DeviceSettingsError('Original device owner required', 409);
        res.json(await attachAgentDevice(manager, scope, local.loadAssignments, req.body, local.registry));
      } catch (error) { res.status(error instanceof DeviceSettingsError ? error.status : 503)
        .json({ error: error instanceof Error ? error.message : 'Phone attachment failed' }); }
    },
  };
}
