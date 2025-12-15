import type { CallToolResult, P1SystemCompareAgentVersionsInput } from '@aglit-ai/types';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

/**
 * Tool for comparing two versions of an agent
 */
export class CompareAgentVersionsTool extends BaseTool {
  constructor(private readonly agentManagementService: AgentManagementService) {
    super();
  }

  get id(): string {
    return 'p1_system_compare_agent_versions';
  }

  get description(): string {
    return 'Compare two versions of an agent to see what changed between them.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: {
          type: 'string',
          description: 'The ID of the agent',
        },
        fromVersion: {
          type: 'number',
          description: 'The source version number to compare from',
        },
        toVersion: {
          type: 'number',
          description: 'The target version number to compare to',
        },
      },
      required: ['agentId', 'fromVersion', 'toVersion'],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: {
          type: 'string',
          description: 'The agent ID',
        },
        fromVersion: {
          type: 'number',
          description: 'The source version',
        },
        toVersion: {
          type: 'number',
          description: 'The target version',
        },
        delta: {
          type: 'object',
          description: 'The differences between versions',
          properties: {
            added: { type: 'object' },
            removed: { type: 'object' },
            changed: { type: 'object' },
          },
        },
      },
      required: ['agentId', 'fromVersion', 'toVersion'],
    };
  }

  async execute(
    args: P1SystemCompareAgentVersionsInput,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId, fromVersion, toVersion } = args;

    if (!agentId) {
      return {
        content: [{ type: 'text', text: 'Error: agentId is required' }],
        isError: true,
      };
    }

    if (fromVersion === undefined || fromVersion === null) {
      return {
        content: [{ type: 'text', text: 'Error: fromVersion is required' }],
        isError: true,
      };
    }

    if (toVersion === undefined || toVersion === null) {
      return {
        content: [{ type: 'text', text: 'Error: toVersion is required' }],
        isError: true,
      };
    }

    try {
      const delta = this.agentManagementService.compareAgentVersions(
        agentId,
        fromVersion,
        toVersion
      );

      if (!delta) {
        const result = {
          agentId,
          fromVersion,
          toVersion,
          delta: null,
        };

        return {
          content: [
            {
              type: 'text',
              text: `No differences found between version ${fromVersion} and ${toVersion} of agent ${agentId}, or one of the versions doesn't exist.`,
            },
          ],
          _meta: result,
        };
      }

      // Transform AgentVersionDelta to the expected output format
      const added: Record<string, unknown> = {};
      const removed: Record<string, unknown> = {};
      const changed: Record<string, unknown> = {};

      for (const change of delta.changes) {
        if (change.type === 'added') {
          added[change.field] = change.newValue;
        } else if (change.type === 'removed') {
          removed[change.field] = change.oldValue;
        } else if (change.type === 'modified') {
          changed[change.field] = { old: change.oldValue, new: change.newValue };
        }
      }

      const result = {
        agentId,
        fromVersion,
        toVersion,
        delta: {
          added: Object.keys(added).length > 0 ? added : undefined,
          removed: Object.keys(removed).length > 0 ? removed : undefined,
          changed: Object.keys(changed).length > 0 ? changed : undefined,
        },
      };

      const addedCount = Object.keys(added).length;
      const removedCount = Object.keys(removed).length;
      const changedCount = Object.keys(changed).length;

      return {
        content: [
          {
            type: 'text',
            text: `Comparison of agent ${agentId} from v${fromVersion} to v${toVersion}:\n- Added: ${addedCount} field(s)\n- Removed: ${removedCount} field(s)\n- Changed: ${changedCount} field(s)`,
          },
        ],
        _meta: result,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to compare agent versions';
      return {
        content: [{ type: 'text', text: `Error: ${message}` }],
        isError: true,
      };
    }
  }
}
