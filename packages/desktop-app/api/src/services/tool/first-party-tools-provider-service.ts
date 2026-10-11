import { CallToolResult, getToolSchema, getAllToolIds } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import { incrementToolsUsedCount } from '../chat/chat-orchestrator-service';
import {
  ProviderDescriptor,
  ProviderTool,
  ToolExecutionContext,
  ToolProviderAdapter,
  deriveProviderMetadata,
  normalizeProviderId,
} from './tool-provider-types';
type ProviderCtor = new (...args: any[]) => FirstPartyToolProvider;
type ProviderLoader = () => Promise<ProviderCtor>;

import type { ToolsProviderService } from './tools-provider-service';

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
    context?: ToolExecutionContext
  ): Promise<CallToolResult>;
  /** Optional method to receive reference to ToolsProviderService after initialization */
  setToolsProviderService?(service: ToolsProviderService): void;
  /** Optional method to compute preview metadata before tool execution */
  getToolPreview?(
    toolName: string,
    args: Record<string, any>,
    sessionId?: string
  ): Record<string, any> | null;
}

/** Context for preview computation */
export interface PreviewContext {
  sessionId?: string;
  agentId?: string;
}

export type RegisteredTool = ProviderTool & {
  execute: (args: Record<string, any>, context: ToolExecutionContext) => Promise<CallToolResult>;
};

const hasOwn = (value: Record<string, any>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

export const applyRemoteBackgroundDefaults = (
  toolId: string,
  args: Record<string, any>,
  context?: ToolExecutionContext
): Record<string, any> => {
  if (!context?.isRemoteSession) {
    return args;
  }

  const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : undefined;
  const isBrowserLaunch =
    (toolId === 'p1_browser' && (action === 'navigate' || action === 'open_tab')) ||
    toolId === 'p1_browser_navigate' ||
    toolId === 'p1_browser_open_tab';
  if (isBrowserLaunch) {
    const hasBrowserFocusPreference =
      hasOwn(args, 'openInBackground') || hasOwn(args, 'background') || hasOwn(args, 'active');
    if (!hasBrowserFocusPreference) {
      return {
        ...args,
        openInBackground: true,
      };
    }
  }

  const isDesktopOpen =
    (toolId === 'p1_desktop' && action === 'open') || toolId === 'p1_desktop_open';
  if (isDesktopOpen) {
    const hasDesktopFocusPreference =
      hasOwn(args, 'activateApp') || hasOwn(args, 'activate') || hasOwn(args, 'background');
    if (!hasDesktopFocusPreference) {
      return {
        ...args,
        activateApp: false,
      };
    }
  }

  return args;
};

@singleton()
export class FirstPartyToolsProviderService implements ToolProviderAdapter {
  private static readonly DISABLED_FIRST_PARTY_TOOL_IDS = new Set<string>([]);
  private initialized = false;
  private initializing: Promise<void> | null = null;
  private tools = new Map<string, RegisteredTool>();
  private providers = new Map<string, FirstPartyToolProvider>();
  private toolsProviderService?: ToolsProviderService;
  private toolToProviderId = new Map<string, string>();

  private static readonly CORE_CATEGORIES = ['System', 'Browser', 'App', 'Shell'] as const;
  // Match the CommonJS cache invalidated by tool HMR. Dynamic import retains
  // its module namespace after require.cache eviction and reloads stale classes.
  private static readonly PROVIDER_SPECS: Array<{
    key: string;
    matchPaths: string[];
    loader: ProviderLoader;
  }> = [
    {
      key: 'codex-computer',
      matchPaths: ['codex-computer'],
      loader: async () => require('./first-party-providers/codex-computer/codex-computer-provider').CodexComputerProvider,
    },
    {
      key: 'browser',
      matchPaths: ['browser'],
      loader: async () =>
        require('./first-party-providers/browser/browser-provider').BrowserProvider,
    },
    {
      key: 'apple',
      matchPaths: ['app/apple'],
      // Apple tools (Calendar, Reminders, Notes, etc.) are macOS-only; skip on other platforms
      // to avoid loading osascript/JXA dependencies that don't exist on Windows/Linux.
      loader:
        process.platform === 'darwin'
          ? async () => require('./first-party-providers/app/apple/apple-provider').AppleProvider
          : async () => null as any,
    },
    {
      key: 'desktop',
      matchPaths: ['desktop'],
      loader: async () =>
        require('./first-party-providers/desktop/desktop-provider').DesktopProvider,
    },
    {
      key: 'iphone',
      matchPaths: ['iphone'],
      loader: async () => require('./first-party-providers/iphone/iphone-provider').IphoneProvider,
    },
    {
      key: 'android',
      matchPaths: ['android'],
      loader: async () =>
        require('./first-party-providers/android/android-provider').AndroidProvider,
    },
    {
      key: 'file',
      matchPaths: ['file'],
      loader: async () => require('./first-party-providers/file/file-provider').FileProvider,
    },
    {
      key: 'draw',
      matchPaths: ['draw'],
      loader: async () => require('./first-party-providers/draw/draw-provider').DrawProvider,
    },
    {
      key: 'music',
      matchPaths: ['music'],
      loader: async () => require('./first-party-providers/music/music-provider').MusicProvider,
    },
    {
      key: 'pdf',
      matchPaths: ['pdf'],
      loader: async () => require('./first-party-providers/pdf/pdf-provider').PdfProvider,
    },
    {
      key: 'terminal',
      matchPaths: ['terminal'],
      loader: async () =>
        require('./first-party-providers/terminal/terminal-provider').TerminalProvider,
    },
    {
      key: 'agentbuilder',
      matchPaths: ['system/agent-builder-provider'],
      loader: async () =>
        require('./first-party-providers/system/agent-builder-provider').AgentBuilderProvider,
    },
    {
      key: 'system',
      matchPaths: ['system/system-tools', 'system/tools'],
      loader: async () =>
        require('./first-party-providers/system/system-tools').SystemToolsProvider,
    },
    {
      key: 'modelmanagement',
      matchPaths: ['model-management'],
      loader: async () =>
        require('./first-party-providers/model-management/model-management-provider')
          .ModelManagementProvider,
    },
    {
      key: 'custom',
      matchPaths: ['custom'],
      loader: async () => require('./first-party-providers/custom/custom-provider').CustomProvider,
    },
    {
      key: 'tv',
      matchPaths: ['tv'],
      loader: async () => require('./first-party-providers/tv/tv-provider').TvProvider,
    },
    {
      key: 'printers',
      matchPaths: ['printers'],
      loader: async () =>
        require('./first-party-providers/printers/printers-provider').PrintersProvider,
    },
    {
      key: 'smart-home',
      matchPaths: ['smart-home'],
      loader: async () =>
        require('./first-party-providers/smart-home/smart-home-provider').SmartHomeProvider,
    },
  ];
  private static readonly PROVIDER_CATEGORY_MAP: Record<
    string,
    (typeof FirstPartyToolsProviderService.CORE_CATEGORIES)[number]
  > = {
    system: 'System',
    asset: 'System',
    agent: 'System',
    agentbuilder: 'System',
    appbuilder: 'System',
    apple: 'App',
    browser: 'Browser',
    browserprofilebuilder: 'System',
    chatbuilder: 'System',
    terminalprofilebuilder: 'System',
    desktopappprofilebuilder: 'System',
    desktop: 'App',
    file: 'System',
    draw: 'App',
    image: 'App',
    music: 'App',
    pdf: 'System',
    modelmanagement: 'System',
    terminal: 'Shell',
    mobile: 'App',
    tv: 'App',
    printers: 'App',
    custom: 'System',
    // 'osa-browser': 'Browser', // Removed - OSA browser is now integrated into the unified BrowserProvider
  };

  constructor(@inject('AgentManagementService') private readonly agentManagementService?: any) {}

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) {
      return;
    }

    if (this.initializing) {
      await this.initializing;
      return;
    }

    this.initializing = (async () => {
      await this.initializeProviders();
      this.initialized = true;
    })();

    try {
      await this.initializing;
    } finally {
      this.initializing = null;
    }
  }

  private async initializeProviders(): Promise<void> {
    // Reset caches in case a previous initialization attempt partially succeeded.
    this.tools.clear();
    this.providers.clear();
    this.toolToProviderId.clear();

    // Load all provider modules in parallel (the slow I/O part)
    const loadResults = await Promise.all(
      FirstPartyToolsProviderService.PROVIDER_SPECS.map(async spec => {
        try {
          const ProviderClass = await spec.loader();
          return { spec, ProviderClass };
        } catch (loadError) {
          console.error(
            `⚠️ [FirstPartyTools] Failed to load provider module ${spec.key}:`,
            loadError
          );
          return { spec, ProviderClass: null };
        }
      })
    );

    // Register providers sequentially (avoids race conditions with shared state)
    for (const { spec, ProviderClass } of loadResults) {
      if (!ProviderClass) {
        continue;
      }

      try {
        const provider = container.resolve(ProviderClass as any) as FirstPartyToolProvider;
        await this.registerProvider(provider);
      } catch (error) {
        const providerName = ProviderClass?.name || 'UnknownProvider';
        console.error(`⚠️ [FirstPartyTools] Skipping provider ${providerName}:`, error);
      }
    }

    // Validate that all schema-defined p1_* tools are registered (schema is SSOT)
    // Skip tools marked as isRemoteMCPOnly - they're only exposed via remote MCP server
    const validToolIds = getAllToolIds();
    const missingTools = validToolIds.filter((id: string) => {
      if (!id.startsWith('p1_')) return false;
      if (FirstPartyToolsProviderService.DISABLED_FIRST_PARTY_TOOL_IDS.has(id)) return false;
      if (this.tools.has(id)) return false;
      // Skip remote-MCP-only tools - they're handled by the remote MCP router, not first-party providers
      const schema = getToolSchema(id);
      if (schema?.isRemoteMCPOnly) return false;
      return true;
    });

    if (missingTools.length > 0) {
      const missingMessage = `Missing tool implementations: ${missingTools.join(', ')}`;
      const shouldFailFast = process.env.AGLIT_STRICT_TOOL_REGISTRATION === '1';
      if (shouldFailFast) {
        console.error(
          `❌ [FirstPartyTools] Schema-defined tools NOT registered:\n  ${missingTools.join('\n  ')}`
        );
        throw new Error(missingMessage);
      }

      // Keep the first-party provider available with the tools that are present.
      // A single missing/deprecated schema entry should not make all p1_* tools unavailable.
      console.error(
        `⚠️ [FirstPartyTools] ${missingMessage}. Continuing with partial first-party tool registry.`
      );
    }

    console.log(`✅ [FirstPartyTools] All ${this.tools.size} schema tools registered`);
  }

  public async reloadProvidersForPaths(changedFiles: string[]): Promise<string[]> {
    await this.ensureInitialized();
    if (!changedFiles.length) {
      return [];
    }

    const normalizedFiles = changedFiles.map(file => file.replace(/\\/g, '/'));
    const matchedSpecs = FirstPartyToolsProviderService.PROVIDER_SPECS.filter(spec =>
      normalizedFiles.some(file =>
        spec.matchPaths.some(match => file.includes(`/first-party-providers/${match}`))
      )
    );

    if (!matchedSpecs.length) {
      return [];
    }

    const reloaded: string[] = [];
    for (const spec of matchedSpecs) {
      try {
        await this.reloadProvider(spec);
        reloaded.push(spec.key);
      } catch (error) {
        console.error(`⚠️ [FirstPartyTools] Failed to reload provider ${spec.key}:`, error);
      }
    }

    return reloaded;
  }

  /**
   * Propagate ToolsProviderService reference to all registered first-party providers
   * that implement setToolsProviderService (e.g., SystemToolsProvider for list_tools).
   * This should be called by ToolsProviderService after construction.
   */
  public injectToolsProviderService(service: ToolsProviderService): void {
    this.toolsProviderService = service;
    for (const provider of this.providers.values()) {
      if (typeof provider.setToolsProviderService === 'function') {
        provider.setToolsProviderService(service);
      }
    }
  }

  private async registerProvider(provider: FirstPartyToolProvider): Promise<void> {
    // Providers can initialize after injection or be replaced during hot reload.
    // Bind the runtime before exposing their tools to execution.
    if (this.toolsProviderService && typeof provider.setToolsProviderService === 'function') {
      provider.setToolsProviderService(this.toolsProviderService);
    }
    const providerKey = this.normalizeFirstPartyProvider(provider.name);
    this.providers.set(providerKey, provider);

    const toolsFromProvider = provider.getTools();
    console.log(
      `📦 [FirstPartyTools] Registering ${toolsFromProvider.length} tools from ${provider.name}`
    );

    for (const tool of toolsFromProvider) {
      const toolId = tool.id;
      if (!toolId || typeof toolId !== 'string') {
        throw new Error(`Tool from provider ${provider.name} is missing an id`);
      }

      if (!toolId.startsWith('p1_')) {
        throw new Error(`First-party tool ids must start with 'p1_': ${toolId}`);
      }

      if (FirstPartyToolsProviderService.DISABLED_FIRST_PARTY_TOOL_IDS.has(toolId)) {
        console.log(`🚫 [FirstPartyTools] Skipping disabled tool ${toolId}`);
        continue;
      }

      if (this.tools.has(toolId)) {
        const existingProvider = this.toolToProviderId.get(toolId);
        if (existingProvider === providerKey) {
          console.warn(
            `⚠️ [FirstPartyTools] Skipping duplicate tool registration for ${toolId} (provider=${providerKey})`
          );
        } else {
          console.warn(
            `⚠️ [FirstPartyTools] Duplicate tool id ${toolId} from provider ${providerKey}; keeping existing provider ${existingProvider ?? 'unknown'}`
          );
        }
        continue;
      }

      // Validate tool exists in YAML schema (source of truth)
      const validToolIds = getAllToolIds();

      if (!validToolIds.includes(toolId as any)) {
        // Skip tools not in schema - these should be consolidated
        console.log(`⚠️ [FirstPartyTools] Skipping ${toolId} - not in schema`);
        continue;
      }

      // Debug: log memory tools registration
      if (toolId.includes('memory')) {
        console.log(`✅ [FirstPartyTools] Registering memory tool: ${toolId}`);
      }

      // Prefer spec-backed metadata when available to avoid drift between runtime
      // tool implementations and the generated schemas in @aglit-ai/types.
      const specSchema = getToolSchema(toolId);

      const description = specSchema?.description || tool.description || '';
      const displayName =
        specSchema?.displayName ||
        tool.displayName ||
        this.deriveDisplayName(toolId, provider.name);
      const shortDescription = this.deriveShortDescription(description);
      const categories = specSchema?.categories || this.buildCategoriesForTool(providerKey, tool);

      const derivedMetadata = deriveProviderMetadata(toolId);
      const providerType = tool.providerType ?? derivedMetadata.providerType;
      const providerName = tool.providerName ?? derivedMetadata.providerName;
      const providerId = tool.providerId ?? providerType;

      const registered: RegisteredTool = {
        ...tool,
        id: toolId,
        name: toolId,
        displayName,
        description,
        providerType,
        providerName,
        providerId,
        shortDescription,
        browserStreamLabel: (tool as any).browserStreamLabel,
        requiresAuth: tool.requiresAuth ?? provider.requiresAuth,
        categories,
        inputSchema: (specSchema?.inputSchema ?? tool.inputSchema) as any,
        outputSchema: (specSchema?.outputSchema ?? tool.outputSchema) as any,
        execute: async (args: Record<string, any>, context: ToolExecutionContext) => {
          let finalArgs = args;
          const needsProfileInjection = (value: unknown): boolean => {
            if (typeof value !== 'string') {
              return value == null;
            }
            const normalized = value.trim().toLowerCase();
            return normalized.length === 0 || normalized === 'default';
          };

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

          if (
            shouldInjectBrowserProfile &&
            toolSecurity?.browserProfileId &&
            needsProfileInjection(finalArgs.browserProfileId)
          ) {
            finalArgs = {
              ...finalArgs,
              browserProfileId: toolSecurity.browserProfileId,
            };
          }

          if (
            shouldInjectTerminalProfile &&
            toolSecurity?.terminalProfileId &&
            needsProfileInjection(finalArgs.terminalProfileId)
          ) {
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
              const agentSecurity =
                (agent?.securityConfig &&
                typeof agent.securityConfig === 'object' &&
                agent.securityConfig !== null
                  ? agent.securityConfig
                  : undefined) ||
                (agent?.security && typeof agent.security === 'object' && agent.security !== null
                  ? agent.security
                  : undefined);
              if (agentSecurity) {
                if (
                  shouldInjectBrowserProfile &&
                  agentSecurity.browserProfileId &&
                  needsProfileInjection(finalArgs.browserProfileId)
                ) {
                  finalArgs = {
                    ...finalArgs,
                    browserProfileId: agentSecurity.browserProfileId,
                  };
                }

                if (
                  shouldInjectTerminalProfile &&
                  agentSecurity.terminalProfileId &&
                  needsProfileInjection(finalArgs.terminalProfileId)
                ) {
                  finalArgs = {
                    ...finalArgs,
                    terminalProfileId: agentSecurity.terminalProfileId,
                  };
                }
              }
            } catch (error) {
              console.error(
                `⚠️ [FirstPartyTools] Failed to inject agent profile settings: ${error}`
              );
            }
          }

          finalArgs = applyRemoteBackgroundDefaults(toolId, finalArgs, context);

          if (tool.validateArgs) {
            tool.validateArgs(finalArgs);
          }

          const result = await provider.executeTool(toolId, finalArgs, context);

          // Tool output truncation disabled to support reading large files and images
          return result;
        },
      };

      this.tools.set(registered.id, registered);
      this.toolToProviderId.set(registered.id, providerKey);
    }
  }

  private removeProvider(providerKey: string): void {
    if (!this.providers.has(providerKey)) {
      return;
    }

    this.providers.delete(providerKey);
    for (const [toolId, mappedProvider] of this.toolToProviderId.entries()) {
      if (mappedProvider === providerKey) {
        this.toolToProviderId.delete(toolId);
        this.tools.delete(toolId);
      }
    }
  }

  private async reloadProvider(spec: { key: string; loader: ProviderLoader }): Promise<void> {
    this.removeProvider(spec.key);

    const ProviderClass = await spec.loader();
    if (!ProviderClass) {
      return;
    }

    const provider = container.resolve(ProviderClass as any) as FirstPartyToolProvider;
    await this.registerProvider(provider);
  }

  private deriveShortDescription(description: string): string {
    if (typeof description !== 'string') {
      return '';
    }

    const lines = description
      .split(/\r?\n/g)
      .map(line => line.trim())
      .filter(Boolean);
    return lines[0] || description.trim() || '';
  }

  async getProviderDescriptors(): Promise<ProviderDescriptor[]> {
    await this.ensureInitialized();

    // Return a single unified descriptor for all first-party tools
    return [
      {
        id: 'p1',
        displayName: 'First-Party Tools',
        originalId: 'p1',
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

    if (!toolName.startsWith('p1_')) {
      throw new Error(`Unsupported first-party tool id: ${toolName}`);
    }

    if (FirstPartyToolsProviderService.DISABLED_FIRST_PARTY_TOOL_IDS.has(toolName)) {
      throw new Error(`Tool ${toolName} is disabled`);
    }

    const tool = this.tools.get(toolName);
    if (!tool) {
      throw new Error(`Unknown tool ${toolName}`);
    }

    const normalizedProviderId = normalizeProviderId(providerId);
    if (normalizedProviderId !== 'p1') {
      throw new Error(`Unsupported provider ${providerId} for first-party tools`);
    }

    const actualProviderId = this.toolToProviderId.get(toolName);
    if (!actualProviderId) {
      throw new Error(`No provider registered for tool ${toolName}`);
    }

    // Track tool usage for session metrics
    if (context?.sessionId) {
      incrementToolsUsedCount(context.sessionId);
    }

    // Ensure context has a valid id
    const resolvedContext = context ?? {
      id: `tool:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    };
    if (!resolvedContext.id) {
      resolvedContext.id = `tool:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    }

    return tool.execute(args, resolvedContext);
  }

  getOAuthProviderIdForTool(_toolName: string): string | undefined {
    return undefined;
  }

  /**
   * Get preview metadata for a tool before execution.
   * Delegates to the provider's getToolPreview if available.
   */
  async getToolPreview(
    toolName: string,
    args: Record<string, any>,
    sessionId?: string
  ): Promise<Record<string, any> | null> {
    await this.ensureInitialized();

    const providerKey = this.toolToProviderId.get(toolName);
    if (!providerKey) return null;

    const provider = this.providers.get(providerKey);
    if (!provider?.getToolPreview) return null;

    try {
      return provider.getToolPreview(toolName, args, sessionId);
    } catch {
      return null;
    }
  }

  private deriveDisplayName(toolId: string, _providerName: string): string {
    const parts = toolId.split('_');
    if (parts.length >= 3 && parts[0] === 'p1') {
      // Format: p1_<provider>_<name> → "Provider: Name"
      const providerType = this.titleCase(parts[1]);
      const toolName = parts.slice(2).join('_');
      return `${providerType}: ${this.titleCase(toolName)}`;
    }

    if (parts.length >= 2 && parts[0] === 'p1') {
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
      tool.categories.forEach((category: unknown) => {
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
    } else if (providerType === 'p1') {
      categories.add('Core');
    }

    return Array.from(categories);
  }

  private getCoreCategoryForTool(
    providerKey: string,
    tool: ProviderTool
  ): (typeof FirstPartyToolsProviderService.CORE_CATEGORIES)[number] {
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

  private getCategoryFromToolId(
    toolId: string | undefined
  ): (typeof FirstPartyToolsProviderService.CORE_CATEGORIES)[number] | undefined {
    if (!toolId || typeof toolId !== 'string') {
      return undefined;
    }

    const parts = toolId.split('_').filter(Boolean);
    if (parts.length < 2) {
      return undefined;
    }

    if (parts[0] !== 'p1') {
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
