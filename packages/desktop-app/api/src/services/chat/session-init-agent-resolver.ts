import type { EmployeeManagementService } from '../agent/employee-management-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveManagedWorkspacePrimaryEmployeeId } from '../workspace/workspace-service';

/** Resolve the actual installed team primary; IDs do not authorize session creation. */
export async function resolveInitSessionEmployeeId(
  employeeManagementService: EmployeeManagementService, storageManager: FileStorageManager,
  explicitEmployeeId: string | null, workspaceId: string | null
): Promise<string | null> {
  const resolveInstalledEmployeeId = async (employeeId: string): Promise<string | null> => {
    const trimmedEmployeeId = employeeId.trim();
    if (!trimmedEmployeeId) {
      return null;
    }

    const directAgent = await employeeManagementService.getAgent(trimmedEmployeeId, {
      skipProviderHydration: true,
    });
    if (directAgent?.id) {
      return directAgent.id;
    }

    const allAgents = await employeeManagementService.getAllAgents(true);
    const importMatch = allAgents.find(candidate => {
      const importSourceEmployeeId =
        typeof (candidate as { importSource?: { employeeId?: unknown } }).importSource?.employeeId ===
          'string' &&
        (candidate as { importSource?: { employeeId?: string } }).importSource!.employeeId!.trim()
          .length > 0
          ? (candidate as { importSource?: { employeeId?: string } }).importSource!.employeeId!.trim()
          : null;
      return importSourceEmployeeId === trimmedEmployeeId;
    });

    return importMatch?.id ?? null;
  };

  const isPlaceholderInitEmployeeId = (employeeId: string): boolean => {
    const normalized = employeeId.trim().toLowerCase();
    return normalized === 'root-agent' || normalized === 'assistant';
  };

    const trimmedExplicitEmployeeId = explicitEmployeeId?.trim() || '';
    const shouldUseWorkspacePrimary =
      Boolean(workspaceId?.trim()) &&
      (!trimmedExplicitEmployeeId || isPlaceholderInitEmployeeId(trimmedExplicitEmployeeId));

    if (trimmedExplicitEmployeeId && !shouldUseWorkspacePrimary) {
      return (await resolveInstalledEmployeeId(trimmedExplicitEmployeeId)) ?? trimmedExplicitEmployeeId;
    }

    if (!workspaceId?.trim()) {
      return trimmedExplicitEmployeeId
        ? ((await resolveInstalledEmployeeId(trimmedExplicitEmployeeId)) ?? trimmedExplicitEmployeeId)
        : null;
    }

    const workspacePrimaryEmployeeId = await resolveManagedWorkspacePrimaryEmployeeId(
      storageManager,
      workspaceId
    );
    if (!workspacePrimaryEmployeeId?.trim()) {
      return null;
    }

    return (
      (await resolveInstalledEmployeeId(workspacePrimaryEmployeeId)) ?? workspacePrimaryEmployeeId.trim()
    );

}
