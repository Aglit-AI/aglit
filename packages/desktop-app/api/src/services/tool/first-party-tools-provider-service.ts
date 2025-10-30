import { CallToolResult } from '@aglit-ai/types';
import { container, inject, injectable } from 'tsyringe';
import { truncateToolOutput } from '../../utils/tool-output-truncator';
import { FileStorageManager } from '../core/file-storage-manager';
import { OAuthManager } from './auth/oauth-manager';
type ProviderCtor = new (...args: any[]) => FirstPartyToolProvider;
type ProviderLoader = () => Promise<ProviderCtor>;
import {
  ProviderDescriptor,
  ProviderTool,
  ToolExecutionContext,
  ToolProviderAdapter,
  normalizeProviderId,
  deriveProviderMetadata,
} from './tool-provider-types';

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

  private static readonly CORE_CATEGORIES = ['System', 'Browser', 'App', 'Shell'] as const;
  private static readonly PROVIDER_CATEGORY_MAP: Record<string, (typeof FirstPartyToolsProviderService.CORE_CATEGORIES)[number]> = {
    system: 'System',
    asset: 'System',
    agent: 'System',
    agentbuilder: 'System',
    app: 'App',
    appbuilder: 'System',
    apple: 'App',
    browser: 'Browser',
    browserbuilder: 'System',
    chatbuilder: 'System',
    containerbuilder: 'System',
    desktop: 'App',
    google: 'App',
    'google-workspace': 'App',
    github: 'App',
    terminal: 'Shell',
    mobile: 'App',
  };

  constructor(
    @inject('OAuthManager') private readonly oauthManager?: OAuthManager,
    @inject('AgentManagementService') private readonly agentManagementService?: any,
    @inject('StorageManager') private readonly storageManager?: FileStorageManager
  ) {}

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) {
      return;
    }

    await this.initializeProviders();
    this.initialized = true;
  }

  private async initializeProviders(): Promise<void> {
    const providerLoaders: ProviderLoader[] = [
      async () =>
        (await import('./first-party-providers/browser/browser-provider')).BrowserProvider,
      async () => (await import('./first-party-providers/google/google-provider')).GoogleProvider,
      async () => (await import('./first-party-providers/github/github-provider')).GitHubProvider,
      async () => (await import('./first-party-providers/apple/apple-provider')).AppleProvider,
      async () =>
        (await import('./first-party-providers/desktop/desktop-provider')).DesktopProvider,
      async () =>
        (await import('./first-party-providers/app/app-provider')).AppProvider,
      async () =>
        (await import('./first-party-providers/mobile/mobile-provider')).MobileProvider,
      async () =>
        (await import('./first-party-providers/terminal/terminal-provider')).TerminalProvider,
      async () =>
        (await import('./first-party-providers/agent-builder/agent-builder-provider'))
          .AgentBuilderProvider,
      async () =>
        (await import('./first-party-providers/browser-builder/browser-builder-provider'))
          .BrowserBuilderProvider,
      async () =>
        (await import('./first-party-providers/container-builder/container-builder-provider'))
          .ContainerBuilderProvider,
      async () =>
        (await import('./first-party-providers/chat-builder/chat-builder-provider'))
          .ChatBuilderProvider,
      async () => (await import('./first-party-providers/system/system-tools')).SystemToolsProvider,
      async () => (await import('./first-party-providers/asset/asset-provider')).AssetProvider,
    ];

    for (const loadProvider of providerLoaders) {
      let ProviderClass: ProviderCtor | null = null;
      try {
        ProviderClass = await loadProvider();
      } catch (loadError) {
        console.warn('⚠️ [FirstPartyTools] Failed to load provider module:', loadError);
        continue;
      }

      if (!ProviderClass) {
        continue;
      }

      try {
        const provider = container.resolve(ProviderClass as any) as FirstPartyToolProvider;
        await this.registerProvider(provider);
      } catch (error) {
        const providerName = ProviderClass?.name || 'UnknownProvider';
        console.warn(`⚠️ [FirstPartyTools] Skipping provider ${providerName}:`, error);
      }
    }
  }

  private async registerProvider(provider: FirstPartyToolProvider): Promise<void> {
    const providerKey = this.normalizeFirstPartyProvider(provider.name);
    this.providers.set(providerKey, provider);

    for (const tool of provider.getTools()) {
      const toolId = tool.id;
      if (!toolId || typeof toolId !== 'string') {
        throw new Error(`Tool from provider ${provider.name} is missing an id`);
      }

      if (!toolId.startsWith('1p_')) {
        throw new Error(`First-party tool ids must start with '1p_': ${toolId}`);
      }

      if (this.tools.has(toolId)) {
        throw new Error(`Duplicate tool registration detected for ${toolId}`);
      }

      const shortDescription = tool.shortDescription || tool.description?.slice(0, 100) || '';
      const displayName = tool.displayName || this.deriveDisplayName(toolId, provider.name);
      const categories = this.buildCategoriesForTool(providerKey, tool);

      const derivedMetadata = deriveProviderMetadata(toolId);
      const providerType = tool.providerType ?? derivedMetadata.providerType;
      const providerName = tool.providerName ?? derivedMetadata.providerName;
      const providerId = tool.providerId ?? providerType;

      const registered: RegisteredTool = {
        ...tool,
        id: toolId,
        name: toolId,
        displayName,
        providerType,
        providerName,
        providerId,
        shortDescription,
        browserStreamLabel: (tool as any).browserStreamLabel,
        requiresAuth: tool.requiresAuth ?? provider.requiresAuth,
        categories,
        metadata: {
          ...(tool.metadata ?? {}),
          firstPartyProvider: providerKey,
        },
        execute: async (args: Record<string, any>, context: ToolExecutionContext) => {
          let finalArgs = args;

          if (context?.toolContext?.fixedInputs) {
            finalArgs = {
              ...args,
              ...context.toolContext.fixedInputs,
            };
          }

          const providerIdLower = (tool.providerId || provider.name || '').toLowerCase();
          const shouldInjectBrowserProfile = providerIdLower.includes('browser');
          const shouldInjectTerminalProfile = providerIdLower.includes('terminal');

          const toolSecurity =
            tool.security && typeof tool.security === 'object'
              ? (tool.security as { browserProfileId?: string; terminalProfileId?: string })
              : undefined;

          if (shouldInjectBrowserProfile && toolSecurity?.browserProfileId && !finalArgs.browserProfileId) {
            finalArgs = {
              ...finalArgs,
              browserProfileId: toolSecurity.browserProfileId,
            };
          }

          if (shouldInjectTerminalProfile && toolSecurity?.terminalProfileId && !finalArgs.terminalProfileId) {
            finalArgs = {
              ...finalArgs,
              terminalProfileId: toolSecurity.terminalProfileId,
            };
          }

          if (
            (shouldInjectBrowserProfile || shouldInjectTerminalProfile) &&
            context?.agentId &&
            this.agentManagementService
          ) {
            try {
              const agent = await this.agentManagementService.getAgent(context.agentId);
              if (agent?.security) {
                if (
                  shouldInjectBrowserProfile &&
                  agent.security.browserProfileId &&
                  !finalArgs.browserProfileId
                ) {
                  finalArgs = {
                    ...finalArgs,
                    browserProfileId: agent.security.browserProfileId,
                  };
                }

                if (
                  shouldInjectTerminalProfile &&
                  agent.security.terminalProfileId &&
                  !finalArgs.terminalProfileId
                ) {
                  finalArgs = {
                    ...finalArgs,
                    terminalProfileId: agent.security.terminalProfileId,
                  };
                }
              }
            } catch (error) {
              console.warn(
                `⚠️ [FirstPartyTools] Failed to inject agent profile settings: ${error}`
              );
            }
          }

          if (tool.validateArgs) {
            tool.validateArgs(finalArgs);
          }

          const result = await provider.executeTool(toolId, finalArgs, undefined, context);

          if (this.storageManager && context?.agentId) {
            const sessionId = context.sessionId || 'default-session';
            return truncateToolOutput(result, {
              agentId: context.agentId,
              sessionId,
              toolName: toolId,
              arguments: finalArgs,
              context,
              storageManager: this.storageManager,
            });
          }

          return result;
        },
      };

      this.tools.set(registered.id, registered);
      this.toolToProviderId.set(registered.id, providerKey);
    }
  }

  async getProviderDescriptors(): Promise<ProviderDescriptor[]> {
    await this.ensureInitialized();

    // Return a single unified descriptor for all first-party tools
    return [
      {
        id: '1p',
        displayName: 'First-Party Tools',
        originalId: '1p',
        type: 'first-party',
        requiresAuth: false, // Individual tools may require auth, but not the provider itself
      },
    ];
  }

  async listTools(): Promise<ProviderTool[]> {
    await this.ensureInitialized();

    return Array.from(this.tools.values()).map(({ execute: _execute, ...tool }) => ({ ...tool }));
  }

  async executeTool(
    providerId: string,
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    await this.ensureInitialized();

    if (!toolName.startsWith('1p_')) {
      throw new Error(`Unsupported first-party tool id: ${toolName}`);
    }

    const tool = this.tools.get(toolName);
    if (!tool) {
      throw new Error(`Unknown tool ${toolName}`);
    }

    const normalizedProviderId = normalizeProviderId(providerId);
    if (normalizedProviderId !== '1p') {
      throw new Error(`Unsupported provider ${providerId} for first-party tools`);
    }

    const actualProviderId = this.toolToProviderId.get(toolName);
    if (!actualProviderId) {
      throw new Error(`No provider registered for tool ${toolName}`);
    }

    return tool.execute(args, context || {});
  }

  getOAuthProviderIdForTool(toolName: string): string | undefined {
    const providerId = this.toolToProviderId.get(toolName);
    if (!providerId) {
      return undefined;
    }

    const map: Record<string, string> = {
      'google-workspace': 'google',
      googletools: 'google',
    };

    const normalized = normalizeProviderId(providerId);
    return map[providerId] || map[normalized] || undefined;
  }

  private deriveDisplayName(toolId: string, providerName: string): string {
    const parts = toolId.split('_');
    if (parts.length >= 3 && parts[0] === '1p') {
      const providerPart = parts[1];
      const toolPart = parts.slice(2).join('_');
      return `${this.titleCase(toolPart)}`;
    }

    if (parts.length >= 2 && parts[0] === '1p') {
      return `${this.titleCase(parts[1])}`;
    }

    return `${this.titleCase(toolId)}`;
  }

  private titleCase(value: string): string {
    return value
      .split(/[_\s-]+/)
      .filter(Boolean)
      .map(word => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }

  private normalizeFirstPartyProvider(name: string): string {
    if (!name || typeof name !== 'string') {
      throw new Error('First-party provider name is required');
    }

    const normalized = name.trim().toLowerCase();
    if (normalized.includes('_') || normalized.includes(' ')) {
      throw new Error(
        `First-party provider names must be a single word without underscores: ${name}`
      );
    }

    return normalized;
  }

  private buildCategoriesForTool(providerKey: string, tool: ProviderTool): string[] {
    const categories = new Set<string>();

    if (Array.isArray(tool.categories)) {
      tool.categories.forEach(category => {
        if (typeof category === 'string' && category.trim()) {
          categories.add(category.trim());
        }
      });
    }

    const derived = deriveProviderMetadata(tool.id);
    const providerType = tool.providerType ?? derived.providerType;
    const providerName = (tool.providerName ?? derived.providerName).toLowerCase();

    // Remove redundant layout categories
    ['Browser', 'Shell', 'App'].forEach(tag => categories.delete(tag));

    const baseCategory = this.getCoreCategoryForTool(providerKey, tool);
    categories.delete(baseCategory);

    if (providerName === 'apple') {
      categories.add('Apple');
    } else if (providerType === '1p') {
      categories.add('Core');
    }

    return Array.from(categories);
  }

  private getCoreCategoryForTool(providerKey: string, tool: ProviderTool): (typeof FirstPartyToolsProviderService.CORE_CATEGORIES)[number] {
    const fromToolId = this.getCategoryFromToolId(tool.id);
    if (fromToolId) {
      return fromToolId;
    }

    const mapped = FirstPartyToolsProviderService.PROVIDER_CATEGORY_MAP[providerKey];
    if (mapped) {
      return mapped;
    }

    return 'App';
  }

  private getCategoryFromToolId(toolId: string | undefined): (typeof FirstPartyToolsProviderService.CORE_CATEGORIES)[number] | undefined {
    if (!toolId || typeof toolId !== 'string') {
      return undefined;
    }

    const parts = toolId.split('_').filter(Boolean);
    if (parts.length < 2) {
      return undefined;
    }

    if (parts[0] !== '1p') {
      return undefined;
    }

    const providerSegment = parts[1];
    const mapped = FirstPartyToolsProviderService.PROVIDER_CATEGORY_MAP[providerSegment];
    if (mapped) {
      return mapped;
    }

    return undefined;
  }
}
