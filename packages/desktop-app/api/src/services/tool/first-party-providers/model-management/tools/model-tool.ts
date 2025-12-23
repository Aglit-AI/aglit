import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { ModelManagementService } from '../../../../model-management/model-management-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

export class ModelManagementModelTool extends BaseTool {
  constructor(private service: ModelManagementService) {
    super();
  }

  get id(): string {
    return 'p1_model_management_model';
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
      if (!args.providerId) {
        return this.createErrorResult('providerId is required');
      }
      if (action === 'list') {
        const models = await this.service.listModels(args.providerId);
        return this.createSuccessResult({ success: true, models });
      }
      if (action === 'get') {
        if (!args.modelId) {
          return this.createErrorResult('modelId is required');
        }
        const model = await this.service.getModel(args.providerId, args.modelId);
        return this.createSuccessResult({ success: true, model });
      }
      if (action === 'register' || action === 'update') {
        if (!args.modelId) {
          return this.createErrorResult('modelId is required');
        }
        const model = await this.service.upsertModel(args.providerId, {
          id: args.modelId,
          displayName: args.displayName,
          supportsVision: args.supportsVision,
          isDefault: args.isDefault,
          isDefaultVision: args.isDefaultVision,
        });
        return this.createSuccessResult({ success: true, model });
      }
      if (action === 'delete') {
        if (!args.modelId) {
          return this.createErrorResult('modelId is required');
        }
        await this.service.deleteModel(args.providerId, args.modelId);
        return this.createSuccessResult({ success: true });
      }
      return this.createErrorResult(`Unsupported action: ${action}`);
    } catch (error) {
      return this.createErrorResult(`Model management failed: ${error}`);
    }
  }
}
