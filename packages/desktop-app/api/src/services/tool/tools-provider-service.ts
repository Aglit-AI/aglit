import { AgentToolContext, CallToolResult } from '@aglit-ai/types';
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
import {
  getSampleUtteranceTokenDelta,
  normalizeSampleUtterance,
  normalizeSampleUtterances,
  scoreSampleUtteranceSimilarity,
  stripSampleUtteranceFillers,
  SampleUtteranceConfig,
  extractUtteranceStrings,
} from './sample-utterance-utils';
import { FirstPartyToolsProviderService } from './first-party-tools-provider-service';
import { LocalToolsProviderService } from './local-tools-provider-service';
import { ThirdPartyMcpToolsProviderService } from './third-party-mcp-tools-provider-service';
import { AgentManagementService } from '../agent/agent-management-service';
import { ToolExecutionStreamingInterceptor } from './tool-execution-streaming-interceptor';
import { ToolMetricsService } from './tool-metrics-service';
import { PendingUserMessageService } from '../chat/pending-user-message-service';

/** Default max tool response size in bytes (20KB) */
export const DEFAULT_MAX_TOOL_RESPONSE_SIZE = 20480;

interface ProviderEntry {
  descriptor: ProviderDescriptor;
  adapter: ToolProviderAdapter;
}

export interface SampleUtteranceResolution {
  normalized: string | null;
  matches: ProviderTool[];
  matchType?: 'exact' | 'fuzzy' | 'pattern';
  /** Args extracted from pattern slots (e.g., {query} -> "the killers") */
  matchedArgs?: Record<string, unknown>;
  /** Fixed inputs from the sample utterance config (e.g., action: "play") */
  matchedFixedInputs?: Record<string, unknown>;
  /** Spoken overview with slots substituted (e.g., "Playing The Killers on Spotify") */
  matchedSpokenOverview?: string;
  candidates?: Array<{
    tool: ProviderTool;
    score: number;
    matchType: 'exact' | 'fuzzy' | 'pattern';
    fixedInputs?: Record<string, unknown>;
    spokenOverview?: string;
  }>;
}

@singleton()
export class ToolsProviderService {
  private readonly adapters: Array<{
    type: ProviderDescriptor['type'];
    adapter: ToolProviderAdapter;
  }>;
  private toolCache: Map<string, ProviderTool> | null = null;
  private dependencyInjectionComplete = false;

  constructor(
    @inject(FirstPartyToolsProviderService)
    private readonly firstPartyProvider: FirstPartyToolsProviderService,
    @inject(delay(() => LocalToolsProviderService))
    private readonly localProvider: LocalToolsProviderService,
    @inject(ThirdPartyMcpToolsProviderService)
    private readonly thirdPartyProvider: ThirdPartyMcpToolsProviderService,
    @inject(delay(() => AgentManagementService))
    private readonly agentManagementService: AgentManagementService,
    @inject(delay(() => ToolExecutionStreamingInterceptor))
    private readonly streamingInterceptor: ToolExecutionStreamingInterceptor,
    @inject(delay(() => ToolMetricsService))
    private readonly toolMetricsService?: ToolMetricsService,
    @inject(delay(() => PendingUserMessageService))
    private readonly pendingUserMessageService?: PendingUserMessageService
  ) {
    this.adapters = [
      { type: 'first-party', adapter: this.firstPartyProvider },
      { type: 'local', adapter: this.localProvider },
      { type: 'third-party', adapter: this.thirdPartyProvider },
    ];
  }

  /**
   * Ensure first-party providers have access to this ToolsProviderService.
   * Called lazily before operations that might need it.
   */
  private ensureDependencyInjection(): void {
    if (this.dependencyInjectionComplete) {
      return;
    }
    this.dependencyInjectionComplete = true;
    // Inject ourselves into first-party providers that need it (e.g., SystemToolsProvider for list_tools)
    this.firstPartyProvider.injectToolsProviderService(this);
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
    this.ensureDependencyInjection();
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
    this.ensureDependencyInjection();

    // Parse the tool ID to extract provider information
    const parsed = parseToolId(toolId);

    // Resolve the provider adapter
    const { entry } = await this.resolveProvider(parsed.providerId);

    // Inject maxToolResponseSize into context for tools that need it
    let enrichedContext = context;
    if (context && context.maxToolResponseSize === undefined) {
      let maxToolResponseSize: number | null = DEFAULT_MAX_TOOL_RESPONSE_SIZE;
      if (context.agentId) {
        try {
          const agentConfig = await this.agentManagementService.getAgent(context.agentId);
          if (agentConfig?.maxToolResponseSize !== undefined) {
            maxToolResponseSize = agentConfig.maxToolResponseSize;
          }
        } catch {
          // Use default if agent lookup fails
        }
      }
      enrichedContext = { ...context, maxToolResponseSize };
    }

    // Pre-execution streaming interceptor: initialize streams before tool runs
    // so annotations can be attached during execution
    try {
      await this.streamingInterceptor.onBeforeToolExecution(toolId, args, enrichedContext);
    } catch (err) {
      console.warn('[ToolsProviderService] Pre-execution streaming interceptor error:', err);
    }

    const cachedTool = this.toolCache?.get(toolId);
    const resolvedDisplayName =
      enrichedContext?.displayName ||
      cachedTool?.displayName ||
      cachedTool?.name ||
      parsed.toolName ||
      toolId;
    const toolNameForMetrics = parsed.toolName || cachedTool?.name || toolId;
    const executionStart = performance.now();

    try {
      // Execute the tool through the appropriate provider adapter
      let result = await entry.adapter.executeTool(
        entry.descriptor.originalId,
        toolId,
        args,
        enrichedContext
      );

      // Inject executionId into _meta from context.id for annotation correlation
      if (enrichedContext?.id) {
        result = {
          ...result,
          _meta: {
            ...result._meta,
            executionId: enrichedContext.id,
          },
        };
      }

      // Post-execution streaming interceptor: start any remaining streams and
      // augment the result with the latest frame from the live stream
      try {
        result = await this.streamingInterceptor.onToolExecutionComplete(
          toolId,
          result,
          enrichedContext
        );
      } catch (err) {
        console.warn('[ToolsProviderService] Streaming interceptor error:', err);
      }

      let finalResult = await this.applyResponseSizeLimit(result, enrichedContext);

      // Check for and inject pending user message
      if (enrichedContext?.sessionId && this.pendingUserMessageService) {
        const pendingMessage = this.pendingUserMessageService.consumePending(
          enrichedContext.sessionId
        );
        if (pendingMessage) {
          finalResult = {
            ...finalResult,
            _meta: {
              ...finalResult._meta,
              x_aglit_user_msg: pendingMessage,
            },
          };
        }
      }

      this.recordToolExecutionMetric(
        entry.descriptor,
        toolId,
        toolNameForMetrics,
        resolvedDisplayName,
        performance.now() - executionStart,
        false
      );
      return finalResult;
    } catch (error) {
      this.recordToolExecutionMetric(
        entry.descriptor,
        toolId,
        toolNameForMetrics,
        resolvedDisplayName,
        performance.now() - executionStart,
        true
      );
      throw error;
    }
  }

  /**
   * Truncate tool response content if it exceeds the configured max size.
   * Adds x_aglit_ai_tool_response_truncated: true to _meta when truncation occurs.
   */
  private async applyResponseSizeLimit(
    result: CallToolResult,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    // Get max size from context (already resolved in executeTool) or use default
    // null means no limit
    if (context?.maxToolResponseSize === null) {
      return result;
    }
    const maxSize = context?.maxToolResponseSize ?? DEFAULT_MAX_TOOL_RESPONSE_SIZE;

    // Check if response needs truncation
    if (!result.content || !Array.isArray(result.content)) {
      return result;
    }

    // Calculate total content size
    let totalSize = 0;
    for (const item of result.content) {
      if (item.type === 'text' && typeof item.text === 'string') {
        totalSize += Buffer.byteLength(item.text, 'utf8');
      }
    }

    if (totalSize <= maxSize) {
      return result;
    }

    // Truncate content
    const truncatedContent: Array<{ type: 'text'; text: string }> = [];
    let remainingSize = maxSize;

    for (const item of result.content) {
      if (item.type === 'text' && typeof item.text === 'string') {
        const itemSize = Buffer.byteLength(item.text, 'utf8');
        if (itemSize <= remainingSize) {
          truncatedContent.push(item as { type: 'text'; text: string });
          remainingSize -= itemSize;
        } else if (remainingSize > 0) {
          // Truncate this item to fit remaining space
          const truncatedText = this.truncateToByteLength(item.text, remainingSize);
          truncatedContent.push({
            type: 'text',
            text:
              truncatedText +
              `\n\n[Response truncated: ${totalSize} bytes exceeded ${maxSize} byte limit]`,
          });
          remainingSize = 0;
        }
      } else {
        // Keep non-text items (images, etc.)
        truncatedContent.push(item as { type: 'text'; text: string });
      }
    }

    // Return truncated result with indicator in _meta
    return {
      ...result,
      content: truncatedContent,
      _meta: {
        ...(result as any)._meta,
        x_aglit_ai_tool_response_truncated: true,
        x_aglit_ai_original_size: totalSize,
        x_aglit_ai_truncated_to: maxSize,
      },
    };
  }

  /**
   * Truncate a string to fit within a byte length limit.
   */
  private truncateToByteLength(str: string, maxBytes: number): string {
    const buf = Buffer.from(str, 'utf8');
    if (buf.length <= maxBytes) {
      return str;
    }

    // Binary search for the right character count
    let low = 0;
    let high = str.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (Buffer.byteLength(str.slice(0, mid), 'utf8') <= maxBytes) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }

    return str.slice(0, low);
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

    const direct = this.toolCache?.get(toolId);
    if (direct) {
      return direct;
    }

    // Cache can get stale when new custom tools are created/updated via /user/tools.
    // Refresh-on-miss keeps cache behavior correct without requiring routers to poke it.
    if (this.toolCache) {
      await this.refreshToolCache();
      return this.toolCache?.get(toolId);
    }

    return undefined;
  }

  /**
   * Get preview metadata for a tool before execution.
   * Used to compute diffs/previews for approval UI before the tool runs.
   */
  async getToolPreview(
    toolId: string,
    args: Record<string, any>,
    sessionId?: string
  ): Promise<Record<string, any> | null> {
    for (const { adapter } of this.adapters) {
      const getToolPreviewFn = adapter.getToolPreview;
      if (typeof getToolPreviewFn === 'function') {
        const preview = await getToolPreviewFn.call(adapter, toolId, args, sessionId);
        if (preview) {
          return preview;
        }
      }
    }
    return null;
  }

  async findTool(identifier: string): Promise<ProviderTool | undefined> {
    const resolveOnce = async (): Promise<ProviderTool | undefined> => {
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
    };

    // Resolve once using the current cache. If we miss, refresh and retry once.
    const initial = await resolveOnce();
    if (initial) {
      return initial;
    }

    await this.refreshToolCache();
    return await resolveOnce();
  }

  async resolveCustomToolSampleUtterance(params: {
    utterance: string;
    toolIds?: string[];
    toolContexts?: Partial<Record<string, AgentToolContext>>;
  }): Promise<SampleUtteranceResolution> {
    const normalized = normalizeSampleUtterance(params.utterance);
    const stripped = stripSampleUtteranceFillers(params.utterance);
    if (!normalized) {
      return { normalized: null, matches: [] };
    }

    const allowedToolIds =
      Array.isArray(params.toolIds) && params.toolIds.length > 0
        ? new Set(params.toolIds)
        : null;
    const toolContexts = params.toolContexts ?? {};

    const allTools = await this.getAllProviderTools();
    const exactMatches: Array<{
      tool: ProviderTool;
      matchType: 'exact' | 'pattern';
      args?: Record<string, unknown>;
      fixedInputs?: Record<string, unknown>;
      spokenOverview?: string;
    }> = [];
    const fuzzyCandidates: Array<{
      tool: ProviderTool;
      score: number;
      matchType: 'fuzzy';
      fixedInputs?: Record<string, unknown>;
      spokenOverview?: string;
    }> = [];

    const MIN_FUZZY_SCORE = 0.92;
    const MAX_TOKEN_DELTA = 1;
    const COLLISION_SCORE_DELTA = 0.02;

    for (const tool of allTools) {
      if (tool.providerType !== 'local') {
        continue;
      }
      const toolId = tool.id || tool.name;
      if (!toolId) {
        continue;
      }
      if (allowedToolIds && !allowedToolIds.has(toolId)) {
        continue;
      }
      const context = toolContexts[toolId] || toolContexts[tool.name || ''];
      const contextSamples = Array.isArray(context?.sampleUtterances)
        ? context.sampleUtterances
        : [];
      const toolSamples = Array.isArray(tool.sampleUtterances) ? tool.sampleUtterances : [];
      const samples = contextSamples.length > 0 ? contextSamples : toolSamples;
      if (samples.length === 0) {
        continue;
      }

      // Normalize samples to SampleUtteranceConfig[]
      const normalizedSamples = normalizeSampleUtterances(samples);
      let exactMatch = false;
      let exactMatchType: 'exact' | 'pattern' | null = null;
      let exactMatchArgs: Record<string, unknown> | undefined;
      let exactMatchFixedInputs: Record<string, unknown> | undefined;
      let exactMatchSpokenOverview: string | undefined;
      let bestScore = 0;
      let bestFixedInputs: Record<string, unknown> | undefined;
      let bestSpokenOverview: string | undefined;

      for (const sampleConfig of normalizedSamples) {
        const { utterance: sample, fixedInputs, spokenOverview } = sampleConfig;

        if (sample.includes('{') && sample.includes('}')) {
          const patternArgs = this.matchSampleUtterancePattern(sample, normalized, stripped);
          if (patternArgs) {
            exactMatch = true;
            exactMatchType = 'pattern';
            exactMatchArgs = patternArgs;
            exactMatchFixedInputs = fixedInputs;
            exactMatchSpokenOverview = spokenOverview;
            break; // Found exact pattern match
          }
        }

        const normalizedSample = normalizeSampleUtterance(sample);
        if (!normalizedSample) {
          continue;
        }
        if (normalizedSample === normalized || (stripped && normalizedSample === stripped)) {
          exactMatch = true;
          exactMatchType = 'exact';
          exactMatchFixedInputs = fixedInputs;
          exactMatchSpokenOverview = spokenOverview;
          break; // Found exact match
        }

        const tokenDelta = getSampleUtteranceTokenDelta(stripped || normalized, normalizedSample);
        if (Math.abs(tokenDelta) > MAX_TOKEN_DELTA) {
          continue;
        }
        const score = scoreSampleUtteranceSimilarity(stripped || normalized, normalizedSample);
        if (score > bestScore) {
          bestScore = score;
          bestFixedInputs = fixedInputs;
          bestSpokenOverview = spokenOverview;
        }
      }

      if (exactMatch) {
        exactMatches.push({
          tool,
          matchType: exactMatchType ?? 'exact',
          args: exactMatchArgs,
          fixedInputs: exactMatchFixedInputs,
          spokenOverview: exactMatchSpokenOverview,
        });
        continue;
      }

      if (bestScore >= MIN_FUZZY_SCORE) {
        fuzzyCandidates.push({
          tool,
          score: bestScore,
          matchType: 'fuzzy',
          fixedInputs: bestFixedInputs,
          spokenOverview: bestSpokenOverview,
        });
      }
    }

    // Helper to substitute slots in spokenOverview
    const substituteSlots = (
      template: string | undefined,
      args: Record<string, unknown> | undefined
    ): string | undefined => {
      if (!template || !args) return template;
      let result = template;
      for (const [key, value] of Object.entries(args)) {
        if (typeof value === 'string') {
          result = result.replace(new RegExp(`\\{${key}\\}`, 'gi'), value);
        }
      }
      return result;
    };

    if (exactMatches.length > 0) {
      const matchType = exactMatches[0]?.matchType ?? 'exact';
      const matchedArgs =
        exactMatches.length === 1 ? exactMatches[0]?.args : undefined;
      const matchedFixedInputs =
        exactMatches.length === 1 ? exactMatches[0]?.fixedInputs : undefined;
      const rawSpokenOverview =
        exactMatches.length === 1 ? exactMatches[0]?.spokenOverview : undefined;
      const matchedSpokenOverview = substituteSlots(rawSpokenOverview, matchedArgs);
      return {
        normalized: stripped || normalized,
        matches: exactMatches.map(entry => entry.tool),
        matchType,
        matchedArgs,
        matchedFixedInputs,
        matchedSpokenOverview,
        candidates: exactMatches.map(entry => ({
          tool: entry.tool,
          score: 1,
          matchType: entry.matchType,
          fixedInputs: entry.fixedInputs,
          spokenOverview: entry.spokenOverview,
        })),
      };
    }

    if (fuzzyCandidates.length === 0) {
      return { normalized: stripped || normalized, matches: [] };
    }

    fuzzyCandidates.sort((a, b) => b.score - a.score);
    const topScore = fuzzyCandidates[0].score;
    const topCandidates = fuzzyCandidates.filter(
      candidate => topScore - candidate.score <= COLLISION_SCORE_DELTA
    );

    const matchedFixedInputs =
      topCandidates.length === 1 ? topCandidates[0]?.fixedInputs : undefined;
    const matchedSpokenOverview =
      topCandidates.length === 1 ? topCandidates[0]?.spokenOverview : undefined;

    return {
      normalized: stripped || normalized,
      matches: topCandidates.map(candidate => candidate.tool),
      matchType: 'fuzzy',
      matchedFixedInputs,
      matchedSpokenOverview,
      candidates: topCandidates,
    };
  }

  private matchSampleUtterancePattern(
    sample: string,
    normalizedInput: string,
    strippedInput: string
  ): Record<string, unknown> | null {
    const tokens = this.tokenizePatternSample(sample);
    if (tokens.length === 0 || !tokens.some(token => token.type === 'slot')) {
      return null;
    }
    const parts = tokens.map(token =>
      token.type === 'text' ? this.escapeRegex(token.value) : '(.+?)'
    );
    const regex = new RegExp(`^${parts.join('\\s+')}$`);
    const match = regex.exec(normalizedInput) || (strippedInput ? regex.exec(strippedInput) : null);
    if (!match) {
      return null;
    }
    const args: Record<string, unknown> = {};
    let index = 1;
    tokens.forEach(token => {
      if (token.type !== 'slot') {
        return;
      }
      const value = match[index];
      index += 1;
      if (typeof value === 'string' && value.trim()) {
        args[token.value] = value.trim();
      }
    });
    return Object.keys(args).length > 0 ? args : null;
  }

  private tokenizePatternSample(
    sample: string
  ): Array<{ type: 'text' | 'slot'; value: string }> {
    const tokens: Array<{ type: 'text' | 'slot'; value: string }> = [];
    const pattern = /\{([^}]+)\}/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(sample)) !== null) {
      const text = sample.slice(lastIndex, match.index);
      const normalizedText = normalizeSampleUtterance(text);
      if (normalizedText) {
        normalizedText.split(' ').forEach(token => {
          if (token) {
            tokens.push({ type: 'text', value: token });
          }
        });
      }
      const name = match[1]?.trim();
      if (name) {
        tokens.push({ type: 'slot', value: name });
      }
      lastIndex = match.index + match[0].length;
    }

    const tail = sample.slice(lastIndex);
    const normalizedTail = normalizeSampleUtterance(tail);
    if (normalizedTail) {
      normalizedTail.split(' ').forEach(token => {
        if (token) {
          tokens.push({ type: 'text', value: token });
        }
      });
    }

    return tokens;
  }

  private escapeRegex(value: string): string {
    return value.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  }

  async refreshToolCache(): Promise<void> {
    const newCache = new Map<string, ProviderTool>();

    // Fetch tools from all adapters in parallel for faster refresh
    const results = await Promise.all(
      this.adapters.map(async ({ adapter }) => {
        try {
          return await adapter.listTools();
        } catch (error) {
          console.warn(`[ToolsProviderService] Failed to list tools from adapter:`, error);
          return [];
        }
      })
    );

    // Merge results into cache (first adapter wins on conflicts)
    for (const tools of results) {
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

  private recordToolExecutionMetric(
    descriptor: ProviderDescriptor,
    toolId: string,
    toolName: string | undefined,
    displayName: string | undefined,
    durationMs: number,
    isError: boolean
  ): void {
    if (!this.toolMetricsService) {
      return;
    }

    void this.toolMetricsService.recordExecution({
      toolId,
      toolName,
      displayName,
      providerId: descriptor.id,
      providerName: descriptor.displayName || descriptor.id,
      providerType: descriptor.type || 'unknown',
      durationMs,
      isError,
    });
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
