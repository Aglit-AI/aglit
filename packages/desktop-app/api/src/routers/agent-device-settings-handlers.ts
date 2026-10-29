import type { RequestHandler } from 'express';
import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { attachAgentDevice, getAgentDeviceSettings, setAgentPhoneAccess, DeviceSettingsError } from '../services/devices/agent-device-settings';
import { getManagedWorkspaceDeviceAssignments } from '../services/workspace/workspace-service';
import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { container } from 'tsyringe';
import { SystemSettingsService } from '../services/system-settings-service';
import { FileStorageManager as StorageManager } from '../services/core/file-storage-manager';
import { resolveKeyBoundEmployeeScope } from '../services/devices/employee-device-scope';
import { customerPhoneScope } from '../services/devices/customer-phone-scope';
import { getLocalSessionDeviceId } from '../services/chat/session-config-utils';
import { RemoteDesktopWebRtcService } from '../services/core/desktop/remote-desktop-webrtc-service';
import { managedRuntimeCatalog } from '../services/core/managed-runtime-data';

type DeviceSettingsScope = NonNullable<RemoteAccessRequest['authorizedDeviceSettingsScope']>;
const nativeScopes = new WeakMap<object, DeviceSettingsScope>();

/** Called only by the native IPC dispatcher after its OS/runtime admission. */
export async function admitNativeAgentDeviceSettings(req: Parameters<RequestHandler>[0]) {
  const storage = container.resolve<StorageManager>('StorageManager');
  const settings = container.resolve(SystemSettingsService);
  await settings.admitLocalExecution();
  const deviceId = getLocalSessionDeviceId();
  const employee = await resolveKeyBoundEmployeeScope(storage, deviceId);
  if (!employee || employee.agentId !== req.params.agentId) throw Error('Original native employee required');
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
  const ipc = nativeScopes.get(req);
  if (ipc) return ipc;
  const native = customerGuestConsoleReceipt(req);
  if (native && !native.workspaceId) {
    await native.assertCurrent();
    return (await customerPhoneScope(container.resolve<StorageManager>('StorageManager'), native.agentId))?.scope;
  }
  if (!native?.workspaceId) return undefined;
  return { workspaceId: native.workspaceId, agentId: native.agentId,
    primaryLaptopDeviceId: native.deviceId, assertCurrent: native.assertCurrent };
}

/** Authority is minted by consolidated middleware, including for local callers. */
export function createAgentDeviceSettingsHandlers(storage: () => FileStorageManager): {
  get: RequestHandler; attach: RequestHandler; setAccess: RequestHandler;
} {
  return {
    get: async (req, res) => {
      const scope = await deviceSettingsScope(req);
      if (!scope || scope.agentId !== req.params.agentId) {
        res.status(403).json({ error: 'Authenticated device owner required' }); return;
      }
      try {
        const manager = storage();
        const local = await customerPhoneScope(manager, scope.agentId);
        const assignments = local?.assignments ?? await getManagedWorkspaceDeviceAssignments(manager, scope.workspaceId);
        res.json(await getAgentDeviceSettings(manager, scope, assignments, local?.registry));
      } catch (error) { res.status(503).json({ error: error instanceof Error ? error.message : 'Phone bridge unavailable' }); }
    },
    attach: async (req, res) => {
      const scope = await deviceSettingsScope(req);
      if (!scope || scope.agentId !== req.params.agentId) {
        res.status(403).json({ error: 'Authenticated device owner required' }); return;
      }
      try {
        const manager = storage();
        const local = await customerPhoneScope(manager, scope.agentId);
        res.json(await attachAgentDevice(manager, scope,
          local?.loadAssignments ?? (() => getManagedWorkspaceDeviceAssignments(manager, scope.workspaceId)), req.body, local?.registry));
      } catch (error) { res.status(error instanceof DeviceSettingsError ? error.status : 503)
        .json({ error: error instanceof Error ? error.message : 'Phone attachment failed' }); }
    },
    setAccess: async (req, res) => {
      const scope = await deviceSettingsScope(req);
      if (!scope || scope.agentId !== req.params.agentId) {
        res.status(403).json({ error: 'Authenticated device owner required' }); return;
      }
      try {
        const manager = storage();
        const local = await customerPhoneScope(manager, scope.agentId);
        const result = await setAgentPhoneAccess(manager, scope,
          local?.loadAssignments ?? (() => getManagedWorkspaceDeviceAssignments(manager, scope.workspaceId)), req.body, local?.registry);
        if (!result.enabled) {
          const registry = normalizeRegisteredDeviceCatalog(local?.registry ?? managedRuntimeCatalog);
          const phoneIds = registry.devices.filter(entry => ['ios', 'android'].includes(entry.descriptor.platform ?? ''))
            .map(entry => entry.descriptor.deviceId);
          container.resolve(RemoteDesktopWebRtcService).revokePhoneSessions(scope, phoneIds);
        }
        res.json(result);
      } catch (error) { res.status(error instanceof DeviceSettingsError ? error.status : 503)
        .json({ error: error instanceof Error ? error.message : 'Phone access settings unavailable' }); }
    },
  };
}
