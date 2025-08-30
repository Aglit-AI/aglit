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
      await provider.initialize();
      this.providers.set(provider.id, provider);
      
      console.log(`Registered tool provider: ${provider.name} (${provider.tools.length} tools)`);
      this.emit('provider:registered', provider);
    } catch (error) {
      console.error(`Failed to register provider ${provider.id}:`, error);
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

  getAllProviders(): ToolProvider[] {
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
    const userConnections = this.oauthManager.getUserConnections(userId);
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
    const userConnections = this.oauthManager.getUserConnections(userId);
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
    userId: string,
    providerId?: string
  ): Promise<any> {
    const tool = this.getAllTools().find(t => t.name === toolName);
    if (!tool) {
      throw new Error(`Tool '${toolName}' not found`);
    }

    // Use provided providerId if specified, otherwise use the tool's default providerId
    const targetProviderId = providerId || tool.providerId;
    const provider = this.providers.get(targetProviderId);
    if (!provider) {
      throw new Error(`Provider '${targetProviderId}' not found`);
    }

    // Check authentication if required
    let userConnection: UserConnection | undefined;
    if (provider.requiresAuth) {
      userConnection = this.oauthManager.getUserConnection(userId, provider.authProviderId!);
      if (!userConnection) {
        throw new Error(`Authentication required for ${provider.name}. Please connect your account first.`);
      }

      // Ensure token is valid
      try {
        await this.oauthManager.ensureValidToken(userId, provider.authProviderId!);
        userConnection = this.oauthManager.getUserConnection(userId, provider.authProviderId!);
      } catch (error) {
        throw new Error(`Authentication failed: ${error}`);
      }
    }

    // Check rate limits
    this.checkRateLimit(tool, userId);

    // Execute the tool
    const executionId = crypto.randomUUID();
    const startTime = Date.now();

    const execution: ToolExecution = {
      id: executionId,
      toolName,
      providerId: targetProviderId,
      userId,
      arguments: args,
      executedAt: new Date(),
      duration: 0
    };

    try {
      console.log(`Executing tool: ${toolName} for user: ${userId}`);
      this.emit('tool:execution:start', execution);

      const result = await provider.executeTool(toolName, args, userConnection);
      
      execution.duration = Date.now() - startTime;
      execution.result = result;
      
      this.toolExecutions.set(executionId, execution);
      this.updateRateLimit(tool, userId);
      
      console.log(`Tool executed successfully: ${toolName} (${execution.duration}ms)`);
      this.emit('tool:execution:success', execution);
      
      return result;
    } catch (error) {
      execution.duration = Date.now() - startTime;
      execution.error = error instanceof Error ? error.message : String(error);
      
      this.toolExecutions.set(executionId, execution);
      
      console.error(`Tool execution failed: ${toolName} - ${execution.error}`);
      this.emit('tool:execution:error', execution);
      
      throw error;
    }
  }

  getToolExecutions(userId: string, limit = 50): ToolExecution[] {
    return Array.from(this.toolExecutions.values())
      .filter(execution => execution.userId === userId)
      .sort((a, b) => b.executedAt.getTime() - a.executedAt.getTime())
      .slice(0, limit);
  }

  getToolExecutionById(executionId: string): ToolExecution | undefined {
    return this.toolExecutions.get(executionId);
  }

  private checkRateLimit(tool: ExtendedTool, userId: string): void {
    if (!tool.rateLimit) return;

    const key = `${userId}:${tool.name}`;
    const tracker = this.rateLimitTracker.get(key);
    
    if (!tracker) return; // No previous usage

    const now = Date.now();
    if (now > tracker.resetTime) {
      // Reset period has passed
      this.rateLimitTracker.delete(key);
      return;
    }

    if (tracker.count >= tool.rateLimit.requests) {
      const resetIn = Math.ceil((tracker.resetTime - now) / 1000);
      throw new Error(`Rate limit exceeded for ${tool.name}. Try again in ${resetIn} seconds.`);
    }
  }

  private updateRateLimit(tool: ExtendedTool, userId: string): void {
    if (!tool.rateLimit) return;

    const key = `${userId}:${tool.name}`;
    const now = Date.now();
    
    let resetTime = now;
    switch (tool.rateLimit.per) {
      case 'minute':
        resetTime += 60 * 1000;
        break;
      case 'hour':
        resetTime += 60 * 60 * 1000;
        break;
      case 'day':
        resetTime += 24 * 60 * 60 * 1000;
        break;
    }

    const tracker = this.rateLimitTracker.get(key);
    if (!tracker || now > tracker.resetTime) {
      this.rateLimitTracker.set(key, { count: 1, resetTime });
    } else {
      tracker.count++;
    }
  }

  // Tool discovery methods
  searchTools(query: string, userId?: string): ExtendedTool[] {
    const tools = userId ? this.getAvailableTools(userId) : this.getAllTools();
    const lowerQuery = query.toLowerCase();

    return tools.filter(tool => 
      tool.name.toLowerCase().includes(lowerQuery) ||
      tool.description?.toLowerCase().includes(lowerQuery) ||
      tool.category.toLowerCase().includes(lowerQuery)
    );
  }

  getToolsByScope(scope: string): ExtendedTool[] {
    return this.getAllTools().filter(tool => 
      tool.requiredScopes?.includes(scope)
    );
  }

  getToolCategories(): Array<{ category: string; count: number }> {
    const categories = new Map<string, number>();
    
    for (const tool of this.getAllTools()) {
      categories.set(tool.category, (categories.get(tool.category) || 0) + 1);
    }

    return Array.from(categories.entries()).map(([category, count]) => ({
      category,
      count
    }));
  }

  // Health and diagnostics
  getHealthStatus(): {
    totalProviders: number;
    totalTools: number;
    activeConnections: number;
    recentExecutions: number;
  } {
    const now = Date.now();
    const oneHourAgo = now - (60 * 60 * 1000);

    const recentExecutions = Array.from(this.toolExecutions.values())
      .filter(execution => execution.executedAt.getTime() > oneHourAgo)
      .length;

    return {
      totalProviders: this.providers.size,
      totalTools: this.getAllTools().length,
      activeConnections: this.oauthManager.getAllProviders().length,
      recentExecutions
    };
  }
}