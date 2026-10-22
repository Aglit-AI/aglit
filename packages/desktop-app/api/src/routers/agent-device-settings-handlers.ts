import type { RequestHandler } from 'express';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { attachAgentDevice, getAgentDeviceSettings, DeviceSettingsError } from '../services/devices/agent-device-settings';
import { getManagedWorkspaceDeviceAssignments } from '../services/workspace/workspace-service';

/** Authority is minted by consolidated middleware, including for local callers. */
export function createAgentDeviceSettingsHandlers(storage: () => FileStorageManager): {
  get: RequestHandler; attach: RequestHandler;
} {
  return {
    get: async (req, res) => {
      const scope = (req as RemoteAccessRequest).authorizedDeviceSettingsScope;
      if (!scope || scope.agentId !== req.params.agentId) {
        res.status(403).json({ error: 'Authenticated device owner required' }); return;
      }
      try {
        const manager = storage();
        const assignments = await getManagedWorkspaceDeviceAssignments(manager, scope.workspaceId);
        res.json(await getAgentDeviceSettings(manager, scope, assignments));
      } catch (error) { res.status(503).json({ error: error instanceof Error ? error.message : 'Phone bridge unavailable' }); }
    },
    attach: async (req, res) => {
      const scope = (req as RemoteAccessRequest).authorizedDeviceSettingsScope;
      if (!scope || scope.agentId !== req.params.agentId) {
        res.status(403).json({ error: 'Authenticated device owner required' }); return;
      }
      try {
        const manager = storage();
        res.json(await attachAgentDevice(manager, scope,
          () => getManagedWorkspaceDeviceAssignments(manager, scope.workspaceId), req.body));
      } catch (error) { res.status(error instanceof DeviceSettingsError ? error.status : 503)
        .json({ error: error instanceof Error ? error.message : 'Phone attachment failed' }); }
    },
  };
}
