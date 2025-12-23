import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { ModelManagementService } from '../../../../model-management/model-management-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

export class ModelManagementProviderTool extends BaseTool {
  constructor(private service: ModelManagementService) {
    super();
  }

  get id(): string {
    return 'p1_model_management_provider';
  }

  get name(): string {
    return this.id;
  }

  get inputSchema() {
    return getToolSchema(this.id)?.inputSchema ?? { type: 'object', properties: {} };
  }

  get outputSchema() {
    return getToolSchema(this.id)?.outputSchema ?? undefined;
  }

  async execute(args: Record<string, any>, _context?: ToolExecutionContext): Promise<CallToolResult> {
    const action = args.action as string;
    try {
      if (action === 'list') {
        const providers = await this.service.listProviders();
        return this.createSuccessResult({ success: true, providers });
      }
      if (action === 'get') {
        if (!args.providerId) {
          return this.createErrorResult('providerId is required');
        }
        const provider = await this.service.getProvider(args.providerId);
        return this.createSuccessResult({ success: true, provider });
      }
      if (action === 'register' || action === 'update') {
        if (!args.providerId || !args.displayName || !args.transport) {
          return this.createErrorResult('providerId, displayName, and transport are required');
        }
        const provider = await this.service.upsertProvider({
          id: args.providerId,
          displayName: args.displayName,
          transport: args.transport,
        });
        return this.createSuccessResult({ success: true, provider });
      }
      if (action === 'delete') {
        if (!args.providerId) {
          return this.createErrorResult('providerId is required');
        }
        await this.service.deleteProvider(args.providerId);
        return this.createSuccessResult({ success: true });
      }
      return this.createErrorResult(`Unsupported action: ${action}`);
    } catch (error) {
      return this.createErrorResult(`Provider management failed: ${error}`);
    }
  }
}
