import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { TaskWebhookService } from '../../../../task/task-webhook-service';

type TaskWebhookAction =
  | 'get_config'
  | 'enable'
  | 'disable'
  | 'list_api_keys'
  | 'create_api_key'
  | 'rename_api_key'
  | 'delete_api_key';

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

export class TaskWebhookTool extends BaseTool {
  constructor(private readonly taskWebhookService: TaskWebhookService) {
    super();
  }

  get id(): string {
    return 'p1_system_task_webhook';
  }

  get description(): string {
    return 'Manage task webhook configuration and API keys.';
  }

  get shortDescription(): string {
    return 'Manage task webhooks and API keys.';
  }

  get categories(): string[] {
    return ['System', 'Builder'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = args.action as TaskWebhookAction | undefined;
    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: get_config, enable, disable, list_api_keys, create_api_key, rename_api_key, delete_api_key'
      );
    }

    try {
      // Exhaustive switch ensures all actions are handled
      switch (action) {
        case 'get_config': {
          const config = await this.taskWebhookService.getConfig();
          return this.createSuccessResult({ success: true, ...config });
        }
        case 'enable': {
          const config = await this.taskWebhookService.enable();
          return this.createSuccessResult({ success: true, ...config });
        }
        case 'disable': {
          const config = await this.taskWebhookService.disable();
          return this.createSuccessResult({ success: true, ...config });
        }
        case 'list_api_keys': {
          const keys = await this.taskWebhookService.listApiKeys();
          return this.createSuccessResult({ success: true, keys });
        }
        case 'create_api_key': {
          const name = typeof args.name === 'string' ? args.name.trim() : '';
          if (!name) {
            return this.createErrorResult('name is required to create an API key');
          }
          const key = await this.taskWebhookService.createApiKey(name);
          return this.createSuccessResult({ success: true, key });
        }
        case 'rename_api_key': {
          const keyId = typeof args.keyId === 'string' ? args.keyId.trim() : '';
          const name = typeof args.name === 'string' ? args.name.trim() : '';
          if (!keyId) {
            return this.createErrorResult('keyId is required to rename an API key');
          }
          if (!name) {
            return this.createErrorResult('name is required to rename an API key');
          }
          const key = await this.taskWebhookService.renameApiKey(keyId, name);
          return this.createSuccessResult({ success: true, key });
        }
        case 'delete_api_key': {
          const keyId = typeof args.keyId === 'string' ? args.keyId.trim() : '';
          if (!keyId) {
            return this.createErrorResult('keyId is required to delete an API key');
          }
          const deleted = await this.taskWebhookService.deleteApiKey(keyId);
          return this.createSuccessResult({ success: true, deleted });
        }
        default:
          // TypeScript will error here if any TaskWebhookAction is not handled
          return assertNever(action);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to execute task webhook action: ${message}`);
    }
  }
}
