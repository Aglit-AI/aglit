import { CallToolResult } from '@aglit-ai/types';
import { container, inject, injectable } from 'tsyringe';
import { truncateToolOutput } from '../../utils/tool-output-truncator';
import { FileStorageManager } from '../core/file-storage-manager';
import {
  ProviderDescriptor,
  ProviderTool,
  ToolExecutionContext,
  ToolProviderAdapter,
  normalizeProviderId,
  normalizeToolName,
  buildToolId,
} from './tool-provider-types';
import { OAuthManager } from './tools/auth/oauth-manager';
import { AgentBuilderProvider } from './tools/providers/agent-builder/agent-builder-provider';
import { AppleProvider } from './tools/providers/apple/apple-provider';
import { BrowserBuilderProvider } from './tools/providers/browser-builder/browser-builder-provider';
import { BrowserProvider } from './tools/providers/browser/browser-provider';
import { GitHubProvider } from './tools/providers/github/github-provider';
import { GoogleProvider } from './tools/providers/google/google-provider';
import { SystemToolsProvider } from './tools/providers/system/system-tools';
import { TerminalBuilderProvider } from './tools/providers/terminal-builder/terminal-builder-provider';
import { TerminalProvider } from './tools/providers/terminal/terminal-provider';

const FIRST_PARTY_META_PROVIDERS = new Set(['AgentBuilder', 'BrowserBuilder', 'TerminalBuilder', 'System']);

const PROVIDER_CANONICAL_MAP: Record<string, string> = {
  'browser-provider': 'browser',
  'terminal-provider': 'terminal',
  'apple-provider': 'apple',
  'GitHub': 'github',
  'Google Workspace': 'google-workspace',
};

/**
 * Contract implemented by first-party tool providers.
 */
export interface FirstPartyToolProvider {
  name: string;
  requiresAuth: boolean;
  getTools(): ProviderTool[];
  executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult>;
}

export type RegisteredTool = ProviderTool & {
  execute: (args: Record<string, any>, context: ToolExecutionContext) => Promise<CallToolResult>;
};

@injectable()
export class FirstPartyToolsProviderService implements ToolProviderAdapter {
  private initialized = false;
  private tools = new Map<string, RegisteredTool>();
  private providers = new Map<string, FirstPartyToolProvider>();
  private toolToProviderId = new Map<string, string>();
  private aliasToToolName = new Map<string, string>();

  private normalizedToCanonical = new Map<string, string>();
  private canonicalToNormalized = new Map<string, string>();

  private registerAlias(alias: string | undefined, canonicalName: string): void {
    if (!alias) return;
    this.aliasToToolName.set(alias.toLowerCase(), canonicalName);
  }

  private resolveCanonicalProviderId(originalId: string): { canonical: string; normalized: string } {
    // All first-party tools should be under the '1p' provider
    const canonical = '1p';
    const normalized = normalizeProviderId(canonical);
    return { canonical, normalized };
  }

  constructor(
    @inject('OAuthManager') private readonly oauthManager?: OAuthManager,
    @inject('AgentManagementService') private readonly agentManagementService?: any,
    @inject('StorageManager') private readonly storageManager?: FileStorageManager,
  ) {}

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) {
      return;
    }

    await this.initializeProviders();
    this.initialized = true;
  }

  private async initializeProviders(): Promise<void> {
    const providerClasses = [
      BrowserProvider,
      GoogleProvider,
      GitHubProvider,
      AppleProvider,
      TerminalProvider,
      AgentBuilderProvider,
      BrowserBuilderProvider,
      TerminalBuilderProvider,
      SystemToolsProvider,
    ];

    for (const ProviderClass of providerClasses) {
      const provider = container.resolve(ProviderClass as any) as FirstPartyToolProvider;
      await this.registerProvider(provider);
    }
  }

  private async registerProvider(provider: FirstPartyToolProvider): Promise<void> {
    const originalProviderId = provider.name;
    const { canonical: canonicalProviderId, normalized: normalizedProviderId } = this.resolveCanonicalProviderId(originalProviderId);

    this.providers.set(normalizedProviderId, provider);
    this.normalizedToCanonical.set(normalizedProviderId, canonicalProviderId);
    this.canonicalToNormalized.set(normalizeProviderId(canonicalProviderId), normalizedProviderId);
    this.canonicalToNormalized.set(normalizeProviderId(originalProviderId), normalizedProviderId);
    for (const [legacyProviderId, mappedCanonical] of Object.entries(PROVIDER_CANONICAL_MAP)) {
      if (mappedCanonical === canonicalProviderId) {
        this.canonicalToNormalized.set(normalizeProviderId(legacyProviderId), normalizedProviderId);
      }
    }

    for (const tool of provider.getTools()) {
      const displayName = tool.displayName || tool.name;
      const normalizedName = normalizeToolName(tool.name || displayName);

      // Build new-style tool ID: 1p_<tool_name>
      const toolId = buildToolId('1p', normalizedName);
      const canonicalName = toolId;  // Use the new tool ID as the canonical name

      if (this.tools.has(canonicalName)) {
        throw new Error(`Duplicate tool registration detected for ${canonicalName}`);
      }

      const shortDescription = tool.shortDescription || tool.description?.slice(0, 100) || '';

      const registered: RegisteredTool = {
        ...tool,
        id: normalizedName,  // Keep stable ID for agent access checks
        name: canonicalName,  // Full tool ID for execution
        displayName: tool.displayName || tool.name, // Legacy tools use to populate name
        providerId: "1p",
        shortDescription,
        requiresAuth: tool.requiresAuth ?? provider.requiresAuth,
        execute: async (args: Record<string, any>, context: ToolExecutionContext) => {
          let finalArgs = args;

          if (context?.toolContext?.fixedInputs) {
            finalArgs = {
              ...args,
              ...context.toolContext.fixedInputs,
            };
          }

          const providerIdLower = (tool.providerId || '').toLowerCase();
          const shouldInjectBrowserProfile = providerIdLower.includes('browser');
          const shouldInjectTerminalProfile = providerIdLower.includes('terminal');

          if ((shouldInjectBrowserProfile || shouldInjectTerminalProfile) && context?.agentId && this.agentManagementService) {
            try {
              const agent = await this.agentManagementService.getAgent(context.agentId);
              if (agent?.security) {
                if (shouldInjectBrowserProfile && agent.security.browserProfileId && !finalArgs.browserProfileId) {
                  finalArgs = {
                    ...finalArgs,
                    browserProfileId: agent.security.browserProfileId,
                  };
                }

                if (shouldInjectTerminalProfile && agent.security.terminalProfileId && !finalArgs.terminalProfileId) {
                  finalArgs = {
                    ...finalArgs,
                    terminalProfileId: agent.security.terminalProfileId,
                  };
                }
              }
            } catch (error) {
              console.warn(`⚠️ [FirstPartyTools] Failed to inject agent profile settings: ${error}`);
            }
          }

          if (tool.validateArgs) {
            tool.validateArgs(finalArgs);
          }

          const result = await provider.executeTool(normalizedName, finalArgs, undefined, context);

          if (this.storageManager && context?.agentId) {
            const sessionId = context.sessionId || 'default-session';
            return truncateToolOutput(result, {
              agentId: context.agentId,
              sessionId,
              toolName: canonicalName,
              arguments: finalArgs,
              context,
              storageManager: this.storageManager,
            });
          }

          return result;
        },
      };

      this.tools.set(registered.name, registered);
      this.toolToProviderId.set(registered.name, normalizedProviderId);

      // Register aliases for compatibility
      this.registerAlias(canonicalName, registered.name);
      this.registerAlias(normalizedName, registered.name);
      this.registerAlias(`${originalProviderId}:${normalizedName}`, registered.name);
      this.registerAlias(`${canonicalProviderId}:${normalizedName}`, registered.name);
      this.registerAlias(`${normalizeProviderId(originalProviderId)}:${normalizedName}`, registered.name);
      this.registerAlias(`${normalizedProviderId}:${normalizedName}`, registered.name);
      for (const [legacyProviderId, mappedCanonical] of Object.entries(PROVIDER_CANONICAL_MAP)) {
        if (mappedCanonical === canonicalProviderId) {
          this.registerAlias(`${legacyProviderId}:${normalizedName}`, registered.name);
          this.registerAlias(`${normalizeProviderId(legacyProviderId)}:${normalizedName}`, registered.name);
          if (displayName && displayName !== normalizedName) {
            this.registerAlias(`${legacyProviderId}:${displayName}`, registered.name);
            this.registerAlias(`${normalizeProviderId(legacyProviderId)}:${displayName}`, registered.name);
          }
        }
      }
      if (displayName && displayName !== normalizedName) {
        this.registerAlias(displayName, registered.name);
        this.registerAlias(`${canonicalProviderId}:${displayName}`, registered.name);
        this.registerAlias(`${originalProviderId}:${displayName}`, registered.name);
        this.registerAlias(`${normalizeProviderId(originalProviderId)}:${displayName}`, registered.name);
      }
    }
  }

  async getProviderDescriptors(): Promise<ProviderDescriptor[]> {
    await this.ensureInitialized();

    return Array.from(this.providers.entries()).map(([normalizedId, provider]) => {
      const canonical = this.normalizedToCanonical.get(normalizedId) ?? provider.name;
      const displayName = canonical === '1p-tools'
        ? 'First-Party Tools'
        : canonical.split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');

      // Use '1p' as the provider ID for consistency with tool naming
      const providerId = canonical === '1p-tools' ? '1p' : canonical;

      return {
        id: providerId,
        displayName,
        originalId: provider.name,
        type: 'first-party',
        requiresAuth: provider.requiresAuth,
      };
    });
  }

  async listTools(): Promise<ProviderTool[]> {
    await this.ensureInitialized();

    return Array.from(this.tools.values()).map(({ execute: _execute, legacyName: _legacyName, ...tool }) => ({ ...tool }));
  }

  async executeTool(
    providerId: string,
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    await this.ensureInitialized();

    const canonicalName = this.resolveToolName(toolName, providerId);
    const tool = this.tools.get(canonicalName);
    if (!tool) {
      throw new Error(`Unknown tool ${toolName}`);
    }

    const { normalized: normalizedProviderId } = this.resolveCanonicalProviderId(providerId);
    const actualProviderId = this.toolToProviderId.get(canonicalName);
    if (!actualProviderId) {
      throw new Error(`No provider registered for tool ${toolName}`);
    }

    if (actualProviderId !== normalizedProviderId) {
      throw new Error(`Tool ${toolName} is not registered under provider ${providerId}`);
    }

    return tool.execute(args, context || {});
  }

  private resolveToolName(candidate: string, providerId: string): string {
    const normalizedCandidate = candidate.toLowerCase();
    const aliasMatch = this.aliasToToolName.get(normalizedCandidate);
    if (aliasMatch) {
      return aliasMatch;
    }

    const { canonical: canonicalProviderId, normalized: normalizedProviderId } = this.resolveCanonicalProviderId(providerId);

    const aliasKeys = [
      `${providerId}:${candidate}`,
      `${providerId}:${normalizedCandidate}`,
      `${normalizeProviderId(providerId)}:${candidate}`,
      `${normalizeProviderId(providerId)}:${normalizedCandidate}`,
      `${canonicalProviderId}:${candidate}`,
      `${canonicalProviderId}:${normalizedCandidate}`,
      `${canonicalProviderId}:${normalizeToolName(candidate)}`,
      `${normalizedProviderId}:${candidate}`,
      `${normalizedProviderId}:${normalizedCandidate}`,
      `${normalizedProviderId}:${normalizeToolName(candidate)}`,
    ];

    for (const key of aliasKeys) {
      const match = this.aliasToToolName.get(key.toLowerCase());
      if (match) {
        return match;
      }
    }

    return `${canonicalProviderId}:${candidate}`;
  }

  getOAuthProviderIdForTool(toolName: string): string | undefined {
    const providerId = this.toolToProviderId.get(toolName);
    if (!providerId) {
      return undefined;
    }

    const map: Record<string, string> = {
      'google-workspace': 'google',
      'googletools': 'google',
    };

    const normalized = normalizeProviderId(providerId);
    return map[providerId] || map[normalized] || undefined;
  }
}
