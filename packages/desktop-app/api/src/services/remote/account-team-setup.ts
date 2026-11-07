import type { FileStorageManager } from '../core/file-storage-manager';
import type { SystemSettingsService } from '../system-settings-service';
import { listPackageReferences, resolveManagedWorkspacePrimaryEmployeeId } from '../workspace/workspace-service';

/** Shared by native CLI and the employee tool; account ownership is rechecked by /team/setup. */
export async function teamSetupOptions(storage: FileStorageManager) {
  const references = (await listPackageReferences(storage)).filter(reference => reference.enabled !== false);
  return { action: 'team_setup_options' as const, workspaces: references.map(reference => ({ id: reference.id, name: reference.displayName || reference.id })) };
}
export async function createAccountTeam(storage: FileStorageManager, settings: SystemSettingsService,
  input: { name: string; workspaceId?: string; teamId?: string; requestId: string },
  request: (body: Record<string, unknown>) => Promise<unknown>) {
  const config = await settings.getSettings();
  if (!config.remoteAccessDeviceId || !config.enableAnywhereAccess) throw Error('Enable Anywhere Access on the managing computer first.');
  const references = (await listPackageReferences(storage)).filter(reference => reference.enabled !== false && (!input.workspaceId || reference.id === input.workspaceId));
  if (references.length !== 1) throw Error('Select an installed workspace on the managing computer.');
  const workspaceId = references[0].id;
  const managerEmployeeId = await resolveManagedWorkspacePrimaryEmployeeId(storage, workspaceId);
  if (!managerEmployeeId) throw Error('The selected workspace needs a primary assistant.');
  return request({ teamName: input.name.trim(), workspaceId, managerEmployeeId,
    managerDeviceId: config.remoteAccessDeviceId, deviceIds: [config.remoteAccessDeviceId],
    requestId: input.requestId, ...(input.teamId ? { teamId: input.teamId } : {}) });
}
