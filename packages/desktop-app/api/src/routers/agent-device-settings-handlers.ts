import { isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import type { RequestHandler } from 'express';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { attachAgentDevice, getAgentDeviceSettings, DeviceSettingsError } from '../services/devices/agent-device-settings';
import { getManagedWorkspaceDeviceAssignments } from '../services/workspace/workspace-service';
import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { container } from 'tsyringe';
import { SystemSettingsService } from '../services/system-settings-service';
import { FileStorageManager as StorageManager } from '../services/core/file-storage-manager';
import { resolveKeyBoundEmployeeScope } from '../services/devices/employee-device-scope';
import { customerPhoneScope } from '../services/devices/customer-phone-scope';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';

type DeviceSettingsScope = NonNullable<RemoteAccessRequest['authorizedDeviceSettingsScope']>;
const nativeScopes = new WeakMap<object, DeviceSettingsScope>();

/** Called only by the native IPC dispatcher after its OS/runtime admission. */
export async function admitNativeAgentDeviceSettings(req: Parameters<RequestHandler>[0]) {
  const storage = container.resolve<StorageManager>('StorageManager');
  const settings = container.resolve(SystemSettingsService);
  await settings.admitLocalExecution();
  const deviceId = getLocalSessionDeviceId();
  const employee = await resolveKeyBoundEmployeeScope(storage, deviceId);
  if (!employee) {
    const personal = await customerPhoneScope(storage, req.params.employeeId);
    if (!personal) throw Error('Original native device owner required');
    nativeScopes.set(req, Object.freeze({ ...personal.scope, assertCurrent: async () => {
      await settings.admitLocalExecution(); await personal.scope.assertCurrent();
    } }));
    return;
  }
  if (employee.employeeId !== req.params.employeeId) throw Error('Original native employee required');
  const binding = JSON.stringify(employee);
  nativeScopes.set(req, Object.freeze({ ...employee, primaryLaptopDeviceId: deviceId,
    assertCurrent: async () => {
      await settings.admitLocalExecution();
      if (getLocalSessionDeviceId() !== deviceId ||
          JSON.stringify(await resolveKeyBoundEmployeeScope(storage, deviceId)) !== binding)
        throw Error('Native employee ownership changed');
    },
  }));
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
  if (native && !native.workspaceId) {
    await native.assertCurrent();
    return (await customerPhoneScope(container.resolve<StorageManager>('StorageManager'), native.employeeId))?.scope;
  }
  if (!native?.workspaceId) return undefined;
  return { workspaceId: native.workspaceId, employeeId: native.employeeId,
    primaryLaptopDeviceId: native.deviceId, assertCurrent: native.assertCurrent };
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
        const assignments = local?.assignments ?? await getManagedWorkspaceDeviceAssignments(manager, scope.workspaceId);
        res.json(await getAgentDeviceSettings(manager, scope, assignments, local?.registry));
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
        res.json(await attachAgentDevice(manager, scope,
          local?.loadAssignments ?? (() => getManagedWorkspaceDeviceAssignments(manager, scope.workspaceId)), req.body, local?.registry));
      } catch (error) { res.status(error instanceof DeviceSettingsError ? error.status : 503)
        .json({ error: error instanceof Error ? error.message : 'Phone attachment failed' }); }
    },
  };
}
