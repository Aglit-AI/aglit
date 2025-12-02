export interface ToolExecutionResult {
  isError: boolean;
  content: { type: 'text'; text: string }[];
  _meta?: Record<string, unknown>;
}

export interface ToolExecutionContext {
  userId?: string;
  chatId?: string;
  streamUpdate?: (eventType: string, payload: any) => void;
}

export interface ToolDefinition {
  id: string;
  name: string;
  description: string;
  providerId: string;
  categories?: string[];
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  validateWithSecurity?: (args: Record<string, unknown>, securitySettings: unknown) => void;
}

export interface ToolProvider {
  id: string;
  name: string;
  requiresAuth: boolean;
  getTools(): ToolDefinition[];
  getAvailableTools(): ToolDefinition[];
  getTool(toolId: string): ToolDefinition | undefined;
  executeTool(
    toolId: string,
    args: Record<string, unknown>,
    userConnection?: unknown,
    context?: ToolExecutionContext
  ): Promise<ToolExecutionResult>;
}

export class ToolRegistry {
  private readonly providers = new Map<string, ToolProvider>();
  private readonly toolIndex = new Map<
    string,
    { provider: ToolProvider; definition: ToolDefinition }
  >();

  async registerProvider(provider: ToolProvider): Promise<void> {
    this.providers.set(provider.id, provider);

    provider.getTools().forEach(definition => {
      this.toolIndex.set(definition.id, { provider, definition });
    });
  }

  getProviders(): ToolProvider[] {
    return Array.from(this.providers.values());
  }

  getAllTools(): ToolDefinition[] {
    return Array.from(this.toolIndex.values()).map(entry => entry.definition);
  }

  getTool(toolId: string): ToolDefinition | undefined {
    return this.toolIndex.get(toolId)?.definition;
  }

  async executeTool(
    toolId: string,
    args: Record<string, unknown>,
    userConnection?: unknown,
    context?: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    const entry = this.toolIndex.get(toolId);
    if (!entry) {
      throw new Error(`Tool not found: ${toolId}`);
    }

    return entry.provider.executeTool(toolId, args, userConnection, context);
  }

  async executeToolTyped<T = ToolExecutionResult>(
    toolId: string,
    args: Record<string, unknown>,
    userConnection?: unknown,
    context?: ToolExecutionContext
  ): Promise<T> {
    return (await this.executeTool(toolId, args, userConnection, context)) as unknown as T;
  }
}
