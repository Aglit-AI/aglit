import { AgentToolContext, CallToolResult } from '@aglit-ai/types';
import { inject, singleton, delay } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';

import { perfLog } from '../../utils/perf-log';
import {
  ProviderDescriptor,
  ProviderTool,
  ToolExecutionContext,
  ToolProviderAdapter,
  normalizeProviderId,
  normalizeToolName,
  buildToolId,
  parseToolId,
  SampleUtteranceResolution,
} from './tool-provider-types';
import { normalizeSampleUtterances } from './sample-utterance-matching-service';
import { FirstPartyToolsProviderService } from './first-party-tools-provider-service';
import { LocalToolsProviderService } from './local-tools-provider-service';
import { ThirdPartyMcpToolsProviderService } from './third-party-mcp-tools-provider-service';
import { AgentManagementService } from '../agent/agent-management-service';
import { ToolExecutionStreamingInterceptor } from './tool-execution-streaming-interceptor';
import { ToolMetricsService } from './tool-metrics-service';
import { PendingUserMessageService } from '../chat/pending-user-message-service';
import { SemanticMatchingService } from './semantic-matching-service';
import { ToolMatchingService } from './tool-matching-service';
import { FileStorageManager } from '../core/file-storage-manager';

/** Default max tool response size in bytes (20KB) */
export const DEFAULT_MAX_TOOL_RESPONSE_SIZE = 20480;
const FULL_RESPONSE_RETENTION_MAX_FILES = 200;
const FULL_RESPONSE_RETENTION_MAX_BYTES = 50 * 1024 * 1024;
const FULL_RESPONSE_RETENTION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FULL_RESPONSE_RETENTION_SWEEP_INTERVAL_MS = 60 * 1000;
const RECOMMENDED_TOOL_STOPWORDS = new Set([
  'about',
  'after',
  'again',
  'also',
  'and',
  'any',
  'are',
  'but',
  'can',
  'could',
  'did',
  'does',
  'for',
  'from',
  'have',
  'help',
  'how',
  'into',
  'just',
  'like',
  'make',
  'need',
  'now',
  'please',
  'should',
  'some',
  'than',
  'that',
  'the',
  'their',
  'then',
  'there',
  'this',
  'those',
  'want',
  'what',
  'when',
  'where',
  'who',
  'we',
  'with',
  'many',
  'you',
  'your',
  'create',
  'find',
  'get',
  'show',
  'tell',
  'why',
]);
const RECOMMENDED_TOOL_SHORT_KEYWORDS = new Set(['ai', 'ar', 'ui', 'ux', 'vr']);
const MUSIC_INTENT_KEYWORDS = new Set([
  'audio',
  'beat',
  'beats',
  'compose',
  'composer',
  'edm',
  'instrumental',
  'lyrics',
  'lyric',
  'melody',
  'melodies',
  'music',
  'song',
  'songs',
  'track',
  'tracks',
]);

const RECOMMENDED_TOOL_TOKEN_REGEX = /[a-z0-9]+/g;
const THREE_D_INTENT_REGEX = /\b3d\b|three[-\s]?dimensional/i;
const IMAGE_TO_3D_CHATGPT_PINNED_SCORE = 10000;
const IMAGE_TO_3D_MESHY_PINNED_SCORE = 9000;
const DEBUG_REJECTION_REASON = process.env.AGLIT_DEBUG_REJECTION_REASON === '1';

const tokenizeRecommendationText = (value: string): string[] =>
  (value.toLowerCase().replace(/_/g, ' ').match(RECOMMENDED_TOOL_TOKEN_REGEX) || []) as string[];

const isChatGptImagePrepTool = (customTool: any): boolean => {
  const id = (customTool?.id || customTool?.tool?.id || '').toLowerCase();
  const name = (customTool?.tool?.name || '').toLowerCase();
  const website = (customTool?.tool?.website || '').toLowerCase();
  return id.includes('chatgpt') || name.includes('chatgpt') || website.includes('chatgpt.com');
};

const isMeshyImageTo3dTool = (customTool: any): boolean => {
  const id = (customTool?.id || customTool?.tool?.id || '').toLowerCase();
  const name = (customTool?.tool?.name || '').toLowerCase();
  const website = (customTool?.tool?.website || '').toLowerCase();
  return id.includes('meshy') || name.includes('meshy') || website.includes('meshy.ai');
};

const getActionEnumsFromCustomTool = (customTool: any): string[] | undefined => {
  const enumValues = customTool?.tool?.inputSchema?.properties?.action?.enum;
  if (!Array.isArray(enumValues)) {
    return undefined;
  }
  const normalized = enumValues
    .map((entry: unknown) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter(Boolean);
  return normalized.length > 0 ? Array.from(new Set(normalized)) : undefined;
};

const getReadOnlyActionsFromCustomTool = (customTool: any): string[] | undefined => {
  const setting = customTool?.tool?.isReadOnly;
  if (Array.isArray(setting)) {
    const normalized = setting
      .map((entry: unknown) => (typeof entry === 'string' ? entry.trim() : ''))
      .filter(Boolean);
    return normalized.length > 0 ? normalized : undefined;
  }
  if (setting === true) {
    const enumValues = customTool?.tool?.inputSchema?.properties?.action?.enum;
    if (!Array.isArray(enumValues)) {
      return undefined;
    }
    const normalized = enumValues
      .map((entry: unknown) => (typeof entry === 'string' ? entry.trim() : ''))
      .filter(Boolean);
    return normalized.length > 0 ? normalized : undefined;
  }
  return undefined;
};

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
  private dependencyInjectionComplete = false;
  private refreshPromise: Promise<void> | null = null;
  private toolCacheVersion = 0;
  private sampleUtteranceCache = new Map<
    string,
    { value: SampleUtteranceResolution; expiresAt: number }
  >();
  private readonly SAMPLE_UTTERANCE_CACHE_TTL_MS = 30000;
  private readonly SAMPLE_UTTERANCE_CACHE_MAX = 200;
  private readonly RECOMMENDED_CUSTOM_TOOLS_LIMIT = 5;
  private readonly fullResponseSweepByDirectory = new Map<string, number>();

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
    private readonly pendingUserMessageService?: PendingUserMessageService,
    @inject(SemanticMatchingService)
    private readonly semanticService?: SemanticMatchingService,
    @inject(ToolMatchingService)
    private readonly toolMatchingService?: ToolMatchingService,
    @inject(delay(() => FileStorageManager))
    private readonly storageManager?: FileStorageManager
  ) {
    this.adapters = [
      { type: 'first-party', adapter: this.firstPartyProvider },
      { type: 'local', adapter: this.localProvider },
      { type: 'third-party', adapter: this.thirdPartyProvider },
    ];
  }

  private sanitizeFileToken(value: string): string {
    return value.replace(/[^a-zA-Z0-9._-]+/g, '_');
  }

  private resolveSessionPath(context?: ToolExecutionContext): string | null {
    if (!context?.agentId || !context?.sessionId || !this.storageManager) {
      return null;
    }
    return this.storageManager.getFullFilePath(
      ['agents', context.agentId, 'sessions', context.sessionId],
      { ensureDirectory: false, ensureParent: true }
    );
  }

  private maybePruneFullResponseArtifacts(fullResponseDir: string): void {
    const now = Date.now();
    const lastSweep = this.fullResponseSweepByDirectory.get(fullResponseDir) ?? 0;
    if (now - lastSweep < FULL_RESPONSE_RETENTION_SWEEP_INTERVAL_MS) {
      return;
    }
    this.fullResponseSweepByDirectory.set(fullResponseDir, now);
    void this.pruneFullResponseArtifacts(fullResponseDir);
  }

  private async pruneFullResponseArtifacts(fullResponseDir: string): Promise<void> {
    try {
      const entries = await fs.promises.readdir(fullResponseDir, { withFileTypes: true });
      const now = Date.now();
      const candidates: Array<{ filePath: string; mtimeMs: number; size: number }> = [];

      for (const entry of entries) {
        if (!entry.isFile()) {
          continue;
        }
        const filePath = path.join(fullResponseDir, entry.name);
        try {
          const stats = await fs.promises.stat(filePath);
          if (now - stats.mtimeMs > FULL_RESPONSE_RETENTION_MAX_AGE_MS) {
            await fs.promises.unlink(filePath);
            continue;
          }
          candidates.push({ filePath, mtimeMs: stats.mtimeMs, size: stats.size });
        } catch {
          // Ignore races with concurrent writers/cleanup.
        }
      }

      let totalBytes = candidates.reduce((sum, item) => sum + item.size, 0);
      candidates.sort((a, b) => a.mtimeMs - b.mtimeMs);

      while (
        candidates.length > FULL_RESPONSE_RETENTION_MAX_FILES ||
        totalBytes > FULL_RESPONSE_RETENTION_MAX_BYTES
      ) {
        const oldest = candidates.shift();
        if (!oldest) {
          break;
        }
        try {
          await fs.promises.unlink(oldest.filePath);
          totalBytes -= oldest.size;
        } catch {
          // Ignore races with concurrent writers/cleanup.
        }
      }
    } catch (error: any) {
      if (error?.code !== 'ENOENT') {
        console.warn(
          `[ToolsProviderService] Failed to prune full response artifacts in ${fullResponseDir}:`,
          error
        );
      }
    }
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

  public invalidateToolCache(): void {
    this.toolCache = null;
    this.toolCacheVersion += 1;
    this.sampleUtteranceCache.clear();
  }

  public async reloadFirstPartyProvidersForPaths(changedFiles: string[]): Promise<string[]> {
    const reloaded = await this.firstPartyProvider.reloadProvidersForPaths(changedFiles);
    if (reloaded.length > 0) {
      this.invalidateToolCache();
    }
    return reloaded;
  }

  async getAllProviderTools(): Promise<ProviderTool[]> {
    this.ensureDependencyInjection();
    if (!this.toolCache) {
      await this.refreshToolCache();
    }

    return Array.from(this.toolCache!.values());
  }

  async getRecommendedCustomTools(
    query: string | undefined,
    limit: number = this.RECOMMENDED_CUSTOM_TOOLS_LIMIT
  ): Promise<
    Array<{
      id: string;
      name: string;
      description: string;
      actions?: string[];
      readOnlyActions?: string[];
    }>
  > {
    if (!query || typeof query !== 'string') {
      return [];
    }

    const customTools = await this.localProvider.getCustomTools?.();
    if (!customTools || customTools.length === 0) {
      return [];
    }

    const queryLower = query.toLowerCase();
    const rawKeywords = tokenizeRecommendationText(queryLower).filter(
      word => word.length > 2 || /[0-9]/.test(word) || RECOMMENDED_TOOL_SHORT_KEYWORDS.has(word)
    );
    const keywords = rawKeywords.filter(word => !RECOMMENDED_TOOL_STOPWORDS.has(word));
    const effectiveKeywords = Array.from(new Set(keywords.length > 0 ? keywords : rawKeywords));
    const hasMusicIntent = rawKeywords.some(word => MUSIC_INTENT_KEYWORDS.has(word));
    const has3dIntent = effectiveKeywords.includes('3d') || THREE_D_INTENT_REGEX.test(queryLower);
    const scoringKeywords = has3dIntent
      ? Array.from(new Set([...effectiveKeywords, 'image']))
      : effectiveKeywords;

    if (scoringKeywords.length === 0) {
      return [];
    }

    const scoredToolsById = new Map<string, { tool: any; score: number }>();
    const upsertScoredTool = (customTool: any, score: number): void => {
      if (!customTool?.tool) {
        return;
      }
      const id = (customTool.id || customTool.tool?.id || '').toLowerCase();
      if (!id) {
        return;
      }
      const existing = scoredToolsById.get(id);
      if (!existing || score > existing.score) {
        scoredToolsById.set(id, { tool: customTool, score });
      }
    };

    for (const customTool of customTools) {
      const tool = customTool.tool;
      if (!tool) {
        continue;
      }

      const id = (tool.id || '').toLowerCase();
      const name = (tool.name || '').toLowerCase();
      const description = (tool.description || '').toLowerCase();
      const categoriesArr = (tool.categories || []).map((c: string) => c.toLowerCase());
      const utterancesArr = normalizeSampleUtterances(tool.sampleUtterances || []).map(entry =>
        entry.utterance.toLowerCase()
      );
      const idTokens = new Set(tokenizeRecommendationText(id));
      const nameTokens = new Set(tokenizeRecommendationText(name));
      const descriptionTokens = new Set(tokenizeRecommendationText(description));
      const categoryTokens = new Set(categoriesArr.flatMap(tokenizeRecommendationText));
      const utteranceTokens = new Set(utterancesArr.flatMap(tokenizeRecommendationText));

      let score = 0;
      if (hasMusicIntent) {
        if (categoryTokens.has('music')) {
          score += 30;
        }
        if (idTokens.has('suno') || nameTokens.has('suno')) {
          score += 20;
        }
      }
      if (has3dIntent && categoryTokens.has('3d')) {
        score += 25;
      }
      for (const keyword of scoringKeywords) {
        if (categoryTokens.has(keyword)) {
          score += 20;
        }
        if (utteranceTokens.has(keyword)) {
          score += 12;
        }
        if (idTokens.has(keyword)) score += 8;
        if (nameTokens.has(keyword)) score += 5;
        if (descriptionTokens.has(keyword)) score += 3;
      }

      if (score > 0) {
        upsertScoredTool(customTool, score);
      }
    }

    if (has3dIntent) {
      const chatGptTool = customTools.find(tool => isChatGptImagePrepTool(tool));
      if (chatGptTool) {
        upsertScoredTool(chatGptTool, IMAGE_TO_3D_CHATGPT_PINNED_SCORE);
      }

      const meshyTool = customTools.find(tool => isMeshyImageTo3dTool(tool));
      if (meshyTool) {
        upsertScoredTool(meshyTool, IMAGE_TO_3D_MESHY_PINNED_SCORE);
      }
    }

    const scoredTools = Array.from(scoredToolsById.values());
    scoredTools.sort((a, b) => b.score - a.score);
    const topTools = scoredTools.slice(0, limit);

    return topTools.map(({ tool: customTool }) => {
      const actions = getActionEnumsFromCustomTool(customTool);
      const readOnlyActions = getReadOnlyActionsFromCustomTool(customTool);
      return {
        id: customTool.id || customTool.tool?.id || 'unknown',
        name: customTool.tool?.name || customTool.id || 'Unknown Tool',
        description: customTool.tool?.description || 'No description available',
        ...(actions ? { actions } : {}),
        ...(readOnlyActions ? { readOnlyActions } : {}),
      };
    });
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
    if (context && (context.maxToolResponseSize === undefined || !context.provider)) {
      let maxToolResponseSize: number | null = DEFAULT_MAX_TOOL_RESPONSE_SIZE;
      let provider = context.provider;

      if (context.agentId) {
        try {
          const agentConfig = await this.agentManagementService.getAgent(context.agentId);
          if (agentConfig?.maxToolResponseSize !== undefined) {
            maxToolResponseSize = agentConfig.maxToolResponseSize;
          }
          if (!provider && agentConfig?.providerSettings?.chatProvider) {
            provider = agentConfig.providerSettings
              .chatProvider as ToolExecutionContext['provider'];
          }
        } catch {
          // Use defaults if agent lookup fails
        }
      }

      enrichedContext = {
        ...context,
        maxToolResponseSize:
          context.maxToolResponseSize === undefined
            ? maxToolResponseSize
            : context.maxToolResponseSize,
        ...(provider ? { provider } : {}),
      };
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
    const isQueueMessageAction =
      toolId === 'p1_chat' && typeof args?.action === 'string' && args.action === 'queue_message';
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
      if (enrichedContext?.sessionId && this.pendingUserMessageService && !isQueueMessageAction) {
        const pendingMessages = this.pendingUserMessageService.consumeAll(
          enrichedContext.sessionId
        );
        if (pendingMessages.length > 0) {
          const pendingMessageText = pendingMessages.join('\n\n');
          if (DEBUG_REJECTION_REASON) {
            console.log('🔎 [RejectionReason] Injecting pending user message into tool result', {
              sessionId: enrichedContext.sessionId,
              toolId,
              pendingCount: pendingMessages.length,
              firstMessagePreview: pendingMessages[0]?.slice(0, 120),
            });
          }
          const pendingMessageNotice = [
            '[INSTRUCTIONS] User follow-up received while the tool was running. Acknowledge within 1 second before any other tools or extended reasoning. Keep it to one short sentence, then continue.',
            '',
            '[USER MESSAGE] ' + pendingMessageText,
          ].join('\n');
          const existingContent = Array.isArray(finalResult.content) ? finalResult.content : [];
          finalResult = {
            ...finalResult,
            content: [
              ...existingContent,
              {
                type: 'text',
                text: pendingMessageNotice,
              },
            ],
            _meta: {
              ...finalResult._meta,
              x_aglit_user_msg: pendingMessageText,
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

    const sessionPath = this.resolveSessionPath(context);
    let fullResponsePath: string | null = null;
    if (sessionPath && context?.id) {
      try {
        const fullResponseDir = path.join(sessionPath, 'tool-use', 'full-response');
        const fileName = `${this.sanitizeFileToken(context.id)}.full-response.json`;
        fullResponsePath = path.join(fullResponseDir, fileName);
        await fs.promises.mkdir(path.dirname(fullResponsePath), { recursive: true });
        await fs.promises.writeFile(
          fullResponsePath,
          JSON.stringify(
            {
              storedAt: new Date().toISOString(),
              executionId: context.id,
              sessionId: context.sessionId,
              agentId: context.agentId,
              toolId: context.toolId,
              result,
            },
            null,
            2
          ),
          'utf-8'
        );
        this.maybePruneFullResponseArtifacts(fullResponseDir);
      } catch (error) {
        console.warn('[ToolsProviderService] Failed to persist full tool response:', error);
        fullResponsePath = null;
      }
    }

    // Truncate content
    const truncatedContent: Array<{ type: 'text'; text: string }> = [];
    let remainingSize = maxSize;
    const hintLines: string[] = [];
    if (sessionPath) {
      hintLines.push(`Full tool response available under: ${path.join(sessionPath, 'tool-use')}`);
    }
    if (fullResponsePath) {
      hintLines.push(`Full response file: ${fullResponsePath}`);
    }
    const hintSuffix = hintLines.length > 0 ? `\n\n${hintLines.join('\n')}` : '';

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
              `\n\n[Response truncated: ${totalSize} bytes exceeded ${maxSize} byte limit]${hintSuffix}`,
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
        ...(sessionPath ? { x_aglit_ai_tool_response_session_path: sessionPath } : {}),
        ...(fullResponsePath ? { x_aglit_ai_tool_response_full_path: fullResponsePath } : {}),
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
    if (this.toolMatchingService) {
      const allTools = await this.getAllProviderTools();
      const cacheKey = this.buildSampleUtteranceCacheKey(params);
      const cached = cacheKey ? this.sampleUtteranceCache.get(cacheKey) : null;
      if (cached && cached.expiresAt > Date.now()) {
        return cached.value;
      }
      const result = await this.toolMatchingService.resolveCustomToolSampleUtterance({
        ...params,
        allTools,
      });
      if (cacheKey) {
        this.sampleUtteranceCache.set(cacheKey, {
          value: result,
          expiresAt: Date.now() + this.SAMPLE_UTTERANCE_CACHE_TTL_MS,
        });
        if (this.sampleUtteranceCache.size > this.SAMPLE_UTTERANCE_CACHE_MAX) {
          const firstKey = this.sampleUtteranceCache.keys().next().value as string | undefined;
          if (firstKey) {
            this.sampleUtteranceCache.delete(firstKey);
          }
        }
      }
      return result;
    }

    // Fallback if service not available (should rarely happen in DI context)
    return { normalized: null, matches: [] };
  }

  private buildSampleUtteranceCacheKey(params: {
    utterance: string;
    toolIds?: string[];
    toolContexts?: Partial<Record<string, AgentToolContext>>;
  }): string | null {
    const utterance = typeof params.utterance === 'string' ? params.utterance.trim() : '';
    if (!utterance) {
      return null;
    }
    const toolIds = Array.isArray(params.toolIds) ? [...params.toolIds] : null;
    const toolIdsKey = toolIds ? toolIds.sort().join('|') : 'all';
    const toolContexts = params.toolContexts ?? null;
    let contextKey = 'none';
    if (toolContexts && typeof toolContexts === 'object') {
      const entries = Object.entries(toolContexts)
        .filter(([, context]) => context && typeof context === 'object')
        .map(([key, context]) => {
          const ctx = context as AgentToolContext;
          const sampleCount = Array.isArray(ctx.sampleUtterances) ? ctx.sampleUtterances.length : 0;
          const spokenLen = typeof ctx.spokenOverview === 'string' ? ctx.spokenOverview.length : 0;
          const fixedCount =
            ctx.fixedInputs && typeof ctx.fixedInputs === 'object'
              ? Object.keys(ctx.fixedInputs).length
              : 0;
          return `${key}:${sampleCount}:${spokenLen}:${fixedCount}`;
        })
        .sort();
      contextKey = entries.join('|') || 'none';
    }
    return `${utterance}|${toolIdsKey}|${contextKey}|v${this.toolCacheVersion}`;
  }

  async refreshToolCache(): Promise<void> {
    // Prevent duplicate concurrent refreshes - reuse in-flight promise
    if (this.refreshPromise) {
      perfLog('[PERF] refreshToolCache: reusing in-flight refresh');
      return this.refreshPromise;
    }

    this.refreshPromise = this.doRefreshToolCache();
    try {
      await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  private async doRefreshToolCache(): Promise<void> {
    const totalStart = performance.now();
    const newCache = new Map<string, ProviderTool>();

    // Fetch tools from all adapters in parallel for faster refresh
    const adapterTimings: string[] = [];
    const results = await Promise.all(
      this.adapters.map(async ({ type, adapter }) => {
        const adapterStart = performance.now();
        try {
          const tools = await adapter.listTools();
          adapterTimings.push(
            `${type}:${(performance.now() - adapterStart).toFixed(1)}ms(${tools.length})`
          );
          return tools;
        } catch (error) {
          adapterTimings.push(`${type}:FAILED(${(performance.now() - adapterStart).toFixed(1)}ms)`);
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
    this.toolCacheVersion += 1;
    this.sampleUtteranceCache.clear();
    perfLog(
      `[PERF] refreshToolCache: ${(performance.now() - totalStart).toFixed(1)}ms total, ${newCache.size} tools [${adapterTimings.join(', ')}]`
    );

    // Warm up semantic embeddings for all tool samples
    if (this.semanticService) {
      try {
        const allSamples: string[] = [];
        for (const tool of this.toolCache.values()) {
          if (tool.sampleUtterances && Array.isArray(tool.sampleUtterances)) {
            const configs = normalizeSampleUtterances(tool.sampleUtterances);
            for (const config of configs) {
              if (config.utterance && !config.utterance.includes('{')) {
                // Only cache static samples, not patterns
                allSamples.push(config.utterance);
              }
            }
          }
        }

        if (allSamples.length > 0) {
          // Fire and forget - don't block tool cache refresh on embedding generation
          // But log errors
          this.semanticService.cacheEmbeddings(allSamples).catch(err => {
            console.warn('[ToolsProviderService] Background embedding cache failed:', err);
          });
        }
      } catch (err) {
        console.warn('[ToolsProviderService] Failed to queue embedding cache:', err);
      }
    }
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
