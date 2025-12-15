import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { ApiKeyService } from '../../../../auth/api-key-service';

/**
 * Tool to create an API key for an agent.
 * API keys are used for authentication when accessing public chat endpoints.
 */
export class CreateApiKeyTool extends BaseTool {
  constructor(private readonly apiKeyService: ApiKeyService) {
    super();
  }

  get id(): string {
    return 'p1_system_create_api_key';
  }

  get description(): string {
    return 'Create a new API key for an agent. API keys are used to authenticate requests to the agent\'s public chat endpoints. The key value is only shown once upon creation, so store it securely.';
  }

  get shortDescription(): string {
    return 'Create API key for agent authentication.';
  }

  get categories(): string[] {
    return ['System', 'Builder'];
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: {
          type: 'string',
          description: 'The ID of the agent to create the API key for. If not provided, uses the current agent context.',
        },
        name: {
          type: 'string',
          description: 'A descriptive name for the API key (e.g., "E2E Testing", "Production Client").',
        },
      },
      required: ['name'],
    };
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = (args.agentId as string) || context?.agentId;
    const name = args.name as string;

    if (!agentId) {
      return this.createErrorResult('Agent ID is required. Provide agentId parameter or call from an agent context.', {
        windowId: 'system',
      });
    }

    if (!name || typeof name !== 'string' || !name.trim()) {
      return this.createErrorResult('API key name is required.', {
        windowId: 'system',
      });
    }

    try {
      this.logExecution('Creating API key', { agentId, name });

      const apiKey = await this.apiKeyService.createApiKey(agentId, name.trim());

      return this.createSuccessResult(
        {
          agentId,
          keyId: apiKey.id,
          name: apiKey.name,
          key: apiKey.key,
          createdAt: apiKey.createdAt,
        },
        'system',
        `API key created successfully!\n\nName: ${apiKey.name}\nKey: ${apiKey.key}\n\n⚠️ IMPORTANT: Store this key securely. It will not be shown again.`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logExecution('Failed to create API key', { agentId, name, error: errorMessage });
      return this.createErrorResult(`Failed to create API key: ${errorMessage}`, {
        windowId: 'system',
        agentId,
      });
    }
  }
}
