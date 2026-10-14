import type { AgentManagementService } from '../agent/agent-management-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveManagedWorkspacePrimaryAgentId } from '../workspace/workspace-service';

/** Resolve the actual installed team primary; IDs do not authorize session creation. */
export async function resolveInitSessionAgentId(
  agentManagementService: AgentManagementService, storageManager: FileStorageManager,
  explicitAgentId: string | null, workspaceId: string | null
): Promise<string | null> {
  const resolveInstalledAgentId = async (agentId: string): Promise<string | null> => {
    const trimmedAgentId = agentId.trim();
    if (!trimmedAgentId) {
      return null;
    }

    const directAgent = await agentManagementService.getAgent(trimmedAgentId, {
      skipProviderHydration: true,
    });
    if (directAgent?.id) {
      return directAgent.id;
    }

    const allAgents = await agentManagementService.getAllAgents(true);
    const importMatch = allAgents.find(candidate => {
      const importSourceAgentId =
        typeof (candidate as { importSource?: { agentId?: unknown } }).importSource?.agentId ===
          'string' &&
        (candidate as { importSource?: { agentId?: string } }).importSource!.agentId!.trim()
          .length > 0
          ? (candidate as { importSource?: { agentId?: string } }).importSource!.agentId!.trim()
          : null;
      return importSourceAgentId === trimmedAgentId;
    });

    return importMatch?.id ?? null;
  };

  const isPlaceholderInitAgentId = (agentId: string): boolean => {
    const normalized = agentId.trim().toLowerCase();
    return normalized === 'root-agent' || normalized === 'assistant';
  };

    const trimmedExplicitAgentId = explicitAgentId?.trim() || '';
    const shouldUseWorkspacePrimary =
      Boolean(workspaceId?.trim()) &&
      (!trimmedExplicitAgentId || isPlaceholderInitAgentId(trimmedExplicitAgentId));

    if (trimmedExplicitAgentId && !shouldUseWorkspacePrimary) {
      return (await resolveInstalledAgentId(trimmedExplicitAgentId)) ?? trimmedExplicitAgentId;
    }

    if (!workspaceId?.trim()) {
      return trimmedExplicitAgentId
        ? ((await resolveInstalledAgentId(trimmedExplicitAgentId)) ?? trimmedExplicitAgentId)
        : null;
    }

    const workspacePrimaryAgentId = await resolveManagedWorkspacePrimaryAgentId(
      storageManager,
      workspaceId
    );
    if (!workspacePrimaryAgentId?.trim()) {
      return null;
    }

    return (
      (await resolveInstalledAgentId(workspacePrimaryAgentId)) ?? workspacePrimaryAgentId.trim()
    );

}
