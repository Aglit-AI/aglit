import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { ModelManagementService } from '../../../../model-management/model-management-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { ModelManagementTestRegistrationTool } from './test-registration-tool';

export class ModelManagementProviderTool extends BaseTool {
  private testTool: ModelManagementTestRegistrationTool;

  constructor(private service: ModelManagementService) {
    super();
    this.testTool = new ModelManagementTestRegistrationTool(service);
  }

  get id(): string {
    return 'p1_model';
  }

  get name(): string {
    return this.id;
  }

  get inputSchema() {
    return getToolSchema('p1_model')?.inputSchema ?? { type: 'object', properties: {} };
  }

  get outputSchema() {
    return getToolSchema('p1_model')?.outputSchema ?? undefined;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = args.action as string | undefined;
    if (action === 'test') {
      return this.testTool.execute(args, _context);
    }

    const actionMap: Record<
      string,
      { scope: 'provider' | 'model'; action: 'list' | 'get' | 'register' | 'update' | 'delete' }
    > = {
      list_providers: { scope: 'provider', action: 'list' },
      get_provider: { scope: 'provider', action: 'get' },
      register_provider: { scope: 'provider', action: 'register' },
      update_provider: { scope: 'provider', action: 'update' },
      delete_provider: { scope: 'provider', action: 'delete' },
      list_models: { scope: 'model', action: 'list' },
      get_model: { scope: 'model', action: 'get' },
      register_model: { scope: 'model', action: 'register' },
      update_model: { scope: 'model', action: 'update' },
      delete_model: { scope: 'model', action: 'delete' },
      list: { scope: 'provider', action: 'list' },
      get: { scope: 'provider', action: 'get' },
      register: { scope: 'provider', action: 'register' },
      update: { scope: 'provider', action: 'update' },
      delete: { scope: 'provider', action: 'delete' },
    };
    const normalized = action ? actionMap[action] : undefined;
    try {
      if (!normalized) {
        return this.createErrorResult(`Unsupported action: ${action ?? 'unknown'}`);
      }

      if (normalized.scope === 'provider' && normalized.action === 'list') {
        const providers = await this.service.listProviders();
        return this.createSuccessResult({ success: true, providers });
      }
      if (normalized.scope === 'provider' && normalized.action === 'get') {
        if (!args.providerId) {
          return this.createErrorResult('providerId is required');
        }
        const provider = await this.service.getProvider(args.providerId);
        return this.createSuccessResult({ success: true, provider });
      }
      if (
        normalized.scope === 'provider' &&
        (normalized.action === 'register' || normalized.action === 'update')
      ) {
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
      if (normalized.scope === 'provider' && normalized.action === 'delete') {
        if (!args.providerId) {
          return this.createErrorResult('providerId is required');
        }
        await this.service.deleteProvider(args.providerId);
        return this.createSuccessResult({ success: true });
      }

      if (!args.providerId) {
        return this.createErrorResult('providerId is required');
      }
      if (normalized.scope === 'model' && normalized.action === 'list') {
        const models = await this.service.listModels(args.providerId);
        return this.createSuccessResult({ success: true, models });
      }
      if (normalized.scope === 'model' && normalized.action === 'get') {
        if (!args.modelId) {
          return this.createErrorResult('modelId is required');
        }
        const model = await this.service.getModel(args.providerId, args.modelId);
        return this.createSuccessResult({ success: true, model });
      }
      if (
        normalized.scope === 'model' &&
        (normalized.action === 'register' || normalized.action === 'update')
      ) {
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
      if (normalized.scope === 'model' && normalized.action === 'delete') {
        if (!args.modelId) {
          return this.createErrorResult('modelId is required');
        }
        await this.service.deleteModel(args.providerId, args.modelId);
        return this.createSuccessResult({ success: true });
      }
      return this.createErrorResult(`Unsupported action: ${action ?? 'unknown'}`);
    } catch (error) {
      return this.createErrorResult(`Provider management failed: ${error}`);
    }
  }
}
