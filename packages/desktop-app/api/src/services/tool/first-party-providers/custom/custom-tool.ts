/**
 * Custom Tool - Unified interface for custom tool discovery and execution
 *
 * This tool provides:
 * - Auto-generated descriptions of all custom tools
 * - Routing to any custom tool by name
 * - Schema introspection for specific tools
 */

import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { ToolExecutionContext } from '../../tool-provider-types';
import { LocalToolsProviderService, CustomToolApiModel } from '../../local-tools-provider-service';
import { ToolMetricsService, ToolMetricsSummary } from '../../tool-metrics-service';
import { PathManager } from '../../../../utils/path-manager';
import {
  areCustomToolsEnabled,
  CUSTOM_TOOLS_DISABLED_MESSAGE,
} from '../../custom-tools-feature-flag';

export const CUSTOM_TOOL_ID = 'p1_custom';

type Action = 'describe' | 'invoke' | 'get_schema';
const DEFAULT_INVOKE_INLINE_LIMIT_BYTES = 12 * 1024;
const MAX_INLINE_ACTION_SCHEMA_BYTES = 32 * 1024;

const stripToolExecutionIdSuffix = (value: string): string =>
  value.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');

const normalizeBrowserTabId = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? String(Math.trunc(parsed)) : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return null;
};

const normalizeBrowserWindowTarget = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return null;
};

const buildCustomWebBrowserFallbackHint = (params: {
  toolName: string;
  tabId: string | null;
  windowId: string | null;
  continuationHint: string | null;
  browserFallbackHint: string | null;
}): string | null => {
  if (!/^custom_web_/i.test(params.toolName)) {
    return null;
  }
  if (params.browserFallbackHint) {
    return params.browserFallbackHint;
  }
  if (params.tabId) {
    return `Fallback: use p1_codex_browser on tabId="${params.tabId}" to finish from the current page (verify upload, send/submit, wait for final artifact URL, then download) instead of immediately retrying the same custom tool call.`;
  }
  if (params.windowId) {
    return `Fallback: use p1_codex_browser on windowId="${params.windowId}" to finish from the current page (verify upload, send/submit, wait for final artifact URL, then download) instead of immediately retrying the same custom tool call.`;
  }
  if (params.continuationHint) {
    return `${params.continuationHint} Then use p1_codex_browser to finish from the current page rather than restarting.`;
  }
  return 'Fallback: use p1_codex_browser to inspect the existing provider tab and finish the flow manually (upload/submit/download) instead of immediately retrying the same custom tool call.';
};

const getInvokeInlineLimitBytes = (): number => {
  const raw = Number(process.env.AGLIT_CUSTOM_TOOL_INVOKE_INLINE_LIMIT_BYTES);
  if (!Number.isFinite(raw) || raw < 1024) {
    return DEFAULT_INVOKE_INLINE_LIMIT_BYTES;
  }
  return Math.trunc(raw);
};

const estimateJsonBytes = (value: unknown): number => {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
};

const sanitizeToken = (value: string): string => value.replace(/[^a-z0-9_.-]/gi, '_');

const resolveSessionFullResponseDir = (context?: ToolExecutionContext): string | null => {
  const agentId = context?.agentId?.trim();
  const sessionId = context?.sessionId?.trim();
  if (!agentId || !sessionId) {
    return null;
  }
  return path.join(
    PathManager.getUserDataPath(),
    'agents',
    agentId,
    'sessions',
    sessionId,
    'tool-use',
    'full-response'
  );
};

const persistInvokePayload = async (
  invokeOutput: Record<string, unknown>,
  rawToolResult: CallToolResult,
  context?: ToolExecutionContext
): Promise<string | null> => {
  const targetDir = resolveSessionFullResponseDir(context);
  if (!targetDir) {
    return null;
  }

  try {
    await fs.promises.mkdir(targetDir, { recursive: true });
    const executionToken = sanitizeToken(context?.id || `${Date.now()}`);
    const filePath = path.join(targetDir, `${executionToken}.custom-invoke-output.json`);
    await fs.promises.writeFile(
      filePath,
      JSON.stringify(
        {
          storedAt: new Date().toISOString(),
          executionId: context?.id,
          sessionId: context?.sessionId,
          agentId: context?.agentId,
          invokeOutput,
          rawToolResult,
        },
        null,
        2
      ),
      'utf8'
    );
    return filePath;
  } catch (error) {
    console.warn('[CustomTool] Failed to persist invoke payload:', error);
    return null;
  }
};

const hasTerminalAssetResult = (record: Record<string, unknown>): boolean => {
  const terminalPathKeys = [
    'downloadedFilePath',
    'downloadedImagePath',
    'downloadedVideoPath',
    'downloadedAudioPath',
    'downloadedSongPath',
    'downloadPath',
    'filePath',
    'outputFile',
  ] as const;

  for (const key of terminalPathKeys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return true;
    }
  }

  for (const key of ['attachments', 'assets'] as const) {
    const value = record[key];
    if (Array.isArray(value) && value.length > 0) {
      return true;
    }
  }

  return false;
};

const pickCompactResultFields = (result: unknown): Record<string, unknown> | null => {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return null;
  }
  const record = result as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  const hasTerminalAssets = hasTerminalAssetResult(record);
  const keysToKeep = [
    'success',
    'ready',
    'needsUserAction',
    'error',
    'tabId',
    'windowId',
    'downloadedFilePath',
    'downloadedImagePath',
    'downloadedVideoPath',
    'downloadedAudioPath',
    'downloadedSongPath',
    'downloadPath',
    'filePath',
    'attachments',
    'assets',
    'outputFile',
  ];
  if (!hasTerminalAssets) {
    const insertAt = Math.max(keysToKeep.indexOf('windowId') + 1, 4);
    keysToKeep.splice(insertAt, 0, 'reason', 'response', 'message');
  }
  for (const key of keysToKeep) {
    if (Object.prototype.hasOwnProperty.call(record, key)) {
      picked[key] = record[key];
    }
  }
  return Object.keys(picked).length > 0 ? picked : null;
};

const ASSET_PATH_KEYS = new Set([
  'downloadedfilepath',
  'downloadedimagepath',
  'downloadedvideopath',
  'downloadedaudiopath',
  'downloadedmusicpath',
  'downloadedsongpath',
  'downloadpath',
  'filepath',
  'path',
  'uri',
  'url',
  'sessionasseturi',
]);

const ASSET_ENTRY_VALUE_KEYS = [
  'filePath',
  'file_path',
  'path',
  'url',
  'uri',
  'sessionAssetUri',
  'downloadedFilePath',
  'downloadedImagePath',
  'downloadedVideoPath',
  'downloadedAudioPath',
  'downloadedMusicPath',
  'downloadedSongPath',
] as const;

const toAssetPath = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const extractInvokeAssetPaths = (value: unknown): string[] => {
  const paths: string[] = [];
  const seenPaths = new Set<string>();
  const visited = new Set<unknown>();
  const pushPath = (candidate: unknown): void => {
    const pathValue = toAssetPath(candidate);
    if (!pathValue || seenPaths.has(pathValue)) {
      return;
    }
    seenPaths.add(pathValue);
    paths.push(pathValue);
  };

  const walk = (node: unknown): void => {
    if (node === null || node === undefined) {
      return;
    }
    if (visited.has(node)) {
      return;
    }
    if (Array.isArray(node)) {
      visited.add(node);
      for (const item of node) {
        walk(item);
      }
      return;
    }
    if (typeof node !== 'object') {
      return;
    }
    visited.add(node);
    const record = node as Record<string, unknown>;
    for (const [rawKey, child] of Object.entries(record)) {
      const key = rawKey.toLowerCase();
      if (ASSET_PATH_KEYS.has(key)) {
        pushPath(child);
      }
      if ((key === 'attachments' || key === 'assets') && Array.isArray(child)) {
        for (const entry of child) {
          pushPath(entry);
          if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
            const entryRecord = entry as Record<string, unknown>;
            for (const valueKey of ASSET_ENTRY_VALUE_KEYS) {
              if (Object.prototype.hasOwnProperty.call(entryRecord, valueKey)) {
                pushPath(entryRecord[valueKey]);
              }
            }
          }
        }
      }
      walk(child);
    }
  };

  walk(value);
  return paths;
};

interface ParameterInfo {
  name: string;
  type: string;
  description?: string;
  required: boolean;
  enum?: string[];
}

interface ToolDescription {
  id: string;
  name: string;
  description: string;
  categories?: string[];
  actions?: string[];
  parameters?: ParameterInfo[];
  sampleUtterances?: string[];
  inputSchema?: Record<string, any>;
  outputSchema?: Record<string, any>;
}

export class CustomTool {
  id = CUSTOM_TOOL_ID;
  name = 'p1_custom';
  displayName = 'Custom Tool';
  description =
    'Discover and execute custom tools. Use describe to find tools, get_schema with tool_action for exact nested inputs, then invoke. Describe and get_schema need no approval.';
  categories = ['System'];

  inputSchema = {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['describe', 'invoke', 'get_schema'],
        description: 'Action to perform',
      },
      x_aglit_tool_name: {
        type: 'string',
        description: 'Tool ID for invoke/get_schema actions',
      },
      tool_action: {
        type: 'string',
        description: 'Action whose exact nested schema to return with get_schema.',
      },
      payload: {
        type: 'object',
        description: 'Arguments to pass to the tool (for invoke action)',
      },
      category: {
        type: 'string',
        description: 'Filter tools by category (for describe action)',
      },
      search: {
        type: 'string',
        description:
          'Search tools by keywords (space/comma separated) across tool id, name, description, categories, and sample utterances (for describe action)',
      },
      query: {
        type: 'string',
        description:
          'Keywords to find relevant tools. Include: task words (e.g., "play music", "watch video", "order food"), website/app names (e.g., "music", "spotify", "youtube", "doordash"), or domains (e.g., "spotify.com"). Matching tools are ranked first.',
      },
      limit: {
        type: 'number',
        description: 'Maximum number of tools to return (default: 15, for describe action)',
      },
      offset: {
        type: 'number',
        description: 'Number of tools to skip for pagination (default: 0, for describe action)',
      },
      verbose: {
        type: 'boolean',
        description: 'Include full schemas in describe output',
      },
    },
    required: ['action'],
  };

  outputSchema = {
    type: 'object',
    properties: {
      success: { type: 'boolean' },
      action: { type: 'string' },
    },
  };

  constructor(
    private localToolsProviderService: LocalToolsProviderService,
    private toolMetricsService: ToolMetricsService
  ) {}

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (!areCustomToolsEnabled()) {
      return this.errorResult(CUSTOM_TOOLS_DISABLED_MESSAGE);
    }

    const normalizedArgs = this.normalizeShorthandInvokeArgs(args);
    console.log('[CustomTool] execute called with args:', JSON.stringify(normalizedArgs));
    const action = normalizedArgs.action as Action;

    if (!action) {
      console.log('[CustomTool] No action provided');
      return this.errorResult('action is required');
    }
    console.log('[CustomTool] Action:', action);

    switch (action) {
      case 'describe':
        return this.handleDescribe(normalizedArgs);
      case 'invoke':
        return this.handleInvoke(normalizedArgs, context);
      case 'get_schema':
        return this.handleGetSchema(normalizedArgs, context);
      default:
        return this.errorResult(`Unknown action: ${action}`);
    }
  }

  /**
   * Accept shorthand custom-tool invocations where callers pass:
   * { action: "<custom-action>", x_aglit_tool_name, payload }
   * instead of wrapping inside { action: "invoke", payload: { action: "<custom-action>", ... } }.
   */
  private normalizeShorthandInvokeArgs(args: Record<string, any>): Record<string, any> {
    const action =
      typeof args.action === 'string' ? (args.action as string).trim().toLowerCase() : '';
    const toolName =
      typeof args.x_aglit_tool_name === 'string' ? args.x_aglit_tool_name.trim() : '';
    if (!action || !toolName) {
      return args;
    }

    if (action === 'describe' || action === 'invoke' || action === 'get_schema') {
      return args;
    }

    const payload =
      args.payload && typeof args.payload === 'object' && !Array.isArray(args.payload)
        ? { ...(args.payload as Record<string, unknown>) }
        : {};
    if (typeof payload.action !== 'string' || payload.action.trim().length === 0) {
      payload.action = action;
    }

    return {
      ...args,
      action: 'invoke',
      payload,
    };
  }

  /**
   * Handle describe action - returns descriptions of custom tools with pagination
   * Tools are sorted by:
   * 1. Query relevance (if query provided) - matches against tool metadata (id, name, categories, sampleUtterances)
   * 2. Most recently used (based on lastInvocation from metrics)
   * Default limit is 10 to keep payload minimal for LLM context
   */
  private async handleDescribe(args: Record<string, any>): Promise<CallToolResult> {
    const category = args.category as string | undefined;
    const search = args.search as string | undefined;
    const query = args.query as string | undefined;
    const limit = Math.min(Math.max((args.limit as number) || 10, 1), 100);
    const offset = Math.max((args.offset as number) || 0, 0);
    // verbose is false by default - only include full schemas when explicitly requested
    const verbose = args.verbose === true;

    try {
      const customTools = await this.localToolsProviderService.getCustomTools();
      const metrics = await this.toolMetricsService.getAllMetrics();

      // Build a map of toolId -> lastInvocation for sorting
      const metricsMap = new Map<string, number>();
      for (const metric of metrics) {
        if (metric.lastInvocation !== null) {
          metricsMap.set(metric.toolId, metric.lastInvocation);
        }
      }

      // Filter by category if specified
      let filteredTools = customTools;
      if (category) {
        const normalizedCategory = category.toLowerCase();
        filteredTools = customTools.filter(tool =>
          tool.tool?.categories?.some(c => c && c.toLowerCase() === normalizedCategory)
        );
      }

      // Filter by search terms if specified.
      // Supports multi-term input like "custom_web_chatgpt custom_web_meshy_ai" by matching any term.
      if (search) {
        const searchLower = search.toLowerCase().trim();
        const searchTerms = searchLower
          .split(/[\s,]+/)
          .map(term => term.trim())
          .filter(Boolean);

        filteredTools = filteredTools.filter(tool => {
          const id = (tool.id || '').toLowerCase();
          const name = (tool.tool?.name || '').toLowerCase();
          const description = (tool.tool?.description || '').toLowerCase();
          const categories = (tool.tool?.categories || [])
            .map(c => (c || '').toLowerCase())
            .join(' ');
          const sampleUtterances = (tool.tool?.sampleUtterances || [])
            .map(u => (u?.utterance || '').toLowerCase())
            .join(' ');

          const haystack = `${id} ${name} ${description} ${categories} ${sampleUtterances}`.trim();
          if (!haystack) {
            return false;
          }

          // Keep backwards compatibility for single exact phrase searches.
          if (haystack.includes(searchLower)) {
            return true;
          }

          // For multi-term searches, match if any term is present.
          if (searchTerms.some(term => haystack.includes(term))) {
            return true;
          }

          return false;
        });
      }

      // Calculate relevance scores for ranking
      const relevanceScores = new Map<string, number>();
      const queryKeywords = query && typeof query === 'string' ? this.tokenizeQuery(query) : null;
      for (const tool of filteredTools) {
        let score = 0;
        if (queryKeywords && queryKeywords.size > 0) {
          score += this.calculateToolRelevance(tool, queryKeywords);
        }
        relevanceScores.set(tool.id, score);
      }

      // Sort by relevance (if query provided) then by recency
      filteredTools.sort((a, b) => {
        // First sort by relevance score (higher = better)
        const aRelevance = relevanceScores.get(a.id) ?? 0;
        const bRelevance = relevanceScores.get(b.id) ?? 0;
        if (aRelevance !== bRelevance) {
          return bRelevance - aRelevance; // Descending (higher relevance first)
        }

        // Then by recency (more recent = better)
        const aLast = metricsMap.get(a.id) ?? 0;
        const bLast = metricsMap.get(b.id) ?? 0;
        return bLast - aLast; // Descending order (most recent first)
      });

      // Track total before pagination
      const totalCount = filteredTools.length;

      // Apply pagination
      const paginatedTools = filteredTools.slice(offset, offset + limit);

      // Build tool descriptions (compact format for pagination)
      const toolDescriptions: ToolDescription[] = paginatedTools.map(tool =>
        this.buildToolDescription(tool, verbose)
      );

      const hasMore = offset + limit < totalCount;

      // Generate human-readable description with pagination info
      const description = this.generateDescriptionText(toolDescriptions, {
        totalCount,
        limit,
        offset,
        hasMore,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                action: 'describe',
                success: true,
                description,
                tools: toolDescriptions,
                totalCount,
                limit,
                offset,
                hasMore,
              },
              null,
              2
            ),
          },
        ],
        isError: false,
      };
    } catch (error: any) {
      return this.errorResult(`Failed to describe tools: ${error.message}`);
    }
  }

  /**
   * Handle invoke action - executes a custom tool by name
   */
  private async handleInvoke(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const toolName = args.x_aglit_tool_name as string;
    const payload = (args.payload as Record<string, any>) || {};
    const parentReason =
      typeof args.x_aglit_ai_tool_reason === 'string' ? args.x_aglit_ai_tool_reason.trim() : '';
    const payloadWithReason =
      parentReason && typeof payload.x_aglit_ai_tool_reason !== 'string'
        ? { ...payload, x_aglit_ai_tool_reason: parentReason }
        : payload;

    console.log('[CustomTool] handleInvoke called with:', { toolName, payload: payloadWithReason });

    if (!toolName) {
      return this.errorResult('x_aglit_tool_name is required for invoke action');
    }

    // Get the tool's display name for better UI presentation
    let toolDisplayName = toolName;
    let toolAppIcon: string | undefined;
    try {
      const toolRecord = await this.localToolsProviderService.getCustomTool(toolName);
      if (toolRecord?.tool?.name) {
        toolDisplayName = toolRecord.tool.name;
      }
      if (
        typeof toolRecord?.tool?.appIcon === 'string' &&
        toolRecord.tool.appIcon.trim().length > 0
      ) {
        toolAppIcon = toolRecord.tool.appIcon.trim();
      }
    } catch {
      // Ignore errors, fall back to toolName
    }

    try {
      console.log('[CustomTool] Calling localToolsProviderService.executeTool...');
      // Execute the custom tool through LocalToolsProviderService
      const result = await this.localToolsProviderService.executeTool(
        'custom',
        toolName,
        payloadWithReason,
        context
      );
      console.log('[CustomTool] executeTool returned:', {
        isError: result.isError,
        hasContent: !!result.content,
      });

      // Wrap the result with our action metadata
      const contentArray = Array.isArray(result.content) ? result.content : [];
      const resultContent = contentArray[0] as { type: string; text?: string } | undefined;
      let resultText =
        resultContent?.type === 'text' && resultContent.text
          ? resultContent.text
          : JSON.stringify(result);

      // Strip execution ID suffix that may be appended by tool execution system
      // e.g., "\n\n[Tool Execution ID: xxx]"
      resultText = stripToolExecutionIdSuffix(resultText);

      let parsedResult: any;
      try {
        parsedResult = JSON.parse(resultText);
      } catch {
        // If the text was truncated by the output size limiter, attempt to recover
        // the full result from the stored file referenced in the truncation notice.
        const fullOutputMatch = resultText.match(/📁 Full output: (.+?)(?:\n|$)/);
        const fullOutputPath = fullOutputMatch?.[1]?.trim();
        let recovered = false;
        if (fullOutputPath) {
          try {
            const fullRaw = await fs.promises.readFile(fullOutputPath, 'utf-8');
            const fullRecord = JSON.parse(fullRaw);
            // The stored file is a CallToolResult; extract the text content.
            const fullContent = fullRecord?.content;
            const fullText =
              Array.isArray(fullContent) && fullContent[0]?.type === 'text'
                ? fullContent[0].text
                : undefined;
            if (typeof fullText === 'string') {
              parsedResult = JSON.parse(fullText);
              recovered = true;
            }
          } catch {
            // Fall through to raw string fallback
          }
        }
        if (!recovered) {
          parsedResult = resultText;
        }
      }

      const metaRecord =
        result._meta && typeof result._meta === 'object'
          ? (result._meta as Record<string, unknown>)
          : undefined;
      const hasAgentToolError = metaRecord?.agentToolError === true;
      const exitCode =
        typeof metaRecord?.exitCode === 'number' && Number.isFinite(metaRecord.exitCode)
          ? metaRecord.exitCode
          : undefined;
      const hasNonZeroExitCode = typeof exitCode === 'number' && exitCode !== 0;
      const recoveredFromNonZeroExit = metaRecord?.recoveredFromNonZeroExit === true;
      const parsedSuccessFalse =
        parsedResult &&
        typeof parsedResult === 'object' &&
        'success' in (parsedResult as Record<string, unknown>) &&
        (parsedResult as Record<string, unknown>).success === false;
      const invokeFailed =
        result.isError === true ||
        hasAgentToolError ||
        (hasNonZeroExitCode && !recoveredFromNonZeroExit) ||
        parsedSuccessFalse;
      const parsedResultRecord =
        parsedResult && typeof parsedResult === 'object'
          ? (parsedResult as Record<string, unknown>)
          : null;
      const tabId = normalizeBrowserTabId(parsedResultRecord?.tabId);
      const windowId = normalizeBrowserWindowTarget(parsedResultRecord?.windowId);
      const continuationHint =
        typeof parsedResultRecord?.continuationHint === 'string'
          ? parsedResultRecord.continuationHint.trim()
          : null;
      const browserFallbackHint =
        typeof parsedResultRecord?.browserFallbackHint === 'string'
          ? parsedResultRecord.browserFallbackHint.trim()
          : null;
      const recoveryHint = buildCustomWebBrowserFallbackHint({
        toolName,
        tabId,
        windowId,
        continuationHint: continuationHint || null,
        browserFallbackHint: browserFallbackHint || null,
      });

      const invokeOutput: Record<string, unknown> = {
        action: 'invoke',
        success: !invokeFailed,
        toolId: toolName,
        result: parsedResult,
      };
      const assetPaths = extractInvokeAssetPaths(parsedResult);
      if (assetPaths.length > 0) {
        invokeOutput.assets = assetPaths;
        if (parsedResultRecord) {
          const existingAssets = Array.isArray(parsedResultRecord.assets)
            ? parsedResultRecord.assets
                .map(item => toAssetPath(item))
                .filter((item): item is string => Boolean(item))
            : [];
          const mergedAssets = Array.from(new Set([...existingAssets, ...assetPaths]));
          parsedResultRecord.assets = mergedAssets;
        }
      }
      if (invokeFailed) {
        invokeOutput.error = resultText;
        if (recoveryHint) {
          invokeOutput.nextStepHint = recoveryHint;
        }
      } else if (recoveryHint) {
        invokeOutput.nextStepHint = recoveryHint;
      }

      const inlineLimitBytes = getInvokeInlineLimitBytes();
      const outputFile = await persistInvokePayload(invokeOutput, result, context);
      const invokeOutputBytes = estimateJsonBytes(invokeOutput);
      let finalInvokeOutput: Record<string, unknown> = invokeOutput;
      if (invokeOutputBytes > inlineLimitBytes) {
        finalInvokeOutput = {
          action: 'invoke',
          success: !invokeFailed,
          toolId: toolName,
          ...(assetPaths.length > 0 ? { assets: assetPaths } : {}),
          ...(outputFile ? { outputFile } : {}),
          ...(recoveryHint ? { nextStepHint: recoveryHint } : {}),
          result: pickCompactResultFields(parsedResult) ?? {
            message: 'Result omitted from inline tool output due to size. Use outputFile.',
          },
          ...(invokeFailed
            ? { error: typeof resultText === 'string' ? resultText.slice(0, 400) : 'invoke failed' }
            : {}),
          resultTruncated: true,
          inlineLimitBytes,
          resultBytes: invokeOutputBytes,
        };
      } else if (outputFile) {
        finalInvokeOutput = {
          ...invokeOutput,
          outputFile,
        };
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(finalInvokeOutput, null, 2),
          },
        ],
        isError: invokeFailed,
        _meta: {
          ...result._meta,
          ...(tabId ? { tabId } : {}),
          ...(windowId ? { windowId } : {}),
          // Preserve full invoke output for UI rendering while keeping content compact for the LLM.
          customToolOutput: invokeOutput,
          displayName: toolDisplayName,
          ...(toolAppIcon ? { appIcon: toolAppIcon } : {}),
          resolvedToolId: toolName,
        },
      };
    } catch (error: any) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                action: 'invoke',
                success: false,
                toolId: toolName,
                error: error.message,
              },
              null,
              2
            ),
          },
        ],
        isError: true,
        _meta: {
          displayName: toolDisplayName,
          ...(toolAppIcon ? { appIcon: toolAppIcon } : {}),
          resolvedToolId: toolName,
        },
      };
    }
  }

  /**
   * Handle get_schema action - returns full schema for a specific tool
   */
  private async handleGetSchema(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const toolName = args.x_aglit_tool_name as string;

    if (!toolName) {
      return this.errorResult('x_aglit_tool_name is required for get_schema action');
    }

    try {
      const tool = await this.localToolsProviderService.getCustomTool(toolName);

      if (!tool) {
        return this.errorResult(`Tool not found: ${toolName}`);
      }

      const sampleUtterances = Array.isArray(tool.tool.sampleUtterances)
        ? tool.tool.sampleUtterances.map(u =>
            typeof u === 'string' ? u : (u as any).utterance || String(u)
          )
        : [];

      const toolAction = typeof args.tool_action === 'string' ? args.tool_action.trim() : '';
      if (toolAction) {
        const toolDirectory = this.localToolsProviderService.getActionToolDirectory(toolName);
        const contractPath = toolDirectory
          ? path.join(toolDirectory, 'action-schemas.generated.json')
          : null;
        if (!contractPath || !fs.existsSync(contractPath)) {
          return this.errorResult(`No action contract found for ${toolName}`);
        }
        const contracts = JSON.parse(fs.readFileSync(contractPath, 'utf8')) as Record<string, any>;
        // Resolve from the same generated contract as the exact nested schema. Runtime
        // registration may compact vendor extensions from its generic input schema.
        const contractAliases =
          contracts.inputSchema?.properties?.action?.x_aglit_ai_action_aliases;
        const registeredAliases = (tool.tool.inputSchema as Record<string, any> | undefined)
          ?.properties?.action?.x_aglit_ai_action_aliases;
        const alias = contractAliases?.[toolAction] ?? registeredAliases?.[toolAction];
        const canonicalAction = typeof alias === 'string' && alias.trim() ? alias : toolAction;
        const exactSchema = contracts.inputSchemasByAction?.[canonicalAction];
        if (!exactSchema || typeof exactSchema !== 'object') {
          return this.errorResult(`No schema for ${toolName}/${toolAction}`);
        }
        const response: Record<string, unknown> = {
          action: 'get_schema',
          success: true,
          toolId: tool.id,
          toolAction,
          canonicalAction,
        };
        const schemaJson = JSON.stringify(exactSchema);
        if (Buffer.byteLength(schemaJson, 'utf8') <= MAX_INLINE_ACTION_SCHEMA_BYTES) {
          response.inputSchema = exactSchema;
        } else {
          const responseDir = resolveSessionFullResponseDir(context);
          if (!responseDir) {
            return this.errorResult('A session is required to read this large action schema.');
          }
          await fs.promises.mkdir(responseDir, { recursive: true });
          const schemaFile = path.join(
            responseDir,
            `${sanitizeToken(toolName)}.${sanitizeToken(toolAction)}.schema.json`
          );
          await fs.promises.writeFile(schemaFile, JSON.stringify(exactSchema, null, 2));
          response.inputSchemaFile = schemaFile;
          response.inputSchemaBytes = Buffer.byteLength(schemaJson, 'utf8');
        }
        return { content: [{ type: 'text', text: JSON.stringify(response) }], isError: false };
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                action: 'get_schema',
                success: true,
                toolId: tool.id,
                name: tool.tool.name,
                description: tool.tool.description,
                inputSchema: tool.tool.inputSchema,
                outputSchema: tool.tool.outputSchema,
                sampleUtterances,
              },
              null,
              2
            ),
          },
        ],
        isError: false,
      };
    } catch (error: any) {
      return this.errorResult(`Failed to get schema: ${error.message}`);
    }
  }

  /**
   * Build a compact tool description object from a CustomToolApiModel
   * Keeps output small to stay under response size limits
   */
  private buildToolDescription(tool: CustomToolApiModel, verbose?: boolean): ToolDescription {
    // Truncate description to first sentence or 100 chars
    const rawDesc = this.sanitizeText(tool.tool.description || '');
    const firstSentence = rawDesc.split(/[.!?]\s/)[0];
    const truncatedDesc =
      firstSentence.length > 100 ? firstSentence.substring(0, 100) + '...' : firstSentence;

    const description: ToolDescription = {
      id: tool.id,
      name: this.sanitizeText(tool.tool.name || ''),
      description: truncatedDesc,
    };

    // Only include categories if verbose
    if (verbose && tool.tool.categories?.length) {
      description.categories = tool.tool.categories;
    }

    // Extract actions from input schema (compact: just the enum values)
    const inputSchema = tool.tool.inputSchema as Record<string, any> | undefined;
    if (inputSchema?.properties?.action?.enum) {
      description.actions = inputSchema.properties.action.enum;
    }

    // Only include parameters in verbose mode (use get_schema for full details)
    if (verbose && inputSchema) {
      description.parameters = this.extractParameters(inputSchema);
    }

    // Skip sample utterances in compact mode
    if (verbose && Array.isArray(tool.tool.sampleUtterances)) {
      description.sampleUtterances = tool.tool.sampleUtterances
        .slice(0, 3)
        .map(u => (typeof u === 'string' ? u : (u as any).utterance || String(u)));
    }

    // Add full schemas only if verbose
    if (verbose) {
      description.inputSchema = tool.tool.inputSchema as Record<string, any>;
      description.outputSchema = tool.tool.outputSchema as Record<string, any>;
    }

    return description;
  }

  /**
   * Extract parameter information from a JSON schema
   */
  private extractParameters(schema: Record<string, any>): ParameterInfo[] {
    const parameters: ParameterInfo[] = [];
    const properties = schema.properties || {};
    const required = new Set(schema.required || []);

    for (const [name, prop] of Object.entries(properties)) {
      const propSchema = prop as Record<string, any>;
      const param: ParameterInfo = {
        name,
        type: this.resolveType(propSchema),
        required: required.has(name),
      };

      if (propSchema.description) {
        param.description = propSchema.description;
      }

      if (propSchema.enum) {
        param.enum = propSchema.enum;
      }

      parameters.push(param);
    }

    return parameters;
  }

  /**
   * Resolve a human-readable type from a JSON schema property
   */
  private resolveType(prop: Record<string, any>): string {
    if (prop.type) {
      if (prop.type === 'array' && prop.items) {
        const itemType = this.resolveType(prop.items);
        return `${itemType}[]`;
      }
      return prop.type;
    }
    if (prop.oneOf || prop.anyOf) {
      return 'union';
    }
    if (prop.$ref) {
      return 'object';
    }
    return 'any';
  }

  /**
   * Sanitize text to remove control characters that would break JSON
   */
  private sanitizeText(text: string): string {
    // Remove control characters except \t, \n, \r which are valid in JSON strings
    return text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  }

  /**
   * Generate a compact human-readable description of tools
   */
  private generateDescriptionText(
    tools: ToolDescription[],
    pagination?: {
      totalCount: number;
      limit: number;
      offset: number;
      hasMore: boolean;
    }
  ): string {
    if (tools.length === 0) {
      return 'No custom tools available.';
    }

    const lines: string[] = [];

    // Simple header with pagination
    if (pagination) {
      lines.push(
        `Custom Tools (${pagination.offset + 1}-${pagination.offset + tools.length} of ${pagination.totalCount}):`
      );
      if (pagination.hasMore) {
        lines.push(`Use offset=${pagination.offset + pagination.limit} for more.`);
      }
    } else {
      lines.push(`Custom Tools (${tools.length}):`);
    }

    lines.push('');

    // Compact list: id - description [actions]
    for (const tool of tools) {
      const actions = tool.actions?.length ? ` [${tool.actions.join(', ')}]` : '';
      lines.push(`• ${tool.id}: ${tool.description}${actions}`);
    }

    lines.push('');
    lines.push(
      'Use get_schema for full params. Invoke: { action: "invoke", x_aglit_tool_name: "<id>", payload: {...} }'
    );

    return lines.join('\n');
  }

  /**
   * Tokenize query into keywords for matching against tool metadata.
   * Tools already have rich metadata (categories, sampleUtterances, descriptions)
   * so we don't need hardcoded keyword expansion - just tokenize the query.
   */
  private tokenizeQuery(query: string): Set<string> {
    // Extract words from query (lowercase, remove punctuation)
    const words = query
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 1); // Skip single-char words

    return new Set(words);
  }

  /**
   * Calculate relevance score for a tool based on keyword matching.
   * Higher score = more relevant.
   *
   * Scoring:
   * - Exact match in tool ID: +10
   * - Exact match in tool name: +8
   * - Partial match in tool ID: +5
   * - Partial match in tool name: +4
   * - Match in description: +3
   * - Match in sample utterances: +4
   * - Match in categories: +2
   */
  private calculateToolRelevance(tool: CustomToolApiModel, keywords: Set<string>): number {
    let score = 0;

    const toolId = (tool.id || '').toLowerCase();
    const toolName = (tool.tool?.name || '').toLowerCase();
    const description = (tool.tool?.description || '').toLowerCase();
    const categories = (tool.tool?.categories || []).map(c => (c || '').toLowerCase());

    // Get sample utterances as strings
    // SampleUtteranceConfig has { utterance: string, ... }
    const sampleUtterances: string[] = (tool.tool?.sampleUtterances || [])
      .filter(u => u && u.utterance)
      .map(u => u.utterance.toLowerCase());

    for (const keyword of keywords) {
      // Exact match in ID (e.g., "spotify" in "custom_web_spotify")
      if (toolId === `custom_${keyword}` || toolId === keyword) {
        score += 10;
      } else if (toolId.includes(keyword)) {
        score += 5;
      }

      // Exact match in name
      if (toolName === keyword) {
        score += 8;
      } else if (toolName.includes(keyword)) {
        score += 4;
      }

      // Match in description
      if (description.includes(keyword)) {
        score += 3;
      }

      // Match in sample utterances (high value - these are what users say)
      for (const utterance of sampleUtterances) {
        if (utterance.includes(keyword)) {
          score += 4;
          break; // Only count once per keyword
        }
      }

      // Match in categories
      for (const cat of categories) {
        if (cat.includes(keyword) || keyword.includes(cat)) {
          score += 2;
          break;
        }
      }
    }

    return score;
  }

  /**
   * Create an error result
   */
  private errorResult(message: string): CallToolResult {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              success: false,
              error: message,
            },
            null,
            2
          ),
        },
      ],
      isError: true,
    };
  }
}
