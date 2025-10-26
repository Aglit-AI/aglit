import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for updating existing agent configurations
 * Use this to refine agents based on testing results and user feedback
 */
export class UpdateAgentTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_update_agent';
  }

  get name(): string {
    return '1p_agent_builder_update_agent';
  }

  get description(): string {
    return 'Update an existing agent configuration. Use this to refine agents based on testing results and user feedback.';
  }

  get shortDescription(): string {
    return 'Update existing agent configurations';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: {
          type: 'string',
          description: 'ID of the agent to update',
        },
        updates: {
          type: 'object',
          description: 'Partial agent configuration with updates to apply',
          properties: {
            name: { type: 'string', description: 'New name for the agent' },
            description: { type: 'string', description: 'New description for the agent' },
            toolIds: { type: 'array', items: { type: 'string' }, description: 'Updated tool list' },
            toolIdToAgentSpecificToolContext: {
              type: 'object',
              description:
                'Updated agent-specific tool configuration including descriptions, auto execute, and security settings',
            },
          },
        },
      },
      required: ['agentId', 'updates'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: { type: 'boolean', description: 'Whether the update was successful' },
        updatedConfig: { type: 'object', description: 'The updated agent configuration' },
        changes: { type: 'array', description: 'Summary of changes made' },
      },
      required: ['success', 'updatedConfig', 'changes'] as string[],
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { agentId, updates } = args;

      this.ensureAgentManagementService();

      if (!agentId || !updates) {
        return this.createErrorResult('agentId and updates are required');
      }

      // Get existing agent
      const existingAgent = await this.agentManagementService!.getAgent(agentId);
      if (!existingAgent) {
        return this.createErrorResult(`Agent not found: ${agentId}`);
      }

      this.logExecution('Updating agent', {
        agentId,
        updates: Object.keys(updates),
      });

      // Validate tool IDs if provided
      if (updates.toolIds && Array.isArray(updates.toolIds)) {
        const invalidTools: string[] = [];
        for (const toolId of updates.toolIds) {
          const tool = await this.toolRegistry?.getTool(toolId as any); // Cast to bypass type check for dynamic tools
          if (!tool) {
            invalidTools.push(toolId);
          }
        }

        if (invalidTools.length > 0) {
          return this.createErrorResult(`Invalid tool IDs in update: ${invalidTools.join(', ')}`);
        }
      }

      // Apply updates to agent configuration
      const updatedConfig = {
        ...existingAgent,
        ...updates,
        id: agentId, // Preserve agent ID
      };

      // Track changes
      const changes: any[] = [];
      for (const [key, newValue] of Object.entries(updates)) {
        const oldValue = existingAgent[key];
        if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
          changes.push({
            field: key,
            from: oldValue,
            to: newValue,
          });
        }
      }

      this.logExecution('Agent update changes', {
        agentId,
        changeCount: changes.length,
      });

      // Save to agent management service
      const updatedAgent = await this.agentManagementService!.updateAgent(agentId, updates);

      const result = {
        success: true,
        updatedConfig: updatedAgent,
        changes,
      };

      return this.createSuccessResult(
        result,
        `Agent updated successfully:\n\n${JSON.stringify(result, null, 2)}`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to update agent: ${error}`);
    }
  }
}
