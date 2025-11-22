import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton, delay } from 'tsyringe';

import {
  ProviderDescriptor,
  ProviderTool,
  ToolExecutionContext,
  ToolProviderAdapter,
  normalizeProviderId,
  normalizeToolName,
  buildToolId,
  parseToolId,
} from './tool-provider-types';
import { FirstPartyToolsProviderService } from './first-party-tools-provider-service';
import { LocalToolsProviderService } from './local-tools-provider-service';
import { ThirdPartyMcpToolsProviderService } from './third-party-mcp-tools-provider-service';

interface ProviderEntry {
  descriptor: ProviderDescriptor;
  adapter: ToolProviderAdapter;
}

@singleton()
export class ToolsProviderService {
  private readonly adapters: Array<{
    type: ProviderDescriptor['type'];
    adapter: ToolProviderAdapter;
  }>;
  private toolCache: Map<string, ProviderTool> | null = null;

  constructor(
    @inject(FirstPartyToolsProviderService)
    private readonly firstPartyProvider: FirstPartyToolsProviderService,
    @inject(delay(() => LocalToolsProviderService))
    private readonly localProvider: LocalToolsProviderService,
    @inject(ThirdPartyMcpToolsProviderService)
    private readonly thirdPartyProvider: ThirdPartyMcpToolsProviderService
  ) {
    this.adapters = [
      { type: 'first-party', adapter: this.firstPartyProvider },
      { type: 'local', adapter: this.localProvider },
      { type: 'third-party', adapter: this.thirdPartyProvider },
    ];
  }

  async listProviders(): Promise<ProviderDescriptor[]> {
    const descriptors: ProviderDescriptor[] = [];

    for (const { type, adapter } of this.adapters) {
      const providerDescriptors = await adapter.getProviderDescriptors();
      providerDescriptors.forEach(descriptor => {
        descriptors.push({ ...descriptor, type: descriptor.type || type });
      });
    }

    return descriptors;
  }

  async getAllProviderTools(): Promise<ProviderTool[]> {
    if (!this.toolCache) {
      await this.refreshToolCache();
    }

    return Array.from(this.toolCache!.values());
  }

  /**
   * Execute a tool by its full tool ID (e.g., "p1_open_browser", "local_my_tool", "p3_github_search")
   * The provider is automatically extracted from the tool ID.
   */
  async executeTool(
    toolId: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    // Parse the tool ID to extract provider information
    const parsed = parseToolId(toolId);

    // Resolve the provider adapter
    const { entry } = await this.resolveProvider(parsed.providerId);

    // Execute the tool through the appropriate provider adapter
    return entry.adapter.executeTool(entry.descriptor.originalId, toolId, args, context);
  }

  async getProvider(providerId: string) {
    return this.thirdPartyProvider.getProvider(providerId);
  }

  async addProvider(config: Parameters<ThirdPartyMcpToolsProviderService['addProvider']>[0]) {
    const provider = await this.thirdPartyProvider.addProvider(config);
    await this.refreshToolCache();
    return provider;
  }

  async removeProvider(providerId: string) {
    const result = await this.thirdPartyProvider.removeProvider(providerId);
    await this.refreshToolCache();
    return result;
  }

  async initiateOAuth(providerId: string) {
    return this.thirdPartyProvider.initiateOAuth(providerId);
  }

  async completeOAuth(code: string, state: string) {
    return this.thirdPartyProvider.completeOAuth(code, state);
  }

  async handleOAuthCallback(code: string, state: string) {
    return this.thirdPartyProvider.handleOAuthCallback(code, state);
  }

  async testConnection(providerId: string) {
    return this.thirdPartyProvider.testConnection(providerId);
  }

  async getProviderStatus() {
    return this.thirdPartyProvider.getProviderStatus();
  }

  async reconnectProvider(providerId: string) {
    const result = await this.thirdPartyProvider.reconnectProvider(providerId);
    await this.refreshToolCache();
    return result;
  }

  async getOAuthProviderIdForTool(toolId: string): Promise<string | undefined> {
    for (const { adapter } of this.adapters) {
      if (typeof adapter.getOAuthProviderIdForTool === 'function') {
        const identifier = adapter.getOAuthProviderIdForTool(toolId);
        if (identifier) {
          return identifier;
        }
      }
    }

    return undefined;
  }

  async getTool(toolId: string): Promise<ProviderTool | undefined> {
    if (!this.toolCache) {
      await this.refreshToolCache();
    }

    return this.toolCache?.get(toolId);
  }

  async findTool(identifier: string): Promise<ProviderTool | undefined> {
    if (!identifier) {
      return undefined;
    }

    const direct = await this.getTool(identifier);
    if (direct) {
      return direct;
    }

    const normalizedCandidate = this.safeNormalizeToolName(identifier);
    const lowerCandidate = identifier.toLowerCase();
    const allTools = await this.getAllProviderTools();

    for (const tool of allTools) {
      if (tool.name === identifier) {
        return tool;
      }

      if (tool.displayName?.toLowerCase() === lowerCandidate) {
        return tool;
      }

      const humanReadable = (tool as any).humanReadableName;
      if (typeof humanReadable === 'string' && humanReadable.toLowerCase() === lowerCandidate) {
        return tool;
      }

      if (!normalizedCandidate) {
        continue;
      }

      if (tool.normalizedName === normalizedCandidate) {
        return tool;
      }

      if (tool.name?.endsWith(`:${normalizedCandidate}`)) {
        return tool;
      }

      if (tool.providerId) {
        try {
          const derivedId = buildToolId(tool.providerId, normalizedCandidate);
          if (tool.name === derivedId) {
            return tool;
          }
        } catch {
          // Ignore invalid derived ids
        }
      }
    }

    return undefined;
  }

  async refreshToolCache(): Promise<void> {
    const newCache = new Map<string, ProviderTool>();

    for (const { adapter } of this.adapters) {
      const tools = await adapter.listTools();
      for (const tool of tools) {
        if (!newCache.has(tool.name)) {
          newCache.set(tool.name, tool);
        }
      }
    }

    this.toolCache = newCache;
  }

  async getToolsByCategory(category: string): Promise<ProviderTool[]> {
    const tools = await this.getAllProviderTools();
    return tools.filter(
      tool => Array.isArray(tool.categories) && tool.categories.includes(category)
    );
  }

  private async resolveProvider(
    providerId: string
  ): Promise<{ entry: ProviderEntry; normalizedProviderId: string }> {
    const normalizedTarget = normalizeProviderId(providerId);
    const entries = await this.collectProviderEntries();

    const entry = entries.find(candidate => {
      const descriptorId = candidate.descriptor.id;
      const originalId = candidate.descriptor.originalId;
      return (
        descriptorId === providerId ||
        normalizeProviderId(descriptorId) === normalizedTarget ||
        originalId === providerId ||
        normalizeProviderId(originalId) === normalizedTarget
      );
    });
    if (!entry) {
      throw new Error(`Provider ${providerId} not found`);
    }

    const normalizedProviderId = normalizeProviderId(entry.descriptor.id);
    return { entry, normalizedProviderId };
  }

  private extractProviderFromToolId(toolId: string): string | undefined {
    const separatorIndex = toolId.indexOf(':');
    if (separatorIndex === -1) {
      return undefined;
    }

    const providerSegment = toolId.slice(0, separatorIndex);
    return providerSegment ? normalizeProviderId(providerSegment) : undefined;
  }

  private async collectProviderEntries(): Promise<ProviderEntry[]> {
    const entries: ProviderEntry[] = [];

    for (const { type, adapter } of this.adapters) {
      const providerDescriptors = await adapter.getProviderDescriptors();
      providerDescriptors.forEach(descriptor => {
        entries.push({
          descriptor: {
            ...descriptor,
            type: descriptor.type || type,
          },
          adapter,
        });
      });
    }

    return entries;
  }

  private safeNormalizeToolName(value: string): string | undefined {
    try {
      return normalizeToolName(value);
    } catch {
      const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, '');
      return normalized || undefined;
    }
  }
}
