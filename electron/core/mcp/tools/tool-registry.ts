import { ToolProvider, ExtendedTool, ToolExecution } from '../types/tools.js';
import { UserConnection } from '../types/auth.js';
import { OAuthManager } from '../auth/oauth-manager.js';
import { EventEmitter } from 'events';
import crypto from 'crypto';

export class ToolRegistry extends EventEmitter {
  private providers: Map<string, ToolProvider> = new Map();
  private toolExecutions: Map<string, ToolExecution> = new Map();
  private rateLimitTracker: Map<string, { count: number; resetTime: number }> = new Map();

  constructor(private oauthManager: OAuthManager) {
    super();
  }

  async registerProvider(provider: ToolProvider): Promise<void> {
    try {
      if (provider.initialize) {
        await provider.initialize();
      }
      this.providers.set(provider.name, provider);
      
      console.log(`Registered tool provider: ${provider.name} (${provider.getTools().length} tools)`);
      this.emit('provider:registered', provider);
    } catch (error) {
      console.error(`Failed to register provider ${provider.name}:`, error);
      throw error;
    }
  }

  unregisterProvider(providerId: string): boolean {
    const provider = this.providers.get(providerId);
    if (!provider) return false;

    this.providers.delete(providerId);
    console.log(`Unregistered tool provider: ${provider.name}`);
    this.emit('provider:unregistered', provider);
    return true;
  }

  getProvider(providerId: string): ToolProvider | undefined {
    return this.providers.get(providerId);
  }

  getProviders(): ToolProvider[] {
    return Array.from(this.providers.values());
  }

  getAllTools(): ExtendedTool[] {
    const allTools: ExtendedTool[] = [];
    for (const provider of this.providers.values()) {
      allTools.push(...provider.getTools());
    }
    return allTools;
  }

  getToolsByCategory(category: string): ExtendedTool[] {
    return this.getAllTools().filter(tool => tool.category === category);
  }

  getToolsByProvider(providerId: string): ExtendedTool[] {
    const provider = this.providers.get(providerId);
    return provider ? provider.getTools() : [];
  }

  getAvailableTools(userId: string): ExtendedTool[] {
    const availableTools: ExtendedTool[] = [];
    const userConnections = this.oauthManager.getConnections(userId);
    const connectedProviderIds = new Set(userConnections.map(c => c.providerId));

    for (const provider of this.providers.values()) {
      if (!provider.requiresAuth || connectedProviderIds.has(provider.authProviderId!)) {
        availableTools.push(...provider.getTools());
      }
    }

    return availableTools;
  }

  getUnavailableTools(userId: string): Array<ExtendedTool & { reason: string }> {
    const unavailableTools: Array<ExtendedTool & { reason: string }> = [];
    const userConnections = this.oauthManager.getConnections(userId);
    const connectedProviderIds = new Set(userConnections.map(c => c.providerId));

    for (const provider of this.providers.values()) {
      if (provider.requiresAuth && !connectedProviderIds.has(provider.authProviderId!)) {
        const tools = provider.getTools().map(tool => ({
          ...tool,
          reason: `Requires authentication with ${provider.name}`
        }));
        unavailableTools.push(...tools);
      }
    }

    return unavailableTools;
  }

  async executeTool(
    toolName: string, 
    args: Record<string, any>, 
    userId: string
  ): Promise<any> {
    const tool = this.getAllTools().find(t => t.name === toolName);
    if (!tool) {
      throw new Error(`Tool '${toolName}' not found`);
    }

    // Check rate limiting
    if (!this.checkRateLimit(toolName, userId)) {
      throw new Error(`Rate limit exceeded for tool '${toolName}'`);
    }

    // Get user connection if tool requires auth
    let userConnection: UserConnection | undefined;
    if (tool.requiresAuth) {
      userConnection = this.oauthManager.getConnection(userId, tool.providerId);
      if (!userConnection) {
        throw new Error(`Authentication required for tool '${toolName}'`);
      }
    }

    // Create execution record
    const executionId = crypto.randomUUID();
    const execution: ToolExecution = {
      id: executionId,
      toolName,
      userId,
      arguments: args,
      status: 'running',
      startedAt: new Date(),
      metadata: {}
    };

    this.toolExecutions.set(executionId, execution);
    this.emit('tool:execution:started', execution);

    try {
      // Find the provider and execute the tool
      const provider = this.providers.get(tool.providerId);
      if (!provider) {
        throw new Error(`Provider '${tool.providerId}' not found`);
      }

      const result = await provider.executeTool(toolName, args, userConnection);
      
      // Update execution record
      execution.status = 'completed';
      execution.completedAt = new Date();
      execution.result = result;
      execution.metadata.success = true;

      this.emit('tool:execution:completed', execution);
      return result;

    } catch (error) {
      // Update execution record with error
      execution.status = 'failed';
      execution.completedAt = new Date();
      execution.error = error instanceof Error ? error.message : 'Unknown error';
      execution.metadata.success = false;

      this.emit('tool:execution:failed', execution);
      throw error;
    }
  }

  private checkRateLimit(toolName: string, userId: string): boolean {
    const key = `${toolName}:${userId}`;
    const now = Date.now();
    const limit = 100; // 100 calls per hour
    const window = 60 * 60 * 1000; // 1 hour

    const tracker = this.rateLimitTracker.get(key);
    if (!tracker || now > tracker.resetTime) {
      this.rateLimitTracker.set(key, { count: 1, resetTime: now + window });
      return true;
    }

    if (tracker.count >= limit) {
      return false;
    }

    tracker.count++;
    return true;
  }

  getExecution(executionId: string): ToolExecution | undefined {
    return this.toolExecutions.get(executionId);
  }

  getUserExecutions(userId: string): ToolExecution[] {
    return Array.from(this.toolExecutions.values())
      .filter(execution => execution.userId === userId)
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  }

  getToolExecutions(toolName: string): ToolExecution[] {
    return Array.from(this.toolExecutions.values())
      .filter(execution => execution.toolName === toolName)
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  }
}
