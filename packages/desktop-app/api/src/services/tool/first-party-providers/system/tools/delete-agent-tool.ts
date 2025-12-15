import type { CallToolResult, P1SystemDeleteAgentInput } from '@aglit-ai/types';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import { RemoteAccessService } from '../../../../remote/remote-access-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

/**
 * Tool for deleting an agent and cleaning up associated resources
 */
export class DeleteAgentTool extends BaseTool {
  constructor(
    private readonly agentManagementService: AgentManagementService,
    private readonly remoteAccessService: RemoteAccessService
  ) {
    super();
  }

  get id(): string {
    return 'p1_system_delete_agent';
  }

  get description(): string {
    return 'Delete an agent and clean up all associated resources including remote access mappings, DNS records, and tunnels.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: {
          type: 'string',
          description: 'The ID of the agent to delete',
        },
      },
      required: ['agentId'],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the agent was deleted successfully',
        },
        agentId: {
          type: 'string',
          description: 'The ID of the deleted agent',
        },
        cleanedUpRemoteAccess: {
          type: 'boolean',
          description: 'Whether remote access resources were cleaned up',
        },
      },
      required: ['success', 'agentId'],
    };
  }

  async execute(
    args: P1SystemDeleteAgentInput,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId } = args;

    if (!agentId) {
      return {
        content: [{ type: 'text', text: 'Error: agentId is required' }],
        isError: true,
      };
    }

    try {
      let cleanedUpRemoteAccess = false;

      // First, clean up remote access mappings if they exist
      try {
        const remoteMapping = await this.remoteAccessService.getRemoteAccessMapping(agentId);
        if (remoteMapping) {
          // Clean up DNS record at Cloudflare Worker level first
          try {
            const unregistrationResult = await this.remoteAccessService.unregisterAgentDNS(
              agentId,
              remoteMapping.subdomainHash
            );
            if (!unregistrationResult.success) {
              console.warn(
                `⚠️ [DeleteAgentTool] Failed to unregister DNS record for ${agentId}:`,
                unregistrationResult.error
              );
            }
          } catch (dnsError) {
            console.warn(`⚠️ [DeleteAgentTool] DNS unregistration error for ${agentId}:`, dnsError);
          }

          // Clean up local mapping and tunnels
          await this.remoteAccessService.disableRemoteAccess(agentId, true);
          cleanedUpRemoteAccess = true;
        }
      } catch (remoteError) {
        console.warn(
          `⚠️ [DeleteAgentTool] Failed to clean up remote access for ${agentId}:`,
          remoteError
        );
      }

      // Delete the agent
      const success = await this.agentManagementService.deleteAgent(agentId);

      if (!success) {
        return {
          content: [{ type: 'text', text: `Failed to delete agent: ${agentId}` }],
          isError: true,
        };
      }

      const result = {
        success: true,
        agentId,
        cleanedUpRemoteAccess,
      };

      return {
        content: [
          {
            type: 'text',
            text: `Successfully deleted agent: ${agentId}${cleanedUpRemoteAccess ? ' (remote access cleaned up)' : ''}`,
          },
        ],
        _meta: result,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to delete agent';
      return {
        content: [{ type: 'text', text: `Error: ${message}` }],
        isError: true,
      };
    }
  }
}
