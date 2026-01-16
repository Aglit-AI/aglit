import { CallToolResult, ExtendedJSONSchema, getToolSchema } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { ModelManagementService } from '../../../model-management/model-management-service';
import { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import { ProviderTool, ToolExecutionContext, deriveProviderMetadata } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';
import { ModelManagementProviderTool } from './tools/provider-tool';
import { ModelManagementModelTool } from './tools/model-tool';
import { ModelManagementTestRegistrationTool } from './tools/test-registration-tool';

const ensureObjectSchema = (
  schema?: ExtendedJSONSchema
): ExtendedJSONSchema & { type: 'object' } => {
  const normalized: ExtendedJSONSchema = {
    ...(schema ?? {}),
    type: 'object',
  };

  if (!normalized.properties) {
    normalized.properties = {};
  }

  return normalized as ExtendedJSONSchema & { type: 'object' };
};

@singleton()
export class ModelManagementProvider implements FirstPartyToolProvider {
  name = 'ModelManagement';
  requiresAuth = false;

  private providerTool: BaseTool;
  private modelTool: BaseTool;
  private testTool: BaseTool;

  constructor(@inject(ModelManagementService) private service: ModelManagementService) {
    this.providerTool = new ModelManagementProviderTool(service);
    this.modelTool = new ModelManagementModelTool(service);
    this.testTool = new ModelManagementTestRegistrationTool(service);
  }

  getTools(): ProviderTool[] {
    return [this.providerTool, this.modelTool, this.testTool].map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      const spec = getToolSchema(tool.id);
      const description = spec?.description || tool.description || '';
      const shortDescription =
        description
          .split(/\r?\n/g)
          .map(line => line.trim())
          .filter(Boolean)[0] || '';

      return {
        id: tool.id,
        name: tool.name,
        displayName: tool.displayName,
        description,
        shortDescription,
        categories: ['System'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        autoExecute: spec?.autoExecute,
        inputSchema: ensureObjectSchema(tool.inputSchema),
        outputSchema: tool.outputSchema ? ensureObjectSchema(tool.outputSchema) : undefined,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (toolName === this.providerTool.name) {
      return this.providerTool.execute(args, context);
    }
    if (toolName === this.modelTool.name) {
      return this.modelTool.execute(args, context);
    }
    if (toolName === this.testTool.name) {
      return this.testTool.execute(args, context);
    }
    throw new Error(`Unknown model management tool: ${toolName}`);
  }
}
