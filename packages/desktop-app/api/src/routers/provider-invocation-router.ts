import * as crypto from 'crypto';
import { Request, Response } from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';

import { AgentConfig } from '@aglit-ai/types';
import { PathManager } from '../utils/path-manager';

import { buildSystemPromptWithAssets } from '../services/agent/agent-asset-utils';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { ToolApprovalService } from '../services/agent/pending-approval-registry';
import { ApiKeyService } from '../services/auth/api-key-service';
import { BrowserService } from '../services/core/browser-service';
import { TerminalService } from '../services/core/terminal-service';
import { DesktopCapturerService } from '../services/core/desktop-capturer-service';
import { DesktopService } from '../services/tool/first-party-providers/desktop/desktop-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import {
  addSubscriber,
  broadcastToSubscribers,
  emitEventToProcess,
  getActiveProviderInvocations,
  getProviderInvocationEntry,
  killProcessBySessionId,
  killProviderInvocation,
  notifyActiveSessionsChanged,
  ProviderInvocationHandle,
  ProviderInvocationService,
  registerProviderInvocation,
  removeSubscriber,
  setActiveSessionsChangeCallback,
  unregisterProviderInvocation,
} from '../services/provider/provider-invocation-service';
import type { StreamInteractionDefinition } from '../types/stream-interaction-types';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import type {
  PersistedStreamSnapshot,
  RemoteAccessService,
  StreamSnapshotUpdates,
} from '../services/remote/remote-access-service';
import { buildReplaySnapshot, inferVideoMimeTypeFromPath } from '../streams/replay-snapshot';
import {
  extractTerminalText,
  resolveTerminalStreamContext,
  sanitizeStreamId,
} from '../utils/stream-snapshot-utils';
import { fileURLToPath } from 'url';

interface CodexToolExecutionState {
  id: string;
  toolName: string;
  arguments: Record<string, any>;
  startedAtIso?: string;
  completedAtIso?: string;
  waitingForResult?: boolean;
  collectingResult?: boolean;
  resultLines: string[];
  isError?: boolean;
  fileName?: string;
  filePath?: string;
}

interface CodexMcpToolStartInfo {
  toolId: string;
  toolName: string;
  argumentsHash: string;
  startedAt: number;
}

// eslint-disable-next-line no-control-regex
const ansiRegex = /[\u001B\u009B][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

const stripAnsi = (value: string): string => value.replace(ansiRegex, '');

const CODEX_DIAGNOSTIC_LINE_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s+(?:TRACE|DEBUG|INFO|WARN|ERROR)\s+codex_[a-zA-Z0-9_:]+:/;

const CODEX_DIAGNOSTIC_CONTINUATION_REGEX =
  /^(?:Caused by:|Stack backtrace:|\d+:|\d+\s+-|\s*at\s+)/i;

const createCodexDiagnosticFilter = () => {
  let suppressingDiagnostics = false;

  return {
    shouldSkip(line: string): boolean {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        suppressingDiagnostics = false;
        return false;
      }

      if (CODEX_DIAGNOSTIC_LINE_REGEX.test(trimmed)) {
        suppressingDiagnostics = true;
        return true;
      }

      if (!suppressingDiagnostics) {
        return false;
      }

      if (
        CODEX_DIAGNOSTIC_CONTINUATION_REGEX.test(trimmed) ||
        trimmed.toLowerCase().startsWith('caused by:')
      ) {
        return true;
      }

      suppressingDiagnostics = false;
      return false;
    },
  };
};

const extractFinalCodexMessage = (rawOutput: string): string => {
  if (!rawOutput) {
    return '';
  }

  const normalized = rawOutput.replace(/\r/g, '');
  const lines = normalized.split('\n');
  let lastPromptIndex = -1;

  for (let index = 0; index < lines.length; index += 1) {
    const sanitized = stripAnsi(lines[index]).trim();
    if (sanitized.endsWith('codex')) {
      lastPromptIndex = index;
    }
  }

  if (lastPromptIndex === -1) {
    return stripAnsi(normalized).trim();
  }

  const collected: string[] = [];
  let collecting = false;

  for (let cursor = lastPromptIndex + 1; cursor < lines.length; cursor += 1) {
    const originalLine = lines[cursor];
    const sanitized = stripAnsi(originalLine);
    const trimmed = sanitized.trim();

    if (!collecting) {
      if (!trimmed) {
        continue;
      }

      if (/^\[/.test(trimmed)) {
        break;
      }

      if (/^-+$/.test(trimmed)) {
        continue;
      }

      collected.push(sanitized.trimEnd());
      collecting = true;
      continue;
    }

    if (/^\[/.test(trimmed)) {
      break;
    }

    collected.push(sanitized.trimEnd());
  }

  if (collected.length === 0) {
    return stripAnsi(normalized).trim();
  }

  const result = collected.join('\n');
  return result.replace(/[\s\u00A0]+$/, '');
};

type FrameThrottleState = {
  lastSent: number;
  pending: (() => void) | null;
  timeout: NodeJS.Timeout | null;
};

const BROWSER_STREAM_FRAME_INTERVAL_DEFAULT_MS = 250;
const BROWSER_STREAM_FRAME_INTERVAL_FOCUSED_MS = 120;
const BROWSER_STREAM_SAMPLE_RATE_DEFAULT = 4;
const BROWSER_STREAM_SAMPLE_RATE_FOCUSED = 3;
const DESKTOP_STREAM_FRAME_INTERVAL_MS = 2500;

const fileWriteQueues = new Map<string, Promise<void>>();

const enqueueFileWrite = (
  key: string,
  task: () => Promise<void>,
  onError?: (error: unknown) => void
): void => {
  const previous = fileWriteQueues.get(key) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(task)
    .catch(error => {
      if (onError) {
        onError(error);
      }
    })
    .finally(() => {
      if (fileWriteQueues.get(key) === next) {
        fileWriteQueues.delete(key);
      }
    });

  fileWriteQueues.set(key, next);
};

const resolveToolIdentifier = (
  toolName?: string | null,
  metadata?: Record<string, unknown> | null | undefined
): string => {
  const resolvedId =
    (typeof metadata?.resolvedToolId === 'string' && metadata?.resolvedToolId) || toolName || '';
  return String(resolvedId).trim().toLowerCase();
};

const stableSerialize = (value: unknown): string => {
  if (value === null || value === undefined) {
    return 'null';
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }

  if (typeof value === 'string') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`;
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([key, val]) => [key, val] as const)
      .sort(([a], [b]) => a.localeCompare(b));

    const serializedEntries = entries.map(
      ([key, val]) => `${JSON.stringify(key)}:${stableSerialize(val)}`
    );
    return `{${serializedEntries.join(',')}}`;
  }

  return JSON.stringify(String(value));
};

const computeArgumentsHash = (value: unknown): string => {
  try {
    const serialized = stableSerialize(value ?? {});
    return crypto.createHash('sha1').update(serialized).digest('hex');
  } catch {
    return '';
  }
};

const deriveDesktopStreamId = (
  sessionId: string,
  payload: Record<string, unknown> | undefined
): string => {
  const metadata =
    payload && typeof payload.metadata === 'object'
      ? (payload.metadata as Record<string, unknown>)
      : undefined;
  const rawBundleId =
    (metadata && typeof metadata.desktopAppleBundleId === 'string'
      ? (metadata.desktopAppleBundleId as string)
      : undefined) ||
    (typeof payload?.appBundleId === 'string' ? (payload.appBundleId as string) : undefined) ||
    (typeof payload?.bundleId === 'string' ? (payload.bundleId as string) : undefined) ||
    'app';
  const sanitizedBundle = sanitizeStreamId(rawBundleId);
  const windowIdValue =
    metadata && typeof metadata.windowId !== 'undefined'
      ? metadata.windowId
      : typeof payload?.windowId !== 'undefined'
        ? payload.windowId
        : undefined;
  const windowSuffix =
    windowIdValue !== undefined && windowIdValue !== null
      ? `_window_${sanitizeStreamId(String(windowIdValue))}`
      : '';
  const suffix = `app_${sanitizedBundle}${windowSuffix}`;
  return `${sessionId}:${suffix}`;
};

const isBrowserToolEvent = (eventData: any): boolean => {
  if (!eventData) {
    return false;
  }
  const identifier = resolveToolIdentifier(eventData.toolName, eventData.metadata);
  if (!identifier) {
    return false;
  }
  return (
    identifier.includes('browser') ||
    identifier.includes('webview') ||
    identifier.includes('chromium') ||
    identifier.includes('screencast')
  );
};

// Check if a tool event should trigger app streaming
const isDesktopToolEvent = (eventData: any): boolean => {
  if (!eventData) {
    return false;
  }

  const streamMode =
    typeof eventData.metadata?.desktopStreamMode === 'string'
      ? (eventData.metadata.desktopStreamMode as string)
      : null;
  if (streamMode) {
    console.log(
      `🔍 [isDesktopToolEvent] desktopStreamMode detected: ${streamMode}`
    );
    return true;
  }

  // Check if the tool has a desktopAppleBundleId defined in its metadata
  const hasDesktopApp = !!eventData.metadata?.desktopAppleBundleId;
  if (hasDesktopApp) {
    console.log(
      `🔍 [isDesktopToolEvent] desktopAppleBundleId found: ${eventData.metadata.desktopAppleBundleId}`
    );
    return true;
  }

  console.log(
    `🔍 [isDesktopToolEvent] toolName: "${eventData.toolName}", hasDesktopApp: ${hasDesktopApp}`
  );

  return false;
};

export interface ProviderInvocationRouterDependencies {
  agentManagementService?: AgentManagementService;
  providerInvocationService?: ProviderInvocationService;
  storageManager?: FileStorageManager;
  browserService?: BrowserService;
  desktopService?: DesktopService;
  terminalService?: TerminalService;
  toolsProviderService?: any; // ToolsProviderService
  toolApprovalService?: ToolApprovalService;
}

export function createProviderInvocationRouter(
  deps: ProviderInvocationRouterDependencies,
  config: BaseRouterConfig
) {
  const baseRouter = new BaseRouter(config);

  const agentManagementService =
    deps.agentManagementService || container.resolve(AgentManagementService);
  const providerInvocationService =
    deps.providerInvocationService || container.resolve(ProviderInvocationService);
  const storageManager =
    deps.storageManager || container.resolve<FileStorageManager>('StorageManager');
  const toolApprovalService = deps.toolApprovalService || container.resolve(ToolApprovalService);
  const toolsProviderService =
    deps.toolsProviderService ||
    (() => {
      try {
        return container.resolve('ToolsProviderService');
      } catch {
        return null;
      }
    })();
  let browserService = deps.browserService;
  if (!browserService) {
    try {
      browserService = container.resolve<BrowserService>('BrowserService');
    } catch (error) {
      try {
        browserService = container.resolve(BrowserService);
      } catch {
        browserService = undefined;
        console.warn(
          '⚠️ [ProviderInvocationRouter] BrowserService not available; screencast streaming disabled.'
        );
      }
    }
  }

  let terminalService = deps.terminalService;
  if (!terminalService) {
    try {
      terminalService = container.resolve<TerminalService>('TerminalService');
    } catch (error) {
      try {
        terminalService = container.resolve(TerminalService);
      } catch {
        terminalService = undefined;
        console.warn(
          '⚠️ [ProviderInvocationRouter] TerminalService not available; terminal stream finalization limited.'
        );
      }
    }
  }

  let desktopService = deps.desktopService;
  if (!desktopService) {
    try {
      desktopService = container.resolve<DesktopService>('DesktopService');
    } catch (error) {
      try {
        desktopService = container.resolve(DesktopService);
      } catch {
        try {
          desktopService = new DesktopService(storageManager);
          container.registerInstance(DesktopService, desktopService);
          if (!container.isRegistered('DesktopService')) {
            container.registerInstance('DesktopService', desktopService);
          }
        } catch (serviceError) {
          desktopService = undefined;
          console.warn(
            '⚠️ [ProviderInvocationRouter] DesktopService not available; app recording finalization limited.',
            serviceError
          );
        }
      }
    }
  }

  let desktopCapturerService: DesktopCapturerService | undefined;
  try {
    desktopCapturerService = container.resolve<DesktopCapturerService>('DesktopCapturerService');
  } catch (error) {
    try {
      desktopCapturerService = container.resolve(DesktopCapturerService);
    } catch {
      desktopCapturerService = undefined;
      console.warn(
        '⚠️ [ProviderInvocationRouter] DesktopCapturerService not available; desktop window streaming disabled.'
      );
    }
  }

  const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');

  const collapseWhitespace = (value: string): string =>
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

  const summarizeInputSchema = (schema: any): string | null => {
    if (!schema || typeof schema !== 'object') {
      return null;
    }
    const properties = (schema as Record<string, any>).properties;
    if (!properties || typeof properties !== 'object') {
      return null;
    }
    const required = new Set<string>(
      Array.isArray((schema as Record<string, any>).required)
        ? (schema as Record<string, any>).required
        : []
    );
    const segments: string[] = [];
    for (const [name, rawDef] of Object.entries(properties)) {
      const def = (rawDef ?? {}) as Record<string, any>;
      const typeField = def.type;
      let typeValue: string | undefined;
      if (Array.isArray(typeField)) {
        typeValue = typeField.map(value => String(value)).join('|');
      } else if (typeof typeField === 'string') {
        typeValue = typeField;
      }
      const notes: string[] = [];
      if (typeValue) {
        notes.push(typeValue);
      }
      if (required.has(name)) {
        notes.push('required');
      }
      const desc = typeof def.description === 'string' ? collapseWhitespace(def.description) : '';
      const detailParts: string[] = [];
      if (notes.length) {
        detailParts.push(notes.join(', '));
      }
      if (desc) {
        detailParts.push(desc);
      }
      const detail = detailParts.length ? ` (${detailParts.join(' — ')})` : '';
      segments.push(`${name}${detail}`);
    }
    if (!segments.length) {
      return null;
    }
    const maxSegments = 5;
    const limitedSegments =
      segments.length > maxSegments ? [...segments.slice(0, maxSegments), '…'] : segments;
    return limitedSegments.join('; ');
  };

  const buildToolCatalogSection = async (agent?: AgentConfig | null): Promise<string | null> => {
    if (!agent?.toolIds || agent.toolIds.length === 0) {
      return null;
    }

    const seen = new Set<string>();
    const lines: string[] = [];
    for (const toolId of agent.toolIds) {
      if (seen.has(toolId)) {
        continue;
      }
      seen.add(toolId);

      let line = `- ${toolId}`;
      if (toolsProviderService && typeof toolsProviderService.findTool === 'function') {
        try {
          const tool = await toolsProviderService.findTool(toolId);
          if (tool) {
            const displayName = tool.displayName || tool.humanReadableName || tool.name || toolId;
            const descriptionSource = tool.shortDescription || tool.description;
            const description = descriptionSource ? collapseWhitespace(descriptionSource) : '';
            const inputSummary = summarizeInputSchema(tool.inputSchema);

            const details: string[] = [];
            if (displayName && displayName !== toolId) {
              details.push(displayName);
            }
            if (description) {
              details.push(description);
            }

            let detailText = details.length ? ` — ${details.join(' — ')}` : '';
            if (inputSummary) {
              detailText += detailText
                ? ` (inputs: ${inputSummary})`
                : ` (inputs: ${inputSummary})`;
            }

            line = `- ${toolId}${detailText}`;
          }
        } catch (error) {
          console.warn(`⚠️ [ProviderInvocationRouter] Failed to describe tool ${toolId}:`, error);
        }
      }

      lines.push(line);
    }

    if (!lines.length) {
      return null;
    }

    return [...lines].join('\n');
  };

  const appendToolCatalog = (
    basePrompt: string | undefined,
    catalog: string | null
  ): string | undefined => {
    if (!catalog) {
      return basePrompt;
    }
    if (!basePrompt || basePrompt.trim().length === 0) {
      return catalog;
    }
    return `${basePrompt}\n\n${catalog}`;
  };

  /**
   * Normalize provider names from UI/user settings to backend provider identifiers
   * Maps: 'anthropic' -> 'claude', 'openai' -> 'codex'
   */
  const normalizeProvider = (provider: string | undefined): 'claude' | 'codex' | undefined => {
    if (!provider) return undefined;
    const normalized = provider.toLowerCase();
    if (normalized === 'anthropic') return 'claude';
    if (normalized === 'openai') return 'codex';
    if (normalized === 'claude' || normalized === 'codex') return normalized as 'claude' | 'codex';
    return undefined; // Unknown provider
  };

  const executeInvocationHandler = async (req: Request, res: Response) => {
    console.log('🎯 [ProviderInvocationRouter] executeInvocationHandler (streaming) called');
    console.log('🎯 [ProviderInvocationRouter] Request params:', req.params);
    console.log('🎯 [ProviderInvocationRouter] Request body:', req.body);

    try {
      const providerDebug = process.env.AGLIT_PROVIDER_DEBUG === '1';
      const { agentId } = req.params;
      const {
        provider: rawProvider,
        query,
        sessionId,
        model,
        streamId,
        suppressUserMessageLog,
        reconnect,
      } = req.body;

      // Normalize provider name (e.g., 'anthropic' -> 'claude')
      const provider = normalizeProvider(rawProvider);
      if (rawProvider && provider && rawProvider !== provider) {
        console.log(
          `🔄 [ProviderInvocationRouter] Normalized provider '${rawProvider}' -> '${provider}'`
        );
      }
      const enableBrowserStreamFlag = Boolean(
        typeof req.body?.enableBrowserStream === 'boolean'
          ? req.body.enableBrowserStream
          : req.body?.enableBrowserStreaming
      );
      const enableAppStreamFlag = Boolean(
        typeof req.body?.enableAppStream === 'boolean'
          ? req.body.enableAppStream
          : typeof req.body?.enableDesktopStream === 'boolean'
            ? req.body.enableDesktopStream
            : typeof req.body?.enableAppStreaming === 'boolean'
              ? req.body.enableAppStreaming
              : req.body?.enableDesktopStreaming
      );

      // Check for API key if x-api-key header is present (for remote access)
      const apiKey = req.headers['x-api-key'] as string;
      if (apiKey) {
        console.log('🔐 [ProviderInvocationRouter] API key provided, validating...');
        const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
        if (!isValid) {
          console.log('❌ [ProviderInvocationRouter] Invalid API key');
          res.write(`data: ${JSON.stringify({ type: 'error', error: 'Invalid API key' })}\n\n`);
          res.end();
          return;
        }
        console.log('✅ [ProviderInvocationRouter] API key validated');
      }

      // Allow reconnection without query - just subscribe to existing streams
      if (reconnect && sessionId) {
        console.log(`🔄 [ProviderInvocationRouter] Reconnecting to session: ${sessionId}`);

        // Find existing session in registry
        const registeredInvocations = getActiveProviderInvocations();
        const existingSession = registeredInvocations.find(
          inv => inv.sessionId === sessionId || inv.streamId === sessionId
        );

        if (!existingSession) {
          console.log(
            `⚠️ [ProviderInvocationRouter] No active session found for reconnection: ${sessionId}`
          );
          res.write(
            `data: ${JSON.stringify({ type: 'complete', message: 'Session not active', status: 'completed' })}\n\n`
          );
          res.end();
          return;
        }

        // Check if session was stopped or completed - don't allow reconnection
        if (existingSession.status === 'stopped' || existingSession.status === 'completed') {
          console.log(
            `⚠️ [ProviderInvocationRouter] Session is ${existingSession.status}, cannot reconnect: ${sessionId}`
          );
          res.write(
            `data: ${JSON.stringify({ type: 'complete', message: `Session ${existingSession.status}`, status: existingSession.status })}\n\n`
          );
          res.end();
          return;
        }

        console.log(
          `✅ [ProviderInvocationRouter] Found active session for reconnection: ${existingSession.streamId}`
        );

        // Set up SSE headers
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        // Only flush headers if using HTTP (not IPC)
        if (typeof res.flushHeaders === 'function') {
          res.flushHeaders();
        }

        // Create subscriber function for this connection
        const writeEvent = (event: Record<string, unknown>) => {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(event)}\n\n`);
          }
        };

        // Add this connection as a subscriber to the stream
        const subscribed = addSubscriber(existingSession.streamId, writeEvent);
        if (!subscribed) {
          console.log(
            `⚠️ [ProviderInvocationRouter] Failed to add subscriber for: ${existingSession.streamId}`
          );
          res.write(
            `data: ${JSON.stringify({ type: 'error', error: 'Failed to subscribe to stream' })}\n\n`
          );
          res.end();
          return;
        }

        console.log(
          `✅ [ProviderInvocationRouter] Added subscriber for reconnection: ${existingSession.streamId}`
        );

        // Handle client disconnect - remove subscriber
        let clientDisconnected = false;
        const handleDisconnect = () => {
          if (clientDisconnected) return;
          clientDisconnected = true;
          console.log(
            `🔌 [ProviderInvocationRouter] Reconnected client disconnected: ${sessionId}`
          );
          removeSubscriber(existingSession.streamId, writeEvent);
        };

        req.on('close', handleDisconnect);
        req.on('aborted', handleDisconnect);
        res.on('close', handleDisconnect);

        // Send initial reconnection acknowledgment
        writeEvent({ type: 'reconnected', sessionId });

        return;
      } else if (!provider || !query) {
        console.log('❌ [ProviderInvocationRouter] Missing or invalid provider, or missing query');
        console.log('   Raw provider:', rawProvider);
        // Send error as SSE event
        res.write(
          `data: ${JSON.stringify({ type: 'error', error: 'Valid provider (claude/anthropic or codex/openai) and query are required' })}\n\n`
        );
        res.end();
        return;
      }

      // Log streamId if provided (used for process tracking and cancellation)
      if (streamId) {
        console.log('📡 [ProviderInvocationRouter] Stream ID for process tracking:', streamId);
      }

      if (suppressUserMessageLog) {
        console.log(
          '🔇 [ProviderInvocationRouter] Suppressing user message logging to conversation.jsonl'
        );
      }

      // Use provided sessionId or generate one
      const actualSessionId = sessionId || crypto.randomUUID();

      console.log('🚀 [ProviderInvocationRouter] Executing one-shot for agent:', agentId);
      console.log('🚀 [ProviderInvocationRouter] Provider (requested):', provider);
      if (model) {
        console.log('🚀 [ProviderInvocationRouter] Model (requested):', model);
      }
      console.log('🚀 [ProviderInvocationRouter] Session ID:', actualSessionId);
      console.log('🚀 [ProviderInvocationRouter] Query:', query);

      const originalQuery: string = query;

      let agentConfig: AgentConfig | undefined;
      try {
        const fetched = await agentManagementService.getAgent(agentId);
        agentConfig = fetched ?? undefined;
      } catch (agentLookupError) {
        console.warn(
          '⚠️ [ProviderInvocationRouter] Unable to fetch agent config for system prompt:',
          agentLookupError
        );
      }

      // Provider/Model Precedence:
      // When explicitly provided via CLI/API request, those take precedence over agent config.
      // This allows users to override agent defaults when needed (e.g., testing with different providers).
      // Agent config serves as a fallback only when no explicit provider/model is specified.
      const agentProvider = agentConfig?.provider as 'claude' | 'codex' | undefined;
      const agentModel = agentConfig?.model;

      // CLI/API provider argument takes precedence over agent configuration
      const effectiveProviderForAgent = provider || agentProvider || 'claude';
      const effectiveModelForAgent = model || agentModel;

      if (agentProvider && agentProvider !== provider) {
        console.log(
          `🔄 [ProviderInvocationRouter] Agent ${agentId} configured to use provider: ${agentProvider}, but using requested provider: ${provider} (CLI/API takes precedence)`
        );
      }
      if (agentModel && model && agentModel !== model) {
        console.log(
          `🔄 [ProviderInvocationRouter] Agent ${agentId} configured to use model: ${agentModel}, but using requested model: ${model} (CLI/API takes precedence)`
        );
      }

      const toolCatalogSection = await buildToolCatalogSection(agentConfig);

      let systemPromptForSession = agentConfig
        ? buildSystemPromptWithAssets(agentConfig)
        : undefined;
      systemPromptForSession = appendToolCatalog(systemPromptForSession, toolCatalogSection);
      const agentVersion = agentConfig?.version ?? null;

      // Execute CLI with streaming output
      await new Promise<void>(resolve => {
        const { spawn } = require('child_process');
        const nodeExecutable = PathManager.getNodeExecutablePath();
        const fs = require('fs');

        // Use StorageManager to get the correct session path
        const sessionPath = storageManager.getFullFilePath([
          'agents',
          agentId,
          'sessions',
          actualSessionId,
        ]);
        const sessionDirectoryAlreadyExisted = fs.existsSync(sessionPath);

        if (!sessionDirectoryAlreadyExisted) {
          fs.mkdirSync(sessionPath, { recursive: true });
        }

        let pendingSystemMessage: string | null = null;

        const sessionConfigPath = path.join(sessionPath, 'session-config.json');
        type SessionConfig = {
          provider: 'claude' | 'codex';
          model?: string | null;
          agentVersion?: number | null;
          createdAt: string;
          updatedAt: string;
        };

        const normalizeModel = (value: unknown): string | undefined => {
          if (typeof value !== 'string') {
            return undefined;
          }
          const trimmed = value.trim();
          return trimmed.length > 0 ? trimmed : undefined;
        };

        const requestedModel = normalizeModel(effectiveModelForAgent);

        let effectiveProvider = effectiveProviderForAgent as 'claude' | 'codex';
        let effectiveModel = requestedModel;

        const persistSessionConfig = (config: SessionConfig) => {
          const payload: SessionConfig = {
            ...config,
            updatedAt: new Date().toISOString(),
          };
          fs.writeFileSync(sessionConfigPath, JSON.stringify(payload, null, 2), 'utf-8');
          return payload;
        };

        let sessionConfig: SessionConfig | null = null;

        if (fs.existsSync(sessionConfigPath)) {
          try {
            const rawConfig = fs.readFileSync(sessionConfigPath, 'utf-8');
            const parsed = JSON.parse(rawConfig) as Partial<SessionConfig>;

            if (parsed.provider && ['claude', 'codex'].includes(parsed.provider)) {
              if (parsed.provider !== effectiveProvider) {
                console.log(
                  `ℹ️ [ProviderInvocationRouter] Enforcing existing session provider ${parsed.provider} (requested ${effectiveProvider})`
                );
              }
              effectiveProvider = parsed.provider as 'claude' | 'codex';
            }

            if (typeof parsed.model === 'string' && parsed.model.trim().length > 0) {
              effectiveModel = parsed.model.trim();
            } else if (effectiveModel) {
              parsed.model = effectiveModel;
            }

            const createdAt =
              typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString();

            sessionConfig = persistSessionConfig({
              provider: effectiveProvider,
              model: parsed.model ?? null,
              agentVersion,
              createdAt,
              updatedAt: createdAt,
            });
          } catch (configError) {
            console.warn(
              '⚠️ [ProviderInvocationRouter] Failed to read session-config.json, regenerating:',
              configError
            );
            const createdAt = new Date().toISOString();
            sessionConfig = persistSessionConfig({
              provider: effectiveProvider,
              model: effectiveModel ?? null,
              agentVersion,
              createdAt,
              updatedAt: createdAt,
            });
          }
        } else {
          const createdAt = new Date().toISOString();
          sessionConfig = persistSessionConfig({
            provider: effectiveProvider,
            model: effectiveModel ?? null,
            agentVersion,
            createdAt,
            updatedAt: createdAt,
          });
        }

        if (effectiveModel && effectiveModel !== requestedModel) {
          console.log(
            `ℹ️ [ProviderInvocationRouter] Enforcing existing session model ${effectiveModel}${requestedModel ? ` (requested ${requestedModel})` : ''}`
          );
        }

        console.log('🚀 [ProviderInvocationRouter] Provider (effective):', effectiveProvider);
        if (effectiveModel) {
          console.log('🚀 [ProviderInvocationRouter] Model (effective):', effectiveModel);
        }

        const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
        let hasConversationHistory = false;

        if (sessionDirectoryAlreadyExisted) {
          try {
            if (fs.existsSync(conversationLogPath)) {
              const conversationStat = fs.statSync(conversationLogPath);
              hasConversationHistory = conversationStat.size > 0;
            }
          } catch (conversationStatError) {
            console.warn(
              '⚠️ [ProviderInvocationRouter] Failed to inspect existing conversation log:',
              conversationStatError
            );
          }
        }

        // Build conversation history prefill for both Claude and Codex
        const buildConversationPrefill = (providerName: string): string | null => {
          try {
            const fsSync = require('fs');

            if (!fsSync.existsSync(conversationLogPath)) {
              return null;
            }

            const raw = fsSync.readFileSync(conversationLogPath, 'utf-8').trim();
            if (!raw) {
              return null;
            }

            const lines = raw.split(/\r?\n/);
            const transcriptParts: string[] = [];

            for (const line of lines) {
              if (!line.trim()) {
                continue;
              }

              try {
                const entry = JSON.parse(line);
                if (!entry || typeof entry !== 'object') {
                  continue;
                }

                const role = typeof entry.role === 'string' ? entry.role.toLowerCase() : '';
                const roleLabel =
                  role === 'assistant' ? 'Assistant' : role === 'user' ? 'User' : 'System';

                let content = '';
                if (typeof entry.content === 'string') {
                  content = entry.content;
                } else if (Array.isArray(entry.content)) {
                  content = entry.content
                    .map((chunk: any) => (typeof chunk?.text === 'string' ? chunk.text : ''))
                    .filter(Boolean)
                    .join('\n');
                }

                if (!content.trim()) {
                  continue;
                }

                transcriptParts.push(`${roleLabel}: ${content}`);
              } catch (parseError) {
                // Skip invalid lines
              }
            }

            if (transcriptParts.length === 0) {
              return null;
            }

            const transcript = transcriptParts.join('\n');
            return [
              `You are resuming an ongoing Aglit ${providerName} session.`,
              'Use the following conversation transcript to continue seamlessly:',
              '',
              transcript,
              '',
              'Continue the conversation naturally from this context.',
            ].join('\n');
          } catch (error) {
            console.warn(
              `⚠️ [ProviderInvocationRouter] Failed to build ${providerName} conversation prefill:`,
              error
            );
            return null;
          }
        };

        const conversationPrefill = hasConversationHistory
          ? buildConversationPrefill(effectiveProvider === 'claude' ? 'Claude' : 'Codex')
          : null;

        if (conversationPrefill) {
          console.log(
            `📜 [ProviderInvocationRouter] Conversation prefill built (${conversationPrefill.length} chars)`
          );
        }

        // Build the effective query with conversation history and/or system prompt
        let effectiveQuery = query;
        const promptParts: string[] = [];
        if (systemPromptForSession) {
          promptParts.push(`System: ${systemPromptForSession}`);
        }
        if (conversationPrefill) {
          promptParts.push(conversationPrefill);
        }
        promptParts.push(query);
        effectiveQuery = promptParts.join('\n\n');

        if (!['claude', 'codex'].includes(effectiveProvider)) {
          throw new Error(`Unknown provider: ${effectiveProvider}`);
        }

        // Ensure provider invocation runs inside the session directory so all tools share it
        const workingDir = path.resolve(sessionPath);

        providerInvocationService
          .startInvocation({
            provider: effectiveProvider,
            agentId,
            sessionId: actualSessionId,
            sessionPath,
            prompt: effectiveQuery,
            agentConfig,
            workingDirectory: workingDir,
            toolCatalogSection,
          })
          .then(invocationHandle => {
            startProviderInvocation(invocationHandle);
          })
          .catch(specError => {
            console.error(
              '❌ [ProviderInvocationRouter] Failed to create provider invocation spec:',
              specError
            );
            const errorPayload = {
              type: 'error',
              error:
                specError instanceof Error ? specError.message : 'Failed to create invocation spec',
            };

            if (!res.headersSent && !res.writableEnded) {
              try {
                res.write(`data: ${JSON.stringify(errorPayload)}\n\n`);
              } catch (writeError) {
                console.warn(
                  '⚠️ [ProviderInvocationRouter] Failed to send invocation spec error:',
                  writeError
                );
              }
            }

            if (!res.writableEnded) {
              res.end();
            }

            resolve();
          });

        const startProviderInvocation = (invocationHandle: ProviderInvocationHandle) => {
          const appPath = PathManager.getAppInstallationPath();

          let codexPromptForLogging: string | null = null;

          if (effectiveProvider === 'codex') {
            const combinedPrompt = effectiveQuery;

            console.log(
              `📝 [ProviderInvocationRouter] Codex final prompt (${combinedPrompt.length} chars):`
            );
            console.log(`   - Has conversation prefill: ${!!conversationPrefill}`);
            console.log(`   - Effective query: ${effectiveQuery.substring(0, 100)}...`);
            console.log(`   - Combined prompt preview: ${combinedPrompt.substring(0, 300)}...`);

            codexPromptForLogging = combinedPrompt;
          }

          // Log the user's message to conversation.jsonl (unless suppressed)
          if (!suppressUserMessageLog) {
            const userLogEntry = {
              role: 'user',
              content: query,
              timestamp: new Date().toISOString(),
              metadata: {
                provider: effectiveProvider,
                mode: 'one-shot',
                ...(effectiveModel ? { model: effectiveModel } : {}),
              },
            };
            fs.appendFileSync(conversationLogPath, JSON.stringify(userLogEntry) + '\n', 'utf-8');
            console.log('📝 [ProviderInvocationRouter] Logged user message to conversation.jsonl');
          } else {
            console.log(
              '🔇 [ProviderInvocationRouter] Skipped logging user message to conversation.jsonl (suppressUserMessageLog=true)'
            );
          }

          // Configure .claude.json for this session (if using Claude)
          if (effectiveProvider === 'claude') {
            const claudeConfigPath = path.join(os.homedir(), '.claude.json');
            let config: any = { projects: {} };

            if (fs.existsSync(claudeConfigPath)) {
              try {
                const configContent = fs.readFileSync(claudeConfigPath, 'utf-8');
                config = JSON.parse(configContent);
                if (!config.projects) {
                  config.projects = {};
                }
              } catch (error) {
                console.warn('⚠️  Failed to parse existing .claude.json, creating new config');
                config = { projects: {} };
              }
            }

            // Add/update project config for this session
            const serverName = `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
            const nodeExecutablePath = PathManager.getNodeExecutablePath();
            const mcpStandalonePath = PathManager.getMCPStandalonePath();

            config.projects[sessionPath] = {
              ...config.projects[sessionPath],
              mcpServers: {
                ...(config.projects[sessionPath]?.mcpServers || {}),
                [serverName]: {
                  type: 'stdio',
                  command: nodeExecutablePath,
                  args: [mcpStandalonePath, '--agent-id', agentId],
                  env: {
                    AGLIT_AI_PATH: appPath,
                    AGLIT_SESSION_PATH: sessionPath,
                    AGLIT_MCP_ORIGINAL_PATH: mcpStandalonePath,
                    AGLIT_MCP_ORIGINAL_NODE: nodeExecutablePath,
                  },
                },
              },
              allowedTools: config.projects[sessionPath]?.allowedTools || [],
              hasTrustDialogAccepted: config.projects[sessionPath]?.hasTrustDialogAccepted || false,
              bypassPermissionsModeAccepted: true, // Enable bypass for one-shot mode
            };

            // Write back to file
            fs.writeFileSync(claudeConfigPath, JSON.stringify(config, null, 2), 'utf-8');
          }

          const startTime = Date.now();
          let finished = false;
          const spawnReadyTimeout: NodeJS.Timeout | null = null;
          let assistantOutput = ''; // Accumulate assistant response for logging
          let clientDisconnected = false;
          let terminationTimeout: NodeJS.Timeout | null = null;
          const autoStartBrowserStream = enableBrowserStreamFlag;
          const autoStartDesktopStream = enableAppStreamFlag;
          const activeBrowserStreams = new Map<
            string,
            { stop: () => Promise<void>; toolName?: string | null }
          >();
          const activeBrowserConsoleStreams = new Map<
            string,
            {
              stop: () => Promise<void>;
              toolName?: string | null;
              buffer: string[];
              maxLines: number;
            }
          >();
          type DesktopStreamState = {
            stops: Array<() => Promise<void>>;
            toolName?: string | null;
            appBundleId?: string | null;
            windowIds: string[];
            windowCount: number;
            firstFrameSent?: boolean;
            streams: Array<{
              streamId: string;
              windowId: string;
              windowIndex: number;
              windowNumber: number;
              label?: string | null;
            }>;
            streamKind: 'app' | 'desktop';
            streamKey: string;
          };

          const activeDesktopStreams = new Map<string, Map<string, DesktopStreamState>>();

          const getDesktopStreamKey = (kind: 'app' | 'desktop', bundleId?: string | null) => {
            if (kind === 'desktop') {
              return 'desktop';
            }
            const sanitized = bundleId && bundleId.trim().length > 0 ? bundleId.trim() : 'unknown';
            return `app:${sanitized}`;
          };

          const getSessionDesktopStreams = (sessionId: string): Map<string, DesktopStreamState> => {
            let streams = activeDesktopStreams.get(sessionId);
            if (!streams) {
              streams = new Map();
              activeDesktopStreams.set(sessionId, streams);
            }
            return streams;
          };

          const getDesktopStreamState = (sessionId: string, streamKey: string) => {
            const streams = activeDesktopStreams.get(sessionId);
            return streams?.get(streamKey);
          };

          const setDesktopStreamState = (
            sessionId: string,
            streamKey: string,
            state: DesktopStreamState
          ) => {
            const streams = getSessionDesktopStreams(sessionId);
            streams.set(streamKey, state);
          };

          const deleteDesktopStreamState = (sessionId: string, streamKey: string) => {
            const streams = activeDesktopStreams.get(sessionId);
            if (!streams) {
              return;
            }
            streams.delete(streamKey);
            if (streams.size === 0) {
              activeDesktopStreams.delete(sessionId);
            }
          };

          const listDesktopStreamStates = (sessionId: string) => {
            const streams = activeDesktopStreams.get(sessionId);
            return streams ? Array.from(streams.entries()) : [];
          };
          const activeTerminalStreams = new Map<string, Set<string>>();
          const markTerminalStreamEnabled = (sessionId: string, streamId: string): boolean => {
            let streams = activeTerminalStreams.get(sessionId);
            if (!streams) {
              streams = new Set<string>();
              activeTerminalStreams.set(sessionId, streams);
            }
            if (streams.has(streamId)) {
              return false;
            }
            streams.add(streamId);
            return true;
          };
          const markTerminalStreamDisabled = (sessionId: string, streamId: string): boolean => {
            const streams = activeTerminalStreams.get(sessionId);
            if (!streams || !streams.has(streamId)) {
              return false;
            }
            streams.delete(streamId);
            if (streams.size === 0) {
              activeTerminalStreams.delete(sessionId);
            }
            return true;
          };
          let browserStreamAutoStarted = false;
          const desktopStreamAutoStarted = false;
          let completionDetails: { exitCode: number; duration: number } | null = null;
          const browserFrameThrottle = new Map<string, FrameThrottleState>();
          const desktopFrameThrottle = new Map<string, FrameThrottleState>();
          const registryStreamId = streamId || `provider-invocations:${actualSessionId}`;

          const clearFrameThrottle = (map: Map<string, FrameThrottleState>, sessionKey: string) => {
            const state = map.get(sessionKey);
            if (state?.timeout) {
              clearTimeout(state.timeout);
            }
            map.delete(sessionKey);
          };

          const enqueueFrameEmission = (
            map: Map<string, FrameThrottleState>,
            sessionKey: string,
            interval: number,
            emit: () => void
          ) => {
            const now = Date.now();
            let existingState = map.get(sessionKey);
            if (!existingState) {
              existingState = { lastSent: 0, pending: null, timeout: null };
              map.set(sessionKey, existingState);
            }
            const state = existingState;

            if (now - state.lastSent >= interval) {
              state.lastSent = now;
              emit();
              return;
            }

            state.pending = emit;
            if (!state.timeout) {
              const delay = Math.max(0, interval - (now - state.lastSent));
              state.timeout = setTimeout(() => {
                state.timeout = null;
                const pendingEmit = state.pending;
                state.pending = null;
                if (pendingEmit) {
                  state.lastSent = Date.now();
                  pendingEmit();
                }
              }, delay);
            }
          };

          // Function to check if all conditions are met to send complete event
          const checkAndSendComplete = () => {
            if (!finished || !completionDetails) return; // CLI hasn't exited yet

            const pendingApprovals =
              toolApprovalService.listPendingApprovalsForSession(actualSessionId);
            const hasPendingApproval = pendingApprovals.length > 0;

            // Check if any app stream hasn't sent first frame yet
            const hasDesktopStreamWaiting = Array.from(activeDesktopStreams.values()).some(
              streamMap => Array.from(streamMap.values()).some(stream => !stream.firstFrameSent)
            );
            const activeDesktopStreamCount = Array.from(activeDesktopStreams.values()).reduce(
              (total, streamMap) => total + streamMap.size,
              0
            );

            if (!hasPendingApproval && !hasDesktopStreamWaiting) {
              // All conditions satisfied - send complete
              console.log('✅ [ProviderInvocationRouter] All conditions met, sending complete:', {
                sessionId: actualSessionId,
                agentId,
                hasPendingApproval,
                hasDesktopStreamWaiting,
              });

              // Mark session as completed in registry
              const registryEntry = getProviderInvocationEntry(registryStreamId);
              if (registryEntry) {
                registryEntry.status = 'completed';
                registerProviderInvocation(registryStreamId, registryEntry, { persist: true });
              }

              safeWrite({
                type: 'complete',
                success: completionDetails.exitCode === 0,
                exitCode: completionDetails.exitCode,
                duration: completionDetails.duration,
                sessionId: actualSessionId,
                agentId,
                status: 'completed',
              });
              activeTerminalStreams.delete(actualSessionId);

              // NOTE: We do NOT unregister the provider invocation on completion
              // Sessions should remain registered so they can be reconnected to
              // This allows users to close/reopen dialogs and still see completed sessions
              // The session will be cleaned up later by a background job or manual cleanup
              console.log(
                `✅ [ProviderInvocationRouter] Session completed but keeping it registered: ${registryStreamId}`
              );

              if (!res.writableEnded) {
                res.end();
              }
            } else {
              console.log('⏸️ [ProviderInvocationRouter] Cannot send complete yet:', {
                sessionId: actualSessionId,
                hasPendingApproval,
                hasDesktopStreamWaiting,
                activeDesktopStreamsCount: activeDesktopStreamCount,
              });
            }
          };

          const safeWrite = (event: Record<string, unknown>) => {
            if (clientDisconnected || res.writableEnded) {
              return;
            }

            try {
              const now = Date.now();
              const extractTimestamp = (value: unknown): number | null => {
                if (typeof value === 'number' && Number.isFinite(value)) {
                  return value;
                }
                if (typeof value === 'string' && value.trim().length > 0) {
                  const parsed = Date.parse(value);
                  return Number.isNaN(parsed) ? null : parsed;
                }
                return null;
              };

              let sourceTimestamp: number | null = null;
              if (typeof event?.timestamp !== 'undefined') {
                sourceTimestamp = extractTimestamp((event as any).timestamp);
              }
              if (sourceTimestamp === null && typeof (event as any)?.message === 'object') {
                sourceTimestamp = extractTimestamp((event as any).message?.timestamp as unknown);
              }
              if (sourceTimestamp === null && typeof (event as any)?.data === 'object') {
                const eventData = (event as any).data as Record<string, unknown>;
                sourceTimestamp = extractTimestamp(eventData?.timestamp);
                if (sourceTimestamp === null && typeof eventData?.metadata === 'object') {
                  sourceTimestamp = extractTimestamp(
                    (eventData.metadata as Record<string, unknown>)?.timestamp
                  );
                }
              }

              const serverTiming: Record<string, number> = {
                emittedAt: now,
              };
              if (sourceTimestamp !== null) {
                serverTiming.sourceTimestamp = sourceTimestamp;
                const delta = now - sourceTimestamp;
                if (Number.isFinite(delta) && delta >= 0) {
                  serverTiming.ingestLagMs = delta;
                }
              }

              (
                event as Record<string, unknown> & {
                  __serverTiming?: Record<string, number>;
                }
              ).__serverTiming = serverTiming;

              // Only log non-verbose events (skip thinking_full_replace spam)
              const eventType = typeof event?.type === 'string' ? event.type : 'unknown';
              const shouldLog = !['thinking_full_replace', 'thinking'].includes(eventType);
              if (eventType === 'message_added') {
                try {
                  const payload = (event as any).message ?? (event as any).data ?? {};
                  const rawTimestamp = payload.timestamp;
                  const messageTimestamp =
                    typeof rawTimestamp === 'number'
                      ? rawTimestamp
                      : typeof rawTimestamp === 'string'
                        ? Date.parse(rawTimestamp)
                        : NaN;
                  if (!Number.isNaN(messageTimestamp)) {
                    const lagMs = Date.now() - messageTimestamp;
                    if (lagMs > 500) {
                      console.log(
                        `⏱️ [ProviderInvocationRouter] message_added lag: ${lagMs}ms (session ${actualSessionId})`
                      );
                    }
                  }
                } catch {
                  // ignore metadata parsing failures
                }
              }

              if (
                shouldLog &&
                ![
                  'browser_stream_frame',
                  'browser_stream_begin',
                  'browser_stream_end',
                  'browser_console_stream_frame',
                  'browser_console_stream_begin',
                  'browser_console_stream_end',
                  'desktop_stream_frame',
                  'desktop_stream_begin',
                  'desktop_stream_end',
                ].includes(eventType)
              ) {
                console.log('[One-shot][SSE]', eventType, JSON.stringify(event).slice(0, 200));
              }

              res.write(`data: ${JSON.stringify(event)}\n\n`);

              // Broadcast to subscribers (e.g., per-session SSE endpoints)
              // Use broadcastToSubscribers to avoid infinite loop (safeWrite IS the primary writeEvent)
              broadcastToSubscribers(registryStreamId, event);

              // Update lastActivity in registry for this session
              if (actualSessionId) {
                const allInvocations = getActiveProviderInvocations();
                const sessionInvocation = allInvocations.find(
                  inv => inv.sessionId === actualSessionId
                );
                if (sessionInvocation) {
                  const registryEntry = getProviderInvocationEntry(sessionInvocation.streamId);
                  if (registryEntry) {
                    registryEntry.lastActivity = now;
                  }
                }
              }

              if (agentId && actualSessionId) {
                try {
                  if (eventType === 'browser_stream_frame') {
                    const payload = (event as any).data ?? event;
                    setImmediate(() => {
                      try {
                        const streamId = `${actualSessionId}:browser`;
                        const label =
                          typeof payload?.toolName === 'string' && payload.toolName
                            ? payload.toolName
                            : 'Browser';
                        const frameData =
                          typeof payload?.frame === 'string' ? payload.frame : payload?.data;
                        const format =
                          typeof payload?.format === 'string' ? payload.format : 'jpeg';
                        const assetInfo =
                          typeof frameData === 'string'
                            ? persistFrameAsset(
                                storageManager,
                                agentId,
                                actualSessionId,
                                streamId,
                                format,
                                frameData
                              )
                            : null;
                        if (assetInfo) {
                          const baseMetadata =
                            payload?.metadata && typeof payload.metadata === 'object'
                              ? { ...(payload.metadata as Record<string, unknown>) }
                              : {};
                          if (assetInfo.localPath) {
                            (baseMetadata as Record<string, unknown>).localPath =
                              assetInfo.localPath;
                          }

                          persistLiveStreamSnapshot(
                            storageManager,
                            agentId,
                            actualSessionId,
                            streamId,
                            {
                              streamType: 'browser',
                              title: label,
                              toolName: label,
                              status: 'running',
                              updatedAt: Date.now(),
                              media: {
                                kind: format.startsWith('video') ? 'video' : 'image',
                                path: assetInfo.path,
                                mimeType: assetInfo.mimeType,
                                label,
                                metadata:
                                  Object.keys(baseMetadata).length > 0 ? baseMetadata : null,
                              },
                              interaction: {
                                actions: ['hover', 'click', 'scroll', 'type'],
                                target: 'browser',
                                requiresFocus: true,
                              },
                            }
                          );
                        }
                      } catch (error) {
                        console.warn(
                          `⚠️ [ProviderInvocationRouter] Failed to persist browser frame for ${actualSessionId}:`,
                          error
                        );
                      }
                    });
                  } else if (eventType === 'desktop_stream_begin') {
                    const payload = (event as any).data ?? event;
                    const payloadStreamId =
                      typeof payload?.streamId === 'string' && payload.streamId.trim().length > 0
                        ? payload.streamId.trim()
                        : null;
                    const streamId = payloadStreamId
                      ? payloadStreamId
                      : deriveDesktopStreamId(actualSessionId, payload as Record<string, unknown>);
                    const label =
                      typeof payload?.appName === 'string' && payload.appName
                        ? payload.appName
                        : typeof payload?.windowTitle === 'string' && payload.windowTitle
                          ? payload.windowTitle
                          : 'App Stream';
                    const metadata: Record<string, unknown> = {
                      statusMessage: 'App stream starting',
                      streamId,
                    };
                    if (payload?.windowId !== undefined) {
                      metadata.windowId = payload.windowId;
                    }
                    if (payload?.windowIndex !== undefined) {
                      metadata.windowIndex = payload.windowIndex;
                    }
                    if (payload?.windowNumber !== undefined) {
                      metadata.windowNumber = payload.windowNumber;
                    }
                    if (payload?.totalWindows !== undefined) {
                      metadata.totalWindows = payload.totalWindows;
                    }
                    if (payload?.bounds !== undefined) {
                      metadata.bounds = payload.bounds;
                    }
                    persistLiveStreamSnapshot(storageManager, agentId, actualSessionId, streamId, {
                      streamType: 'app',
                      title: label,
                      toolName:
                        typeof payload?.toolName === 'string' && payload.toolName
                          ? payload.toolName
                          : label,
                      status: 'running',
                      updatedAt: Date.now(),
                      media: {
                        kind: 'text',
                        text: `Connecting to ${label} stream…`,
                        label,
                        format: 'plain',
                        metadata,
                      },
                      interaction: {
                        actions: ['click', 'scroll', 'type'],
                        target: 'app',
                        requiresFocus: true,
                      },
                    });
                  } else if (eventType === 'desktop_stream_frame') {
                    const payload = (event as any).data ?? event;
                    setImmediate(() => {
                      try {
                        const payloadStreamId =
                          typeof payload?.streamId === 'string' &&
                          payload.streamId.trim().length > 0
                            ? payload.streamId.trim()
                            : null;
                        const streamId = payloadStreamId
                          ? payloadStreamId
                          : deriveDesktopStreamId(
                              actualSessionId,
                              payload as Record<string, unknown>
                            );
                        const label =
                          typeof payload?.appName === 'string' && payload.appName
                            ? payload.appName
                            : typeof payload?.windowName === 'string' && payload.windowName
                              ? payload.windowName
                              : 'App Stream';
                        const frameData =
                          typeof payload?.frame === 'string' ? payload.frame : payload?.data;
                        const format =
                          typeof payload?.format === 'string' ? payload.format : 'jpeg';
                        const assetInfo =
                          typeof frameData === 'string'
                            ? persistFrameAsset(
                                storageManager,
                                agentId,
                                actualSessionId,
                                streamId,
                                format,
                                frameData
                              )
                            : null;
                        if (assetInfo) {
                          const baseMetadata =
                            payload?.metadata && typeof payload.metadata === 'object'
                              ? { ...(payload.metadata as Record<string, unknown>) }
                              : {};
                          (baseMetadata as Record<string, unknown>).streamId = streamId;
                          if (assetInfo.localPath) {
                            (baseMetadata as Record<string, unknown>).localPath =
                              assetInfo.localPath;
                          }

                          persistLiveStreamSnapshot(
                            storageManager,
                            agentId,
                            actualSessionId,
                            streamId,
                            {
                              streamType: 'app',
                              title: label,
                              toolName:
                                typeof payload?.toolName === 'string' ? payload.toolName : label,
                              status: 'running',
                              updatedAt: Date.now(),
                              media: {
                                kind: format.startsWith('video') ? 'video' : 'image',
                                path: assetInfo.path,
                                mimeType: assetInfo.mimeType,
                                label,
                                metadata:
                                  Object.keys(baseMetadata).length > 0 ? baseMetadata : null,
                              },
                              interaction: {
                                actions: ['click', 'scroll', 'type'],
                                target: 'app',
                                requiresFocus: true,
                              },
                            }
                          );
                        }
                      } catch (error) {
                        console.warn(
                          `⚠️ [ProviderInvocationRouter] Failed to persist desktop frame for ${actualSessionId}:`,
                          error
                        );
                      }
                    });
                  } else if (eventType === 'annotation_stream') {
                    const payload = (event as any).data ?? event;
                    const rawAnnotationId =
                      typeof payload?.annotationId === 'string' &&
                      payload.annotationId.trim().length > 0
                        ? payload.annotationId.trim()
                        : `annotation_${Date.now()}`;
                    const streamId = `${actualSessionId}:annotation_${sanitizeStreamId(rawAnnotationId)}`;
                    const label =
                      typeof payload?.label === 'string' && payload.label.trim().length > 0
                        ? payload.label.trim()
                        : typeof payload?.text === 'string' && payload.text.trim().length > 0
                          ? payload.text.trim()
                          : 'Annotation';
                    const metadata: Record<string, unknown> = {
                      annotationId: rawAnnotationId,
                      statusMessage: 'Annotation captured',
                    };
                    if (payload?.assetPath) {
                      metadata.assetPath = payload.assetPath;
                    }
                    if (payload?.annotatedAssetPath) {
                      metadata.annotatedAssetPath = payload.annotatedAssetPath;
                    }
                    if (payload?.boundingBox) {
                      metadata.boundingBox = payload.boundingBox;
                    }
                    if (payload?.normalizedBoundingBox) {
                      metadata.normalizedBoundingBox = payload.normalizedBoundingBox;
                    }
                    if (payload?.imageWidth !== undefined) {
                      metadata.imageWidth = payload.imageWidth;
                    }
                    if (payload?.imageHeight !== undefined) {
                      metadata.imageHeight = payload.imageHeight;
                    }
                    if (payload?.timestamp) {
                      metadata.timestamp = payload.timestamp;
                    }

                    const imageDataUrl =
                      typeof payload?.imageDataUrl === 'string' &&
                      payload.imageDataUrl.trim().length > 0
                        ? payload.imageDataUrl.trim()
                        : null;
                    if (imageDataUrl) {
                      metadata.imageDataUrl = imageDataUrl;
                    }

                    persistLiveStreamSnapshot(storageManager, agentId, actualSessionId, streamId, {
                      streamType: 'annotation',
                      title: label,
                      toolName: label,
                      status: 'running',
                      updatedAt: Date.now(),
                      media: {
                        kind: 'text',
                        text: `${label} annotation ready`,
                        label,
                        format: 'plain',
                        metadata,
                      },
                      interaction: null,
                    });
                  } else if (eventType === 'browser_stream_end') {
                    const payload = (event as any).data ?? event;
                    const reason =
                      typeof payload?.reason === 'string' && payload.reason.trim().length > 0
                        ? payload.reason.trim()
                        : null;
                    const streamId = `${actualSessionId}:browser`;
                    const existingState =
                      agentId && typeof agentId === 'string'
                        ? loadLiveStreamState(storageManager, agentId, actualSessionId)[streamId]
                        : undefined;
                    const existingMedia =
                      existingState && typeof existingState.media === 'object'
                        ? (existingState.media as Record<string, unknown>)
                        : null;
                    const label =
                      (typeof payload?.toolName === 'string' && payload.toolName.trim().length > 0
                        ? payload.toolName.trim()
                        : null) ??
                      (typeof existingState?.title === 'string' && existingState.title.trim().length
                        ? existingState.title.trim()
                        : null) ??
                      'Browser';
                    const finalizeBrowserStream = async () => {
                      const statusMessage =
                        reason === 'error' ? 'Browser stream ended due to an error.' : null;
                      let recordingInfo: { recordingPath?: string; thumbnailPath?: string } | null =
                        null;
                      if (browserService && agentId) {
                        try {
                          recordingInfo = await browserService.ensureSessionRecordingAssets(
                            actualSessionId,
                            agentId
                          );
                        } catch (error) {
                          console.warn(
                            `⚠️ [ProviderInvocationRouter] Failed to finalize browser recording for ${actualSessionId}:`,
                            error
                          );
                        }
                      }

                      const snapshotResult = buildReplaySnapshot({
                        streamType: 'browser',
                        title: label,
                        toolName: label,
                        statusWithoutRecording: reason === 'error' ? 'error' : 'ended',
                        statusMessage: statusMessage ?? undefined,
                        reason: reason ?? null,
                        recordingInfo,
                        existingMedia,
                        extraMetadata: {
                          ...(statusMessage ? { statusMessage } : {}),
                          reason: reason ?? null,
                        },
                      });

                      persistLiveStreamSnapshot(
                        storageManager,
                        agentId,
                        actualSessionId,
                        streamId,
                        snapshotResult.update
                      );

                      if (snapshotResult.kind === 'recording' && recordingInfo?.recordingPath) {
                        console.log(
                          `🎥 [ProviderInvocationRouter] Persisted browser recording for ${actualSessionId}: ${recordingInfo.recordingPath}`
                        );
                      }

                      void stopBrowserConsoleStream(
                        'browser_stream_end',
                        statusMessage ?? 'Browser stream ended.'
                      );
                    };

                    void finalizeBrowserStream();
                  } else if (eventType === 'browser_console_stream_begin') {
                    const payload = (event as any).data ?? event;
                    const streamId = `${actualSessionId}:browser_console`;
                    const label =
                      typeof payload?.toolName === 'string' && payload.toolName.trim().length > 0
                        ? payload.toolName.trim()
                        : 'Browser Console';
                    persistLiveStreamSnapshot(storageManager, agentId, actualSessionId, streamId, {
                      streamType: 'browser',
                      title: label,
                      toolName: label,
                      status: 'running',
                      updatedAt: Date.now(),
                      media: {
                        kind: 'text',
                        text: 'Listening for console output…',
                        label,
                        format: 'plain',
                        metadata: {
                          statusMessage: 'Stream starting',
                          streamSubtype: 'browser_console',
                        },
                      },
                    });
                  } else if (eventType === 'browser_console_stream_frame') {
                    const payload = (event as any).data ?? event;
                    const streamId = `${actualSessionId}:browser_console`;
                    const label =
                      typeof payload?.toolName === 'string' && payload.toolName.trim().length > 0
                        ? payload.toolName.trim()
                        : 'Browser Console';
                    const rawText =
                      typeof payload?.text === 'string' ? payload.text : (payload?.line ?? '');
                    const text =
                      typeof rawText === 'string' && rawText.length > 20000
                        ? rawText.slice(rawText.length - 20000)
                        : rawText;
                    const metadata: Record<string, unknown> = {
                      streamSubtype: 'browser_console',
                      statusMessage: 'Streaming console output',
                    };
                    if (payload?.sequence !== undefined) {
                      metadata.sequence = payload.sequence;
                    }
                    if (payload?.level) {
                      metadata.level = payload.level;
                    }
                    if (payload?.timestamp) {
                      metadata.timestamp = payload.timestamp;
                    }
                    if (payload?.line) {
                      metadata.latestLine = payload.line;
                    }
                    if (payload?.args) {
                      metadata.args = payload.args;
                    }
                    if (payload?.location) {
                      metadata.location = payload.location;
                    }
                    persistLiveStreamSnapshot(storageManager, agentId, actualSessionId, streamId, {
                      streamType: 'browser',
                      title: label,
                      toolName: label,
                      status: 'running',
                      updatedAt: Date.now(),
                      media: {
                        kind: 'text',
                        text: text,
                        label,
                        format: 'plain',
                        metadata,
                      },
                    });
                  } else if (eventType === 'browser_console_stream_end') {
                    const payload = (event as any).data ?? event;
                    const streamId = `${actualSessionId}:browser_console`;
                    const label =
                      typeof payload?.toolName === 'string' && payload.toolName.trim().length > 0
                        ? payload.toolName.trim()
                        : 'Browser Console';
                    const reason =
                      typeof payload?.reason === 'string' && payload.reason.trim().length > 0
                        ? payload.reason.trim()
                        : 'ended';
                    const message =
                      typeof payload?.message === 'string' && payload.message.trim().length > 0
                        ? payload.message.trim()
                        : reason === 'error'
                          ? 'Console stream ended due to an error.'
                          : 'Console stream ended.';
                    persistLiveStreamSnapshot(storageManager, agentId, actualSessionId, streamId, {
                      streamType: 'browser',
                      title: label,
                      toolName: label,
                      status: reason === 'error' ? 'error' : 'ended',
                      updatedAt: Date.now(),
                      media: {
                        kind: 'text',
                        text: message,
                        label,
                        format: 'plain',
                        metadata: {
                          statusMessage: message,
                          reason,
                          streamSubtype: 'browser_console',
                        },
                      },
                    });
                  } else if (eventType === 'desktop_stream_end') {
                    const payload = (event as any).data ?? event;
                    const payloadStreamId =
                      typeof payload?.streamId === 'string' && payload.streamId.trim().length > 0
                        ? payload.streamId.trim()
                        : null;
                    const streamId = payloadStreamId
                      ? payloadStreamId
                      : deriveDesktopStreamId(actualSessionId, payload as Record<string, unknown>);
                    const label =
                      typeof payload?.appName === 'string' && payload.appName
                        ? payload.appName
                        : typeof payload?.windowName === 'string' && payload.windowName
                          ? payload.windowName
                          : typeof payload?.toolName === 'string' && payload.toolName
                            ? payload.toolName
                            : 'App Stream';
                    const reason =
                      typeof payload?.reason === 'string' && payload.reason.trim().length > 0
                        ? payload.reason.trim()
                        : null;
                    const message =
                      typeof payload?.message === 'string' && payload.message.trim().length > 0
                        ? payload.message.trim()
                        : reason === 'window_not_found'
                          ? 'App stream ended because no windows were available.'
                          : reason === 'error'
                            ? 'App stream ended due to an error.'
                            : 'App stream ended.';
                    persistLiveStreamSnapshot(storageManager, agentId, actualSessionId, streamId, {
                      streamType: 'app',
                      title: label,
                      toolName:
                        typeof payload?.toolName === 'string' && payload.toolName
                          ? payload.toolName
                          : label,
                      status:
                        reason === 'error' || reason === 'window_not_found' ? 'error' : 'ended',
                      updatedAt: Date.now(),
                      media: {
                        kind: 'text',
                        text: message,
                        label,
                        format: 'plain',
                        metadata: {
                          statusMessage: message,
                          reason,
                          streamId,
                          windowId: payload?.windowId ?? null,
                          windowIndex: payload?.windowIndex ?? null,
                          windowNumber: payload?.windowNumber ?? null,
                          windowCount: payload?.windowCount ?? null,
                        },
                      },
                    });
                  } else if (eventType === 'tool_start') {
                    const payloadData = (event as any)?.data ?? {};
                    const toolName =
                      typeof payloadData?.toolName === 'string' ? payloadData.toolName : null;
                    const terminalContext = resolveTerminalStreamContext(
                      actualSessionId,
                      payloadData
                    );

                    if (terminalContext) {
                      const { streamId, title, metadata } = terminalContext;
                      const streamMetadata = { ...metadata };
                      if (!payloadData.metadata || typeof payloadData.metadata !== 'object') {
                        payloadData.metadata = {};
                      }
                      Object.assign(
                        payloadData.metadata as Record<string, unknown>,
                        streamMetadata
                      );
                      (payloadData.metadata as Record<string, unknown>).streamId = streamId;
                      if (
                        typeof payloadData.terminalSessionId !== 'string' &&
                        typeof streamMetadata.terminalSessionId === 'string'
                      ) {
                        payloadData.terminalSessionId = streamMetadata.terminalSessionId as string;
                      }
                      const hasInteractiveTerminalSession =
                        typeof streamMetadata.terminalSessionId === 'string' &&
                        streamMetadata.terminalSessionId.trim().length > 0;

                      if (hasInteractiveTerminalSession) {
                        persistLiveStreamSnapshot(
                          storageManager,
                          agentId,
                          actualSessionId,
                          streamId,
                          {
                            streamType: 'terminal',
                            title,
                            toolName: toolName || title,
                            status: 'running',
                            updatedAt: Date.now(),
                            media: {
                              kind: 'text',
                              text: `🔌 ${toolName || 'Terminal stream ready'}`,
                              label: title,
                              format: 'plain',
                              metadata:
                                Object.keys(streamMetadata).length > 0 ? streamMetadata : null,
                            },
                            interaction: {
                              actions: ['type'],
                              target: 'terminal',
                              requiresFocus: true,
                            },
                          }
                        );
                        const enableMetadata =
                          Object.keys(streamMetadata).length > 0 ? streamMetadata : null;
                        if (markTerminalStreamEnabled(actualSessionId, streamId)) {
                          safeWrite({
                            type: 'terminal_stream_enable',
                            data: {
                              sessionId: actualSessionId,
                              streamId,
                              toolName: toolName || title,
                              terminalSessionId: streamMetadata.terminalSessionId,
                              metadata: enableMetadata,
                            },
                          });
                        }
                      }
                    } else if (isDesktopToolEvent(payloadData)) {
                      void startDesktopStream(payloadData);
                    }
                  } else if (eventType === 'tool_complete' || eventType === 'tool_error') {
                    const payloadData = (event as any)?.data ?? {};
                    const toolName =
                      typeof payloadData?.toolName === 'string' ? payloadData.toolName : null;
                    const isError = eventType === 'tool_error';

                    // Handle browser close completion - update live stream with recording path and thumbnail
                    if (toolName === '1p_browser_close_browser' && !isError && agentId) {
                      const metadata = payloadData?.metadata || payloadData?._meta;
                      const recordingPath =
                        typeof metadata?.recordingPath === 'string' ? metadata.recordingPath : null;
                      const thumbnailPath =
                        typeof metadata?.thumbnailPath === 'string' ? metadata.thumbnailPath : null;
                      if (recordingPath) {
                        const browserStreamId = `${actualSessionId}:browser`;
                        const mediaUpdate: any = {
                          kind: 'video' as const,
                          path: recordingPath,
                        };
                        // Add thumbnail as metadata if available
                        if (thumbnailPath) {
                          mediaUpdate.metadata = { thumbnailPath };
                        }
                        persistLiveStreamSnapshot(
                          storageManager,
                          agentId,
                          actualSessionId,
                          browserStreamId,
                          {
                            status: 'ended',
                            updatedAt: Date.now(),
                            media: mediaUpdate,
                          }
                        );
                        console.log(
                          `🎥 [ProviderInvocationRouter] Updated browser stream with recording: ${recordingPath}${thumbnailPath ? ` (thumbnail: ${thumbnailPath})` : ''}`
                        );
                      }
                    }

                    const terminalContext = resolveTerminalStreamContext(
                      actualSessionId,
                      payloadData
                    );

                    if (terminalContext) {
                      const { streamId, title, metadata } = terminalContext;
                      const streamMetadata = { ...metadata };
                      if (!payloadData.metadata || typeof payloadData.metadata !== 'object') {
                        payloadData.metadata = {};
                      }
                      Object.assign(
                        payloadData.metadata as Record<string, unknown>,
                        streamMetadata
                      );
                      if (
                        typeof payloadData.terminalSessionId !== 'string' &&
                        typeof streamMetadata.terminalSessionId === 'string'
                      ) {
                        payloadData.terminalSessionId = streamMetadata.terminalSessionId as string;
                      }

                      const textOutput = extractTerminalText(payloadData);

                      const mediaPayload = (message: string) => ({
                        kind: 'text' as const,
                        text: message,
                        label: title,
                        format: 'plain',
                        metadata: Object.keys(streamMetadata).length > 0 ? streamMetadata : null,
                      });

                      const hasInteractiveTerminalSession =
                        typeof streamMetadata.terminalSessionId === 'string' &&
                        streamMetadata.terminalSessionId.trim().length > 0;

                      if (hasInteractiveTerminalSession) {
                        persistLiveStreamSnapshot(
                          storageManager,
                          agentId,
                          actualSessionId,
                          streamId,
                          {
                            streamType: 'terminal',
                            title,
                            toolName: toolName || title,
                            status: 'running',
                            updatedAt: Date.now(),
                            media: mediaPayload(
                              textOutput ||
                                (isError
                                  ? '⚠️ Terminal stream reported an error.'
                                  : 'Terminal stream active')
                            ),
                            interaction: {
                              actions: ['type'],
                              target: 'terminal',
                              requiresFocus: true,
                            },
                          }
                        );
                      }

                      if (
                        hasInteractiveTerminalSession &&
                        (streamMetadata.sessionClosed === true ||
                          streamMetadata.sessionEnded === true)
                      ) {
                        const disableMetadata =
                          Object.keys(streamMetadata).length > 0 ? { ...streamMetadata } : null;
                        if (markTerminalStreamDisabled(actualSessionId, streamId)) {
                          const exitMessage =
                            typeof payloadData?.reason === 'string' &&
                            payloadData.reason.trim().toLowerCase() === 'error'
                              ? 'Terminal stream encountered an error.'
                              : 'Terminal exited.';

                          const existingState = loadLiveStreamState(
                            storageManager,
                            agentId,
                            actualSessionId
                          );
                          const existingSnapshot = existingState[streamId];
                          const existingText =
                            existingSnapshot &&
                            existingSnapshot.media &&
                            existingSnapshot.media.kind === 'text' &&
                            typeof existingSnapshot.media.text === 'string'
                              ? existingSnapshot.media.text
                              : '';

                          const combinedText = existingText
                            ? `${existingText.trimEnd()}\n${exitMessage}`
                            : exitMessage;

                          const persistedMetadata = disableMetadata ? { ...disableMetadata } : {};
                          persistedMetadata.statusMessage = exitMessage;
                          persistedMetadata.reason =
                            typeof payloadData?.reason === 'string'
                              ? payloadData.reason
                              : 'session_closed';

                          persistLiveStreamSnapshot(
                            storageManager,
                            agentId,
                            actualSessionId,
                            streamId,
                            {
                              streamType: 'terminal',
                              title,
                              toolName: toolName || title,
                              status:
                                typeof payloadData?.reason === 'string' &&
                                payloadData.reason.trim().toLowerCase() === 'error'
                                  ? 'error'
                                  : 'ended',
                              updatedAt: Date.now(),
                              media: {
                                kind: 'text',
                                text: combinedText,
                                label: title,
                                format: 'plain',
                                metadata:
                                  Object.keys(persistedMetadata).length > 0
                                    ? persistedMetadata
                                    : null,
                              },
                              interaction: null,
                            }
                          );

                          safeWrite({
                            type: 'terminal_stream_disable',
                            data: {
                              sessionId: actualSessionId,
                              streamId,
                              toolName: toolName || title,
                              terminalSessionId: streamMetadata.terminalSessionId,
                              reason: 'session_closed',
                              metadata: disableMetadata,
                            },
                          });
                        }
                      }
                    }
                  }
                } catch (persistError) {
                  console.warn(
                    '⚠️ [ProviderInvocationRouter] Failed to persist live stream snapshot:',
                    persistError
                  );
                }
              }

              // After forwarding paused_action_resolved event, check if we can complete session
              if (eventType === 'paused_action_resolved') {
                console.log(
                  '✅ [ProviderInvocationRouter] Approval resolved, checking if can complete:',
                  {
                    sessionId: actualSessionId,
                    finished,
                  }
                );
                checkAndSendComplete();
              }

              if (browserService) {
                const eventPayload = event as any;
                if (eventType === 'tool_start' && isBrowserToolEvent(eventPayload?.data)) {
                  if (toolsProviderService && eventPayload?.data?.toolName) {
                    void (async () => {
                      try {
                        const tool = await toolsProviderService.findTool(
                          eventPayload.data.toolName
                        );
                        if (tool?.browserStreamLabel) {
                          if (!eventPayload.data.metadata) {
                            eventPayload.data.metadata = {};
                          }
                          eventPayload.data.metadata.browserStreamLabel = tool.browserStreamLabel;
                        }
                      } catch (lookupError) {
                        console.warn('⚠️ [Browser] Failed to enrich tool metadata:', lookupError);
                      } finally {
                        await startBrowserStream(eventPayload?.data);
                      }
                    })();
                  } else {
                    void startBrowserStream(eventPayload?.data);
                  }
                } else if (eventType === 'browser_stream_enable') {
                  const requestData =
                    eventPayload?.data && typeof eventPayload.data === 'object'
                      ? eventPayload.data
                      : eventPayload;
                  const force = requestData?.force === true;
                  const label =
                    typeof requestData?.toolName === 'string' ? requestData.toolName : null;
                  void startBrowserStream(requestData, { force, label: label ?? undefined });
                } else if (eventType === 'browser_stream_disable') {
                  const reason =
                    typeof eventPayload?.data?.reason === 'string'
                      ? eventPayload.data.reason
                      : undefined;
                  void stopBrowserStream(reason ?? 'disabled');
                } else if (eventType === 'browser_console_stream_enable') {
                  const requestData =
                    eventPayload?.data && typeof eventPayload.data === 'object'
                      ? eventPayload.data
                      : eventPayload;
                  void startBrowserConsoleStream(requestData);
                } else if (eventType === 'browser_console_stream_disable') {
                  const disableData =
                    eventPayload?.data && typeof eventPayload.data === 'object'
                      ? eventPayload.data
                      : eventPayload;
                  const reason =
                    typeof disableData?.reason === 'string' ? disableData.reason : 'disabled';
                  const message =
                    typeof disableData?.message === 'string' ? disableData.message : undefined;
                  void stopBrowserConsoleStream(reason, message);
                } else if (eventType === 'tool_error' && isBrowserToolEvent(eventPayload?.data)) {
                  void stopBrowserStream(eventType);
                  void stopBrowserConsoleStream('tool_error');
                } else if (eventType === 'error') {
                  void stopBrowserStream('error');
                  void stopBrowserConsoleStream('error');
                } else if (eventType === 'complete') {
                  if (!autoStartBrowserStream) {
                    void stopBrowserStream('complete');
                  }
                }
              }

              if (desktopCapturerService) {
                const eventPayload = event as any;
                // Debug logging disabled to reduce console spam
                // console.log(
                //   `🔍 [App Stream Check] eventType: "${eventType}", hasData: ${!!eventPayload?.data}`
                // );

                // Enrich tool_start events with metadata from tool registry
                if (eventType === 'tool_start' && eventPayload?.data && toolsProviderService) {
                  const toolName = eventPayload.data.toolName;
                  console.log(
                    `🔍 [App Stream] tool_start event received: ${toolName}, hasDesktopAppleBundleId: ${!!eventPayload.data.metadata?.desktopAppleBundleId}`
                  );

                  if (toolName && !eventPayload.data.metadata?.desktopAppleBundleId) {
                    // IMPORTANT: Use async IIFE to await enrichment before checking
                    // We must enrich metadata BEFORE checking isDesktopToolEvent
                    void (async () => {
                      try {
                        // Special handling for open_application tool - extract bundleId from arguments
                        if (
                          toolName === '1p_desktop_open_application' &&
                          eventPayload.data.arguments
                        ) {
                          const args = eventPayload.data.arguments;
                          const bundleId = args.bundleId;

                          if (bundleId) {
                            if (!eventPayload.data.metadata) {
                              eventPayload.data.metadata = {};
                            }
                            eventPayload.data.metadata.desktopAppleBundleId = bundleId;
                            console.log(
                              `🔧 [App Stream] Extracted bundleId from open_application args: ${bundleId}`
                            );
                          } else if (args.appName) {
                            // If only appName is provided, we'll need to resolve the bundleId
                            // For now, log it and let the tool execution handle streaming via tool_result
                            console.log(
                              `📝 [App Stream] open_application has appName but no bundleId: ${args.appName}`
                            );
                          }
                        }

                        const tool = await toolsProviderService.findTool(toolName);
                        if (tool?.desktopAppleBundleId) {
                          if (!eventPayload.data.metadata) {
                            eventPayload.data.metadata = {};
                          }
                          eventPayload.data.metadata.desktopAppleBundleId =
                            tool.desktopAppleBundleId;
                          console.log(
                            `🔧 [App Stream] Enriched tool_start with desktopAppleBundleId: ${tool.desktopAppleBundleId}`
                          );
                        }

                        // Now check after enrichment is complete
                        if (isDesktopToolEvent(eventPayload.data)) {
                          console.log(
                            '✅ [App Stream] Starting app stream for tool_start event'
                          );
                          void startDesktopStream(eventPayload.data);
                        }
                      } catch (error) {
                        console.warn('⚠️  [App Stream] Failed to enrich tool metadata:', error);
                        // Fallback: check without enrichment
                        if (isDesktopToolEvent(eventPayload.data)) {
                          void startDesktopStream(eventPayload.data);
                        }
                      }
                    })();
                  } else if (isDesktopToolEvent(eventPayload.data)) {
                    // Already has desktopAppleBundleId or no toolsProviderService - check immediately
                    console.log(
                      '✅ [App Stream] Starting app stream for tool_start event (metadata already present)'
                    );
                    void startDesktopStream(eventPayload.data);
                  }
                } else if (
                  (eventType === 'tool_result' || eventType === 'tool_complete') &&
                  eventPayload?.data
                ) {
                  // Check tool_result/tool_complete events for app streaming metadata
                  // (MCP tools use tool_complete, Claude native tools use tool_result)
                  // Extract metadata from the result's _meta field
                  const result = eventPayload.data.result;
                  // Check both locations: _meta.desktopAppleBundleId and _meta.data.desktopAppleBundleId
                  // (view-application passes metadata as 'data' param, so it ends up in _meta.data)
                  const bundleId =
                    result?._meta?.desktopAppleBundleId ??
                    result?._meta?.data?.desktopAppleBundleId;
                  if (bundleId) {
                    console.log(
                      `🔍 [App Stream] ${eventType} has desktopAppleBundleId: ${bundleId}`
                    );

                    // Create metadata if it doesn't exist
                    if (!eventPayload.data.metadata) {
                      eventPayload.data.metadata = {};
                    }

                    // Copy the bundleId to metadata for streaming
                    eventPayload.data.metadata.desktopAppleBundleId = bundleId;

                    // Start app streaming
                    console.log(
                      `✅ [App Stream] Starting app stream from ${eventType} event`
                    );
                    void startDesktopStream(eventPayload.data);
                  }
                } else if (eventType === 'tool_error' && isDesktopToolEvent(eventPayload?.data)) {
                  const streamKey = resolveDesktopStreamKeyFromPayload(eventPayload?.data);
                  void stopDesktopStream(eventType, streamKey);
                } else if (eventType === 'error') {
                  void stopDesktopStream('error');
                } else if (eventType === 'complete') {
                  // Session complete - stop all app streams
                  void stopDesktopStream('complete');
                }
              }
            } catch (writeError) {
              console.warn('⚠️ [ProviderInvocationRouter] Failed to send SSE event:', writeError);
            }
          };

          async function startBrowserConsoleStream(requestData: any): Promise<void> {
            if (!browserService) {
              return;
            }

            const existing = activeBrowserConsoleStreams.get(actualSessionId);
            if (existing) {
              return;
            }

            const metadataRecord =
              requestData?.metadata && typeof requestData.metadata === 'object'
                ? (requestData.metadata as Record<string, any>)
                : {};
            const configuredLabel =
              typeof requestData?.toolName === 'string' && requestData.toolName.trim().length > 0
                ? requestData.toolName.trim()
                : typeof metadataRecord.browserConsoleLabel === 'string' &&
                    metadataRecord.browserConsoleLabel.trim().length > 0
                  ? metadataRecord.browserConsoleLabel.trim()
                  : 'Browser Console';

            const historyLimit =
              typeof requestData?.historyLimit === 'number' &&
              Number.isFinite(requestData.historyLimit)
                ? Math.max(1, Math.floor(requestData.historyLimit))
                : 400;
            const includeHistory = requestData?.includeHistory === false ? false : true;

            const state = {
              stop: async () => {},
              toolName: configuredLabel,
              buffer: [] as string[],
              maxLines: historyLimit,
            };

            activeBrowserConsoleStreams.set(actualSessionId, state);

            const streamId = `${actualSessionId}:browser_console`;

            try {
              const unsubscribe = await browserService.startConsoleStream(
                actualSessionId,
                frame => {
                  const streamState = activeBrowserConsoleStreams.get(actualSessionId);
                  if (!streamState) {
                    return;
                  }

                  const entry =
                    frame && typeof frame === 'object' && frame.entry
                      ? (frame.entry as Record<string, any>)
                      : {};
                  const timestamp =
                    typeof entry?.timestamp === 'number' && Number.isFinite(entry.timestamp)
                      ? entry.timestamp
                      : Date.now();
                  const level =
                    typeof entry?.type === 'string' && entry.type.trim().length > 0
                      ? entry.type.trim()
                      : 'log';
                  const text = typeof entry?.text === 'string' ? entry.text : '';
                  const args = Array.isArray(entry?.args) ? entry.args : [];
                  const argsText =
                    args.length > 0 ? ` ${args.map(arg => String(arg)).join(' ')}` : '';
                  const location =
                    typeof entry?.location === 'string' && entry.location.trim().length > 0
                      ? ` (${entry.location.trim()})`
                      : '';
                  const line =
                    `[${new Date(timestamp).toISOString()}] [${level.toUpperCase()}] ${text}${argsText}${location}`.trim();

                  if (line) {
                    streamState.buffer.push(line);
                    if (streamState.buffer.length > streamState.maxLines) {
                      streamState.buffer.splice(
                        0,
                        streamState.buffer.length - streamState.maxLines
                      );
                    }
                  }

                  const aggregatedText = streamState.buffer.join('\n');

                  safeWrite({
                    type: 'browser_console_stream_frame',
                    data: {
                      sessionId: actualSessionId,
                      streamId,
                      toolName: streamState.toolName,
                      text: aggregatedText,
                      line,
                      sequence: frame?.sequence,
                      isReplay: frame?.isReplay === true,
                      level,
                      timestamp,
                      location: entry?.location,
                      args,
                    },
                  });
                },
                {
                  includeHistory,
                  historyLimit,
                }
              );

              state.stop = async () => {
                try {
                  unsubscribe();
                } catch (unsubscribeError) {
                  console.warn(
                    `⚠️ [ProviderInvocationRouter] Failed to unsubscribe browser console stream for ${actualSessionId}:`,
                    unsubscribeError
                  );
                }
              };

              safeWrite({
                type: 'browser_console_stream_begin',
                data: {
                  sessionId: actualSessionId,
                  streamId,
                  toolName: state.toolName,
                },
              });
            } catch (error) {
              activeBrowserConsoleStreams.delete(actualSessionId);
              console.warn(
                `⚠️ [ProviderInvocationRouter] Failed to start browser console stream for session ${actualSessionId}:`,
                error
              );
              safeWrite({
                type: 'browser_console_stream_end',
                data: {
                  sessionId: actualSessionId,
                  streamId,
                  toolName: configuredLabel,
                  reason: 'error',
                  message: error instanceof Error ? error.message : String(error),
                },
              });
            }
          }

          async function stopBrowserConsoleStream(
            reason?: string,
            message?: string
          ): Promise<void> {
            const streamState = activeBrowserConsoleStreams.get(actualSessionId);
            if (!streamState) {
              return;
            }

            activeBrowserConsoleStreams.delete(actualSessionId);

            try {
              await streamState.stop();
            } catch (error) {
              console.warn(
                `⚠️ [ProviderInvocationRouter] Failed to stop browser console stream for session ${actualSessionId}:`,
                error
              );
            }

            safeWrite({
              type: 'browser_console_stream_end',
              data: {
                sessionId: actualSessionId,
                streamId: `${actualSessionId}:browser_console`,
                toolName: streamState.toolName,
                reason: reason ?? 'ended',
                message,
              },
            });
          }

          async function startBrowserStream(
            toolEventData: any,
            options?: { force?: boolean; label?: string | null }
          ): Promise<void> {
            if (!browserService) {
              return;
            }
            if (activeBrowserStreams.has(actualSessionId)) {
              if (options?.force) {
                await stopBrowserStream('force_restart');
              } else {
                return;
              }
            }

            const originalToolName =
              typeof toolEventData?.toolName === 'string' ? toolEventData.toolName : null;
            const metadataRecord =
              toolEventData?.metadata && typeof toolEventData.metadata === 'object'
                ? (toolEventData.metadata as Record<string, any>)
                : {};
            const configuredLabel =
              typeof options?.label === 'string' && options.label.trim().length > 0
                ? options.label.trim()
                : typeof metadataRecord.browserStreamLabel === 'string'
                  ? metadataRecord.browserStreamLabel.trim()
                  : '';
            const defaultBrowserLabel = 'Browser';
            const toolLabel = configuredLabel.length > 0 ? configuredLabel : defaultBrowserLabel;
            const focusRequested =
              toolEventData?.focus === true ||
              toolEventData?.focus === 'true' ||
              metadataRecord.focus === true ||
              metadataRecord.focus === 'true' ||
              options?.force === true;
            if (focusRequested) {
              metadataRecord.focus = true;
            }
            const browserThrottleKey = `${actualSessionId}:browser`;
            clearFrameThrottle(browserFrameThrottle, browserThrottleKey);
            const frameIntervalMs = focusRequested
              ? BROWSER_STREAM_FRAME_INTERVAL_FOCUSED_MS
              : BROWSER_STREAM_FRAME_INTERVAL_DEFAULT_MS;
            const frameSampleRate = focusRequested
              ? BROWSER_STREAM_SAMPLE_RATE_FOCUSED
              : BROWSER_STREAM_SAMPLE_RATE_DEFAULT;
            const frameQuality = focusRequested ? 65 : 60;
            console.log('[ProviderInvocationRouter] Starting browser stream', {
              sessionId: actualSessionId,
              toolLabel,
              focusRequested,
              frameIntervalMs,
              frameSampleRate,
              frameQuality,
            });

            activeBrowserStreams.set(actualSessionId, {
              stop: async () => {},
              toolName: toolLabel,
            });

            try {
              let frameSequence = 0;
              const unsubscribe = await browserService.startScreencast(
                actualSessionId,
                frame => {
                  const receivedAt = Date.now();
                  const metadata = {
                    ...(frame.metadata ?? {}),
                    ...(focusRequested ? { focus: true } : {}),
                    sequence: ++frameSequence,
                    receivedAt,
                  };

                  const emit = () => {
                    const sentAt = Date.now();
                    const payloadMetadata = {
                      ...metadata,
                      sentAt,
                      delayMs: Math.max(0, sentAt - receivedAt),
                    };

                    safeWrite({
                      type: 'browser_stream_frame',
                      data: {
                        sessionId: actualSessionId,
                        toolName: toolLabel,
                        format: frame.format,
                        frame: frame.data,
                        metadata: payloadMetadata,
                        ...(focusRequested ? { focus: true } : {}),
                      },
                    });
                  };

                  enqueueFrameEmission(
                    browserFrameThrottle,
                    browserThrottleKey,
                    frameIntervalMs,
                    emit
                  );
                },
                {
                  format: 'jpeg',
                  quality: frameQuality,
                  everyNthFrame: frameSampleRate,
                }
              );

              if (!activeBrowserStreams.has(actualSessionId)) {
                await unsubscribe();
                return;
              }

              activeBrowserStreams.set(actualSessionId, {
                stop: unsubscribe,
                toolName: toolLabel,
              });

              safeWrite({
                type: 'browser_stream_begin',
                data: {
                  sessionId: actualSessionId,
                  toolName: toolLabel,
                  focus: focusRequested,
                },
              });
            } catch (error) {
              console.warn(
                '⚠️ [ProviderInvocationRouter] Failed to start browser screencast:',
                error
              );
              activeBrowserStreams.delete(actualSessionId);
              clearFrameThrottle(browserFrameThrottle, browserThrottleKey);
            }
          }

          async function stopBrowserStream(reason?: string): Promise<void> {
            const activeStream = activeBrowserStreams.get(actualSessionId);
            if (!activeStream) {
              return;
            }

            activeBrowserStreams.delete(actualSessionId);
            clearFrameThrottle(browserFrameThrottle, `${actualSessionId}:browser`);

            try {
              await activeStream.stop();
            } catch (error) {
              console.warn(
                '⚠️ [ProviderInvocationRouter] Failed to stop browser screencast:',
                error
              );
            }

            const exitMessage =
              reason === 'error' ? 'Browser stream ended due to an error.' : 'App closed.';

            safeWrite({
              type: 'browser_stream_end',
              data: {
                sessionId: actualSessionId,
                toolName: activeStream.toolName ?? null,
                reason: reason ?? null,
                message: exitMessage,
              },
            });

            void stopBrowserConsoleStream('browser_stream_end', exitMessage);
          }

          const resolveDesktopBundleIdFromPayload = (payload: any): string | null => {
            if (!payload || typeof payload !== 'object') {
              return null;
            }

            const metadata =
              payload.metadata && typeof payload.metadata === 'object'
                ? (payload.metadata as Record<string, unknown>)
                : null;

            const metadataBundle =
              metadata && typeof metadata.desktopAppleBundleId === 'string'
                ? (metadata.desktopAppleBundleId as string)
                : null;
            if (metadataBundle && metadataBundle.trim().length > 0) {
              return metadataBundle.trim();
            }

            const directBundle =
              typeof payload.desktopAppleBundleId === 'string'
                ? (payload.desktopAppleBundleId as string)
                : typeof payload.appBundleId === 'string'
                  ? (payload.appBundleId as string)
                  : typeof payload.bundleId === 'string'
                    ? (payload.bundleId as string)
                    : null;
            if (directBundle && directBundle.trim().length > 0) {
              return directBundle.trim();
            }

            const metaAppBundle =
              metadata && typeof metadata.appBundleId === 'string'
                ? (metadata.appBundleId as string)
                : null;
            if (metaAppBundle && metaAppBundle.trim().length > 0) {
              return metaAppBundle.trim();
            }

            const resultMeta =
              payload.result && typeof payload.result === 'object'
                ? ((payload.result as Record<string, unknown>)._meta as
                    | Record<string, unknown>
                    | undefined)
                : undefined;
            if (resultMeta) {
              const resultBundle =
                typeof resultMeta.desktopAppleBundleId === 'string'
                  ? (resultMeta.desktopAppleBundleId as string)
                  : undefined;
              if (resultBundle && resultBundle.trim().length > 0) {
                return resultBundle.trim();
              }
              const nestedData =
                resultMeta.data && typeof resultMeta.data === 'object'
                  ? (resultMeta.data as Record<string, unknown>)
                  : null;
              const nestedBundle =
                nestedData && typeof nestedData.desktopAppleBundleId === 'string'
                  ? (nestedData.desktopAppleBundleId as string)
                  : null;
              if (nestedBundle && nestedBundle.trim().length > 0) {
                return nestedBundle.trim();
              }
            }

            return null;
          };

          const resolveDesktopStreamKeyFromPayload = (payload: any): string | null => {
            if (!payload || typeof payload !== 'object') {
              return null;
            }

            const metadata =
              payload.metadata && typeof payload.metadata === 'object'
                ? (payload.metadata as Record<string, unknown>)
                : null;

            const streamMode =
              metadata && typeof metadata.desktopStreamMode === 'string'
                ? (metadata.desktopStreamMode as string)
                : null;
            if (streamMode && streamMode.trim().length > 0) {
              return getDesktopStreamKey('desktop');
            }

            const bundleId = resolveDesktopBundleIdFromPayload(payload);
            if (bundleId) {
              return getDesktopStreamKey('app', bundleId);
            }

            return null;
          };

          async function startDesktopStream(toolEventData: any): Promise<void> {
            console.log('🎬 [startDesktopStream] Called with toolEventData:', toolEventData);
            if (!desktopCapturerService) {
              console.log('⚠️ [startDesktopStream] No desktopCapturerService available');
              return;
            }
            const metadataRecord =
              toolEventData?.metadata && typeof toolEventData.metadata === 'object'
                ? (toolEventData.metadata as Record<string, unknown>)
                : {};
            const requestedStreamMode =
              typeof metadataRecord.desktopStreamMode === 'string'
                ? (metadataRecord.desktopStreamMode as string)
                : null;
            const requestedStreamKind: 'app' | 'desktop' =
              requestedStreamMode ? 'desktop' : 'app';

            const toolName = toolEventData?.toolName ?? null;
            const bundleId = extractAppNameFromTool(toolEventData); // Note: returns bundle ID despite function name

            let streamKey: string | null = null;
            if (requestedStreamKind === 'desktop') {
              streamKey = getDesktopStreamKey('desktop');
            } else {
              if (!bundleId || bundleId.trim().length === 0) {
                console.log(
                  '⚠️ [startDesktopStream] Skipping app stream start due to missing bundle ID'
                );
                return;
              }
              streamKey = getDesktopStreamKey('app', bundleId);
            }

            const existingStream =
              streamKey !== null ? getDesktopStreamState(actualSessionId, streamKey) : undefined;
            if (existingStream) {
              console.log(
                '♻️ [startDesktopStream] Reusing existing desktop stream for session:',
                actualSessionId,
                '- Stream key:',
                streamKey,
                '- Tool:',
                toolEventData?.toolName
              );
              return;
            }

            if (requestedStreamKind === 'desktop') {
              const rawDisplayIds = Array.isArray(metadataRecord.desktopStreamDisplayIds)
                ? metadataRecord.desktopStreamDisplayIds
                : typeof metadataRecord.displayId === 'number'
                  ? [metadataRecord.displayId]
                  : typeof metadataRecord.display === 'number'
                    ? [metadataRecord.display]
                    : [];
              const displayIds = Array.from(
                new Set(
                  rawDisplayIds
                    .map(value => {
                      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
                        return Math.trunc(value);
                      }
                      if (typeof value === 'string') {
                        const parsed = parseInt(value, 10);
                        if (Number.isFinite(parsed) && parsed > 0) {
                          return parsed;
                        }
                      }
                      return undefined;
                    })
                    .filter((value): value is number => value !== undefined)
                )
              );
              if (displayIds.length === 0) {
                displayIds.push(1);
              }

              const currentStreamKey = streamKey!;
              const bundleForDesktop =
                typeof metadataRecord.desktopAppleBundleId === 'string'
                  ? (metadataRecord.desktopAppleBundleId as string)
                  : 'desktop.fullscreen';
              const labelBase =
                typeof metadataRecord.desktopStreamLabel === 'string'
                  ? (metadataRecord.desktopStreamLabel as string)
                  : 'Desktop Screen';

              setDesktopStreamState(actualSessionId, currentStreamKey, {
                stops: [],
                toolName,
                appBundleId: bundleForDesktop,
                windowIds: [],
                windowCount: displayIds.length,
                firstFrameSent: false,
                streams: [],
                streamKind: 'desktop',
                streamKey: currentStreamKey,
              });

              const unsubscribeFunctions: Array<() => Promise<void>> = [];
              const windowIds: string[] = [];
              const streamEntries: Array<{
                streamId: string;
                windowId: string;
                windowIndex: number;
                windowNumber: number;
                label?: string | null;
              }> = [];
              let globalFrameSequence = 0;

              for (let index = 0; index < displayIds.length; index++) {
                const displayId = displayIds[index];
                const sessionWindowId = `display:${displayId}`;
                const windowIndex = index;
                const windowNumber = index + 1;
                const streamLabel = `${labelBase} ${windowNumber}`;

                const streamId = deriveDesktopStreamId(actualSessionId, {
                  appBundleId: bundleForDesktop,
                  windowId: sessionWindowId,
                  metadata: {
                    desktopAppleBundleId: bundleForDesktop,
                    windowId: sessionWindowId,
                    displayId,
                    desktopStreamMode: requestedStreamMode,
                  },
                } as Record<string, unknown>);

                streamEntries.push({
                  streamId,
                  windowId: sessionWindowId,
                  windowIndex,
                  windowNumber,
                  label: streamLabel,
                });

                safeWrite({
                  type: 'desktop_stream_begin',
                  data: {
                    sessionId: actualSessionId,
                    streamId,
                    toolName,
                    appBundleId: bundleForDesktop,
                    appName: streamLabel,
                    windowId: sessionWindowId,
                    windowTitle: streamLabel,
                    windowIndex,
                    windowNumber,
                    totalWindows: displayIds.length,
                    bounds: null,
                  },
                });

                if (agentId) {
                  try {
                    persistLiveStreamSnapshot(storageManager, agentId, actualSessionId, streamId, {
                      streamType: 'desktop',
                      title: streamLabel,
                      toolName: toolName ?? streamLabel,
                      status: 'running',
                      updatedAt: Date.now(),
                      media: {
                        kind: 'text',
                        text: `Connecting to ${streamLabel} stream…`,
                        label: streamLabel,
                        format: 'plain',
                        metadata: {
                          statusMessage: 'Stream starting',
                          streamId,
                          displayId,
                          windowId: sessionWindowId,
                          windowIndex,
                          windowNumber,
                          totalWindows: displayIds.length,
                          desktopStreamMode: requestedStreamMode,
                        },
                      },
                      interaction: {
                        actions: ['click', 'scroll', 'type'],
                        target: 'desktop',
                        requiresFocus: true,
                      },
                    });
                  } catch (persistError) {
                    console.warn(
                      `⚠️ [ProviderInvocationRouter] Failed to persist desktop stream begin snapshot for ${streamId}:`,
                      persistError
                    );
                  }
                }

                try {
                  const windowThrottleKey = `${actualSessionId}:desktop:${sessionWindowId}`;
                  clearFrameThrottle(desktopFrameThrottle, windowThrottleKey);
                  const unsubscribe = await desktopCapturerService.startDisplayCapture(
                    displayId,
                    frame => {
                      const receivedAt = Date.now();
                      const baseMetadata = {
                        ...(frame.metadata ?? {}),
                        sequence: ++globalFrameSequence,
                        receivedAt,
                        windowIndex,
                        windowNumber,
                        totalWindows: displayIds.length,
                        windowId: sessionWindowId,
                        displayId,
                        bundleId: bundleForDesktop,
                        streamId,
                        streamLabel,
                        desktopStreamMode: requestedStreamMode,
                      };

                      const emit = () => {
                        const stream = getDesktopStreamState(actualSessionId, currentStreamKey);
                        const isFirstFrame = !stream?.firstFrameSent;
                        const sentAt = Date.now();
                        const metadata = {
                          ...baseMetadata,
                          sentAt,
                          delayMs: Math.max(0, sentAt - receivedAt),
                        };

                        safeWrite({
                          type: 'desktop_stream_frame',
                          data: {
                            sessionId: actualSessionId,
                            streamId,
                            toolName,
                            appName:
                              typeof frame.metadata?.appName === 'string'
                                ? frame.metadata.appName
                                : streamLabel,
                            windowName:
                              typeof frame.metadata?.windowName === 'string'
                                ? frame.metadata.windowName
                                : streamLabel,
                            windowId: sessionWindowId,
                            windowIndex,
                            windowNumber,
                            totalWindows: displayIds.length,
                            format: frame.format,
                            frame: frame.data,
                            bundleId: bundleForDesktop,
                            metadata,
                          },
                        });

                        if (isFirstFrame && stream) {
                          setDesktopStreamState(actualSessionId, currentStreamKey, {
                            ...stream,
                            firstFrameSent: true,
                          });

                          if (finished) {
                            console.log(
                              '🛑 [ProviderInvocationRouter] Session finished, stopping desktop stream after first frame'
                            );
                            void stopDesktopStream('first_frame_sent', currentStreamKey);
                            checkAndSendComplete();
                          }
                        }
                      };

                      enqueueFrameEmission(
                        desktopFrameThrottle,
                        windowThrottleKey,
                        DESKTOP_STREAM_FRAME_INTERVAL_MS,
                        emit
                      );
                    },
                    {
                      format: 'jpeg',
                      quality: 60,
                      everyNthFrame: 10,
                    }
                  );

                  unsubscribeFunctions.push(unsubscribe);
                  windowIds.push(sessionWindowId);
                  console.log(
                    `✅ [ProviderInvocationRouter] Display capture started for ${sessionWindowId}`
                  );
                } catch (error) {
                  console.error(
                    `❌ [ProviderInvocationRouter] Failed to start capture for display ${displayId}`,
                    error
                  );
                }
              }

              if (unsubscribeFunctions.length === 0) {
                console.error(
                  `❌ [ProviderInvocationRouter] Failed to start capture for any display`
                );
                deleteDesktopStreamState(actualSessionId, currentStreamKey);
                return;
              }

              if (!getDesktopStreamState(actualSessionId, currentStreamKey)) {
                console.log(`🛑 [ProviderInvocationRouter] Session cancelled, stopping captures`);
                for (const unsub of unsubscribeFunctions) {
                  await unsub();
                }
                return;
              }

              const priorState = getDesktopStreamState(actualSessionId, currentStreamKey);
              setDesktopStreamState(actualSessionId, currentStreamKey, {
                stops: unsubscribeFunctions,
                toolName,
                appBundleId: bundleForDesktop,
                windowIds,
                windowCount: displayIds.length,
                firstFrameSent: priorState?.firstFrameSent ?? false,
                streams: priorState?.streams?.length ? priorState.streams : streamEntries,
                streamKind: 'desktop',
                streamKey: currentStreamKey,
              });

              console.log(
                `🎉 [ProviderInvocationRouter] Desktop streaming started for ${unsubscribeFunctions.length}/${displayIds.length} display(s)`
              );
              return;
            }

            console.log(
              `🎬 [startDesktopStream] Extracted - toolName: ${toolName}, bundleId: ${bundleId}`
            );

            const currentStreamKey = streamKey!;

            setDesktopStreamState(actualSessionId, currentStreamKey, {
              stops: [],
              toolName,
              appBundleId: bundleId,
              windowIds: [],
              windowCount: 0,
              firstFrameSent: false,
              streams: [],
              streamKind: 'app',
              streamKey: currentStreamKey,
            });

            const unsubscribeFunctions: Array<() => Promise<void>> = [];
            const windowIds: string[] = [];
            let discoveredWindows: Array<{ id?: string | null }> = [];

            try {
              // Open the application in the background (non-intrusive)
              if (bundleId) {
                console.log(`📱 [ProviderInvocationRouter] Opening application: ${bundleId}`);
                await desktopCapturerService.openApplication(bundleId);
                // Don't focus - keep it in background to avoid interrupting the user
              }

              // Get ALL windows for the application (not just the first one)
              console.log(
                `🔍 [ProviderInvocationRouter] Looking for windows for bundle ID: ${bundleId}`
              );
              let windows = bundleId ? await desktopCapturerService.listWindows(bundleId) : [];
              discoveredWindows = windows;

              // Retry up to 3 times with 1 second delays if no windows found
              // Some apps need extra time to create their first window
              if (windows.length === 0 && bundleId) {
                for (let attempt = 1; attempt <= 3; attempt++) {
                  console.log(
                    `🔄 [ProviderInvocationRouter] Retry ${attempt}/3: Looking for ${bundleId} windows...`
                  );
                  await new Promise(resolve => setTimeout(resolve, 1000));
                  windows = await desktopCapturerService.listWindows(bundleId);
                  if (windows.length > 0) {
                    console.log(
                      `✅ [ProviderInvocationRouter] Found ${windows.length} window(s) on retry ${attempt}`
                    );
                    break;
                  }
                }
              }

              if (windows.length === 0) {
                console.warn(
                  `⚠️ [ProviderInvocationRouter] No windows found for bundle ID: ${bundleId}`
                );
                console.warn(
                  `💡 [ProviderInvocationRouter] App streaming requires the app to be open or launchable`
                );
                console.log(
                  `💡 [ProviderInvocationRouter] Alternatively, open the app (${bundleId}) manually before using tools`
                );

                // Send error event to UI
                const endStreamId = deriveDesktopStreamId(actualSessionId, {
                  metadata: { desktopAppleBundleId: bundleId },
                });
                safeWrite({
                  type: 'desktop_stream_end',
                  data: {
                    sessionId: actualSessionId,
                    reason: 'window_not_found',
                    appBundleId: bundleId,
                    streamId: endStreamId,
                    message: `Unable to find any windows for ${bundleId}. Open the app manually or check if it's installed.`,
                  },
                });

                deleteDesktopStreamState(actualSessionId, currentStreamKey);
                return;
              }

              console.log(
                `✅ [ProviderInvocationRouter] Found ${windows.length} window(s) for ${bundleId}:`
              );
              windows.forEach((w, idx) => {
                console.log(`   ${idx + 1}. "${w.name}" (ID: ${w.id})`);
              });

              const streamEntries: Array<{
                streamId: string;
                windowId: string;
                windowIndex: number;
                windowNumber: number;
                label?: string | null;
              }> = [];

              windows.forEach((window, windowIndex) => {
                const windowNumber = windowIndex + 1;
                const streamId = deriveDesktopStreamId(actualSessionId, {
                  appBundleId: bundleId ?? undefined,
                  windowId: window.id,
                  metadata: {
                    desktopAppleBundleId: bundleId ?? undefined,
                    windowId: window.id,
                  },
                } as Record<string, unknown>);
                const label =
                  (typeof window.appName === 'string' && window.appName.trim().length > 0
                    ? window.appName.trim()
                    : undefined) ??
                  (typeof window.name === 'string' && window.name.trim().length > 0
                    ? window.name.trim()
                    : undefined) ??
                  'App Stream';

                streamEntries.push({
                  streamId,
                  windowId: window.id,
                  windowIndex,
                  windowNumber,
                  label,
                });

                safeWrite({
                  type: 'desktop_stream_begin',
                  data: {
                    sessionId: actualSessionId,
                    streamId,
                    toolName,
                    appBundleId: bundleId,
                    appName: window.appName,
                    windowId: window.id,
                    windowTitle: window.name,
                    windowIndex,
                    windowNumber,
                    totalWindows: windows.length,
                    bounds: window.bounds ?? null,
                  },
                });

                if (agentId) {
                  try {
                    persistLiveStreamSnapshot(storageManager, agentId, actualSessionId, streamId, {
                      streamType: 'app',
                      title: label,
                      toolName: toolName ?? label,
                      status: 'running',
                      updatedAt: Date.now(),
                      media: {
                        kind: 'text',
                        text: `Connecting to ${label} stream…`,
                        label,
                        format: 'plain',
                        metadata: {
                          statusMessage: 'Stream starting',
                          streamId,
                          windowId: window.id,
                          windowIndex,
                          windowNumber,
                          totalWindows: windows.length,
                        },
                      },
                      interaction: {
                        actions: ['click', 'scroll', 'type'],
                        target: 'app',
                        requiresFocus: true,
                      },
                    });
                  } catch (persistError) {
                    console.warn(
                      `⚠️ [ProviderInvocationRouter] Failed to persist app stream begin snapshot for ${streamId}:`,
                      persistError
                    );
                  }
                }
              });

              const existingDesktopStream = getDesktopStreamState(
                actualSessionId,
                currentStreamKey
              );
              if (existingDesktopStream) {
                setDesktopStreamState(actualSessionId, currentStreamKey, {
                  ...existingDesktopStream,
                  windowCount: windows.length,
                  streams: streamEntries,
                  streamKey: currentStreamKey,
                });
              }

              console.log(
                `🎥 [ProviderInvocationRouter] Starting desktop capture for ${windows.length} window(s) of ${windows[0].appName} (${bundleId})`
              );

              // Start capture for ALL windows
              let globalFrameSequence = 0;

              for (let windowIndex = 0; windowIndex < windows.length; windowIndex++) {
                const window = windows[windowIndex];
                const windowNum = windowIndex + 1; // 1-based for display
                const streamEntry = streamEntries[windowIndex];
                const streamId =
                  streamEntry?.streamId ??
                  deriveDesktopStreamId(actualSessionId, {
                    appBundleId: bundleId ?? undefined,
                    windowId: window.id,
                    metadata: {
                      desktopAppleBundleId: bundleId ?? undefined,
                      windowId: window.id,
                    },
                  } as Record<string, unknown>);
                const streamLabel =
                  streamEntry?.label ??
                  (typeof window.appName === 'string' && window.appName.trim().length > 0
                    ? window.appName.trim()
                    : typeof window.name === 'string' && window.name.trim().length > 0
                      ? window.name.trim()
                      : 'App Stream');

                console.log(
                  `🎬 [ProviderInvocationRouter] Starting capture ${windowNum}/${windows.length}: "${window.name}" (${window.id}) → streamId=${streamId}`
                );

                try {
                  const windowThrottleKey = `${actualSessionId}:desktop:${window.id}`;
                  clearFrameThrottle(desktopFrameThrottle, windowThrottleKey);
                  const unsubscribe = await desktopCapturerService.startWindowCapture(
                    window.id,
                    frame => {
                      const receivedAt = Date.now();
                      const baseMetadata = {
                        ...(frame.metadata ?? {}),
                        sequence: ++globalFrameSequence,
                        receivedAt,
                        windowIndex, // 0-based index
                        windowNumber: windowNum, // 1-based number for display
                        totalWindows: windows.length,
                        windowId: window.id,
                        bounds: window.bounds ?? null,
                        bundleId,
                        streamId,
                        streamLabel,
                      };

                      const emit = () => {
                        const stream = getDesktopStreamState(actualSessionId, currentStreamKey);
                        const isFirstFrame = !stream?.firstFrameSent;
                        const sentAt = Date.now();
                        const metadata = {
                          ...baseMetadata,
                          sentAt,
                          delayMs: Math.max(0, sentAt - receivedAt),
                        };

                        safeWrite({
                          type: 'desktop_stream_frame',
                          data: {
                            sessionId: actualSessionId,
                            streamId,
                            toolName,
                            appName:
                              typeof frame.metadata?.appName === 'string'
                                ? frame.metadata.appName
                                : streamLabel,
                            windowName:
                              typeof frame.metadata?.windowName === 'string'
                                ? frame.metadata.windowName
                                : streamLabel,
                            windowId: window.id,
                            windowIndex,
                            windowNumber: windowNum,
                            totalWindows: windows.length,
                            format: frame.format,
                            frame: frame.data,
                            bundleId,
                            metadata,
                          },
                        });

                        if (isFirstFrame && stream) {
                          console.log(
                            '📸 [ProviderInvocationRouter] First desktop frame sent from window',
                            {
                              sessionId: actualSessionId,
                              toolName,
                              appName:
                                typeof frame.metadata?.appName === 'string'
                                  ? frame.metadata.appName
                                  : streamLabel,
                              windowNumber: windowNum,
                              windowName:
                                typeof frame.metadata?.windowName === 'string'
                                  ? frame.metadata.windowName
                                  : streamLabel,
                              streamId,
                            }
                          );

                          setDesktopStreamState(actualSessionId, currentStreamKey, {
                            ...stream,
                            firstFrameSent: true,
                          });

                          if (finished) {
                            console.log(
                              '🛑 [ProviderInvocationRouter] Session finished, stopping app stream after first frame'
                            );
                            void stopDesktopStream('first_frame_sent', currentStreamKey);
                            checkAndSendComplete();
                          }
                        }
                      };

                      enqueueFrameEmission(
                        desktopFrameThrottle,
                        windowThrottleKey,
                        DESKTOP_STREAM_FRAME_INTERVAL_MS,
                        emit
                      );
                    },
                    {
                      format: 'jpeg',
                      quality: 60,
                      everyNthFrame: 12,
                    }
                  );

                  unsubscribeFunctions.push(unsubscribe);
                  windowIds.push(window.id);
                  console.log(
                    `✅ [ProviderInvocationRouter] Capture started for window ${windowNum}/${windows.length}: "${window.name}"`
                  );
                } catch (error) {
                  console.error(
                    `❌ [ProviderInvocationRouter] Failed to start capture for window ${windowNum}: "${window.name}"`,
                    error
                  );
                  // Continue with other windows even if one fails
                }
              }

              // Check if at least one window started successfully
              if (unsubscribeFunctions.length === 0) {
                console.error(
                  `❌ [ProviderInvocationRouter] Failed to start capture for any window`
                );
                deleteDesktopStreamState(actualSessionId, currentStreamKey);
                return;
              }

              // Check if session was cancelled while we were starting captures
              if (!getDesktopStreamState(actualSessionId, currentStreamKey)) {
                console.log(
                  `🛑 [ProviderInvocationRouter] Session cancelled, stopping all captures`
                );
                for (const unsub of unsubscribeFunctions) {
                  await unsub();
                }
                return;
              }

              // Update with all capture functions
              const priorState = getDesktopStreamState(actualSessionId, currentStreamKey);
              setDesktopStreamState(actualSessionId, currentStreamKey, {
                stops: unsubscribeFunctions,
                toolName,
                appBundleId: bundleId,
                windowIds,
              windowCount: windows.length,
              firstFrameSent: priorState?.firstFrameSent ?? false,
              streams: priorState?.streams?.length ? priorState.streams : streamEntries,
              streamKind: priorState?.streamKind ?? 'app',
              streamKey: currentStreamKey,
            });

              console.log(
                `🎉 [ProviderInvocationRouter] App streaming started for ${unsubscribeFunctions.length}/${windows.length} window(s)`
              );
            } catch (error) {
              console.warn('⚠️ [ProviderInvocationRouter] Failed to start desktop capture:', error);
              const pendingStream = getDesktopStreamState(actualSessionId, currentStreamKey);
              const knownWindowIds =
                windowIds.length > 0
                  ? windowIds
                  : (pendingStream?.windowIds ??
                    discoveredWindows
                      .map(entry => (entry?.id ? String(entry.id) : null))
                      .filter((id): id is string => !!id));
              knownWindowIds.forEach(windowId => {
                clearFrameThrottle(desktopFrameThrottle, `${actualSessionId}:desktop:${windowId}`);
              });
              deleteDesktopStreamState(actualSessionId, currentStreamKey);
            }
          }

          async function stopDesktopStream(
            reason?: string,
            targetStreamKey?: string | null
          ): Promise<void> {
            const normalizedKey =
              targetStreamKey && targetStreamKey.trim().length > 0
                ? targetStreamKey.trim()
                : null;

            const targetPairs: Array<[string, DesktopStreamState]> =
              normalizedKey !== null
                ? (() => {
                    const state = getDesktopStreamState(actualSessionId, normalizedKey);
                    return state ? [[normalizedKey, state]] : [];
                  })()
                : listDesktopStreamStates(actualSessionId);

            if (targetPairs.length === 0) {
              return;
            }

            let sharedBrowserRecordingInfo:
              | { recordingPath?: string; thumbnailPath?: string }
              | null = null;
            if (browserService && agentId) {
              try {
                sharedBrowserRecordingInfo = await browserService.ensureSessionRecordingAssets(
                  actualSessionId,
                  agentId
                );
              } catch (error) {
                console.warn(
                  `⚠️ [ProviderInvocationRouter] Failed to finalize desktop recording for ${actualSessionId}:`,
                  error
                );
              }
            }

            const existingDesktopState =
              agentId && typeof agentId === 'string'
                ? loadLiveStreamState(storageManager, agentId, actualSessionId)
                : null;

            for (const [streamKey, activeStream] of targetPairs) {
              (activeStream.windowIds ?? []).forEach(windowId => {
                clearFrameThrottle(desktopFrameThrottle, `${actualSessionId}:desktop:${windowId}`);
              });

              deleteDesktopStreamState(actualSessionId, streamKey);

              console.log(
                `🛑 [ProviderInvocationRouter] Stopping ${activeStream.stops.length} desktop capture(s)...`
              );
              for (let i = 0; i < activeStream.stops.length; i++) {
                const stop = activeStream.stops[i];
                try {
                  await stop();
                  console.log(
                    `✅ [ProviderInvocationRouter] Stopped capture ${i + 1}/${activeStream.stops.length}`
                  );
                } catch (error) {
                  console.warn(
                    `⚠️ [ProviderInvocationRouter] Failed to stop desktop capture ${i + 1}/${activeStream.stops.length}:`,
                    error
                  );
                }
              }

              const streamTypeForReplay: 'app' | 'desktop' =
                activeStream.streamKind === 'desktop' ? 'desktop' : 'app';
              const defaultLabel =
                streamTypeForReplay === 'desktop' ? 'Desktop Stream' : 'App Stream';
              const streamStops =
                activeStream.streams && activeStream.streams.length > 0
                  ? activeStream.streams
                  : [
                      {
                        streamId: deriveDesktopStreamId(actualSessionId, {
                          appBundleId: activeStream.appBundleId ?? undefined,
                        } as Record<string, unknown>),
                        windowId: activeStream.windowIds?.[0] ?? 'unknown',
                        windowIndex: 0,
                        windowNumber: 1,
                        label: activeStream.toolName ?? defaultLabel,
                      },
                    ];

              const streamStatus =
                reason === 'error' || reason === 'window_not_found' ? 'error' : 'ended';
              const statusMessage =
                reason === 'window_not_found'
                  ? streamTypeForReplay === 'desktop'
                    ? 'Desktop stream ended because no displays were available.'
                    : 'App stream ended because no windows were available.'
              : reason === 'error'
                ? streamTypeForReplay === 'desktop'
                  ? 'Desktop stream ended due to an error.'
                  : 'App stream ended due to an error.'
                : null;

            for (const entry of streamStops) {
              safeWrite({
                type: 'desktop_stream_end',
                data: {
                  sessionId: actualSessionId,
                  streamId: entry.streamId,
                  toolName: activeStream.toolName ?? null,
                  appBundleId: activeStream.appBundleId ?? null,
                  windowId: entry.windowId,
                  windowIndex: entry.windowIndex,
                  windowNumber: entry.windowNumber,
                  windowCount: activeStream.windowCount,
                  reason: reason ?? null,
                  message: statusMessage,
                },
              });

              if (!agentId) {
                continue;
              }

              try {
                const baseMetadata: Record<string, unknown> = {
                  ...(statusMessage ? { statusMessage } : {}),
                  reason: reason ?? null,
                  streamId: entry.streamId,
                  windowId: entry.windowId,
                  windowIndex: entry.windowIndex,
                  windowNumber: entry.windowNumber,
                  windowCount: activeStream.windowCount,
                };

                const placeholderLabel = entry.label ?? activeStream.toolName ?? defaultLabel;
                const placeholderText =
                  statusMessage ??
                  (streamTypeForReplay === 'desktop'
                    ? 'Desktop stream ended.'
                    : 'App stream ended.');

                let recordingAssetId: string | null = null;
                let recordingAssetUri: string | null = null;
                let thumbnailAssetUri: string | null = null;

                const placeholderMetadata: Record<string, unknown> = {
                  ...baseMetadata,
                };

                if (desktopService && agentId) {
                  const sanitizedStreamToken = sanitizeStreamId(entry.streamId ?? 'desktop');
                  recordingAssetId = `${sanitizedStreamToken}-${Date.now()}`;
                  const videoFilename = `${recordingAssetId}.mp4`;
                  const thumbnailFilename = `${recordingAssetId}.png`;
                  recordingAssetUri = desktopService.generateSessionAssetUri(
                    actualSessionId,
                    agentId,
                    videoFilename
                  );
                  thumbnailAssetUri = desktopService.generateSessionAssetUri(
                    actualSessionId,
                    agentId,
                    thumbnailFilename
                  );
                  placeholderMetadata.recordingAssetId = recordingAssetId;
                  placeholderMetadata.recordingPending = true;
                  placeholderMetadata.recordingPendingSince = Date.now();
                  placeholderMetadata.recordingPath = recordingAssetUri;
                  placeholderMetadata.thumbnailPath = thumbnailAssetUri;
                }

                const placeholderMedia = {
                  kind: 'text' as const,
                  text:
                    placeholderText && placeholderText.trim().length > 0
                      ? placeholderText
                      : 'Generating desktop replay…',
                  label: placeholderLabel,
                  format: 'plain',
                  metadata: placeholderMetadata,
                };

                persistLiveStreamSnapshot(
                  storageManager,
                  agentId,
                  actualSessionId,
                  entry.streamId,
                  {
                    streamType: streamTypeForReplay,
                    title: placeholderLabel,
                    toolName: activeStream.toolName ?? placeholderLabel,
                    status: streamStatus,
                    media: placeholderMedia,
                    recordingPath: recordingAssetUri ?? undefined,
                    thumbnailPath: thumbnailAssetUri ?? undefined,
                  }
                );

                if (!desktopService || !agentId || !recordingAssetId) {
                  continue;
                }

                const existingEntryMedia =
                  existingDesktopState && existingDesktopState[entry.streamId]
                    ? (existingDesktopState[entry.streamId].media as Record<string, unknown> | null)
                    : null;
                const lastFramePath = resolveDesktopMediaLocalPath(
                  storageManager,
                  agentId,
                  actualSessionId,
                  existingEntryMedia
                );

                const asyncGenerate = async () => {
                  try {
                    const recordingInfo =
                      (await desktopService.ensureDesktopRecordingAssetsFromImage(
                        actualSessionId,
                        agentId,
                        entry.streamId,
                        lastFramePath,
                        {
                          videoFilename: `${recordingAssetId}.mp4`,
                          thumbnailFilename: `${recordingAssetId}.png`,
                          maxWidth: 1280,
                          durationSeconds: 2,
                          fps: 12,
                          preset: 'ultrafast',
                        }
                      )) ?? sharedBrowserRecordingInfo ?? undefined;

                    if (!recordingInfo) {
                      persistLiveStreamSnapshot(
                        storageManager,
                        agentId,
                        actualSessionId,
                        entry.streamId,
                        {
                          streamType: streamTypeForReplay,
                          title: placeholderLabel,
                          toolName: activeStream.toolName ?? placeholderLabel,
                          status: streamStatus,
                          media: {
                            kind: 'text',
                            text: 'Generating desktop replay…',
                            label: placeholderLabel,
                            format: 'plain',
                            metadata: {
                              ...placeholderMetadata,
                              recordingPending: false,
                              recordingError: 'No desktop replay generated',
                            },
                          },
                          recordingPath: recordingAssetUri ?? undefined,
                          thumbnailPath: thumbnailAssetUri ?? undefined,
                        }
                      );
                      return;
                    }

                    const completionMetadata: Record<string, unknown> = {
                      ...baseMetadata,
                      recordingPending: false,
                      recordingAssetId,
                      recordingPath: recordingInfo.recordingPath ?? recordingAssetUri,
                      thumbnailPath: recordingInfo.thumbnailPath ?? thumbnailAssetUri ?? null,
                      recordingCompletedAt: Date.now(),
                    };

                    const snapshotResult = buildReplaySnapshot({
                      streamType: streamTypeForReplay,
                      title: placeholderLabel,
                      toolName: activeStream.toolName ?? placeholderLabel,
                      statusWithoutRecording: streamStatus,
                      statusMessage: statusMessage ?? undefined,
                      reason: reason ?? null,
                      recordingInfo,
                      existingMedia: placeholderMedia,
                      extraMetadata: completionMetadata,
                    });

                    persistLiveStreamSnapshot(
                      storageManager,
                      agentId,
                      actualSessionId,
                      entry.streamId,
                      snapshotResult.update
                    );

                    if (snapshotResult.kind === 'recording' && recordingInfo.recordingPath) {
                      console.log(
                        `🎥 [ProviderInvocationRouter] Persisted desktop recording for ${actualSessionId}: ${recordingInfo.recordingPath}`
                      );
                    }
                  } catch (generationError) {
                    const message =
                      generationError instanceof Error
                        ? generationError.message
                        : String(generationError ?? 'Unknown error');
                    console.warn(
                      `⚠️ [ProviderInvocationRouter] Failed to generate desktop replay for ${entry.streamId}:`,
                      message
                    );

                    persistLiveStreamSnapshot(
                      storageManager,
                      agentId,
                      actualSessionId,
                      entry.streamId,
                      {
                        streamType: streamTypeForReplay,
                        title: placeholderLabel,
                        toolName: activeStream.toolName ?? placeholderLabel,
                        status: 'error',
                        media: {
                          kind: 'text',
                          text: `Unable to generate desktop replay: ${message}`,
                          label: placeholderLabel,
                          format: 'plain',
                          metadata: {
                            ...placeholderMetadata,
                            recordingPending: false,
                            recordingError: message,
                          },
                        },
                        recordingPath: recordingAssetUri ?? undefined,
                        thumbnailPath: thumbnailAssetUri ?? undefined,
                      }
                    );
                  }
                };

                void asyncGenerate();
              } catch (persistError) {
                console.warn(
                  `⚠️ [ProviderInvocationRouter] Failed to persist app stream end snapshot for ${entry.streamId}:`,
                  persistError
                );
              }
            }
          }

          // Extract the desktop app name from tool event metadata
          function extractAppNameFromTool(toolEventData: any): string | null {
            if (!toolEventData) {
              return null;
            }

            // Check if desktopAppleBundleId is explicitly provided in metadata
            if (
              toolEventData.metadata?.desktopAppleBundleId &&
              typeof toolEventData.metadata.desktopAppleBundleId === 'string'
            ) {
              return toolEventData.metadata.desktopAppleBundleId;
            }

            return null;
          }

          if (pendingSystemMessage) {
            safeWrite({
              type: 'system_message',
              data: pendingSystemMessage,
              provider: effectiveProvider,
            });
            pendingSystemMessage = null;
          }

          if (effectiveProvider === 'codex') {
            const previewSource =
              codexPromptForLogging ?? (typeof originalQuery === 'string' ? originalQuery : '');
            const previewPrompt = previewSource.replace(/\s+/g, ' ').slice(0, 200);
            console.log('🔧 [ProviderInvocationRouter] Executing Codex command', {
              command: invocationHandle.displayCommand,
              aglitSessionId: actualSessionId,
              promptPreview: previewPrompt,
            });
          } else {
            console.log(
              '🔧 [ProviderInvocationRouter] Executing:',
              invocationHandle.displayCommand
            );
          }
          console.log('\n========== ONE-SHOT TERMINAL OUTPUT START ==========');

          // Send start event
          safeWrite({ type: 'start' });
          if (autoStartBrowserStream && !browserStreamAutoStarted) {
            browserStreamAutoStarted = true;
            void startBrowserStream({ toolName: 'browser_auto_stream' });
          }

          if (effectiveProvider === 'codex') {
            try {
              const codexServerName = `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
              const spawnSync = require('child_process').spawnSync;
              const codexCliExecutable = PathManager.getCodexCliPath();
              const mcpStandalonePath = PathManager.getMCPStandalonePath();
              const codexNodeExecutable = PathManager.getNodeExecutablePath();

              const removeCodexServers = () => {
                const serversToRemove = new Set<string>();

                const collectServersFromJson = () => {
                  try {
                    const listResult = spawnSync(
                      codexNodeExecutable,
                      [codexCliExecutable, 'mcp', 'list', '--json'],
                      {
                        env: process.env,
                        stdio: ['ignore', 'pipe', 'pipe'],
                        encoding: 'utf8',
                      }
                    );

                    if (
                      !listResult.error &&
                      typeof listResult.stdout === 'string' &&
                      listResult.stdout.trim()
                    ) {
                      try {
                        const parsed = JSON.parse(listResult.stdout.trim());
                        const extract = (value: any): string[] => {
                          if (Array.isArray(value)) {
                            return value
                              .map(entry =>
                                typeof entry?.name === 'string' ? entry.name.trim() : null
                              )
                              .filter((name): name is string => Boolean(name));
                          }
                          return [];
                        };

                        const fromRoot = extract(parsed);
                        const fromServersArray = extract((parsed as any)?.servers);

                        [...fromRoot, ...fromServersArray].forEach(name => {
                          if (name) {
                            serversToRemove.add(name);
                          }
                        });
                      } catch (parseError) {
                        console.warn(
                          '⚠️ [ProviderInvocationRouter] Failed to parse Codex MCP list JSON:',
                          parseError
                        );
                      }
                    }
                  } catch (jsonError) {
                    console.warn(
                      '⚠️ [ProviderInvocationRouter] Failed to list Codex MCP servers with --json:',
                      jsonError
                    );
                  }
                };

                const collectServersFromText = () => {
                  try {
                    const listResult = spawnSync(
                      codexNodeExecutable,
                      [codexCliExecutable, 'mcp', 'list'],
                      {
                        env: process.env,
                        stdio: ['ignore', 'pipe', 'pipe'],
                        encoding: 'utf8',
                      }
                    );

                    const stdout = typeof listResult.stdout === 'string' ? listResult.stdout : '';
                    stdout
                      .split(/\r?\n/)
                      .map((line: string) => line.trim())
                      .forEach((line: string) => {
                        const match = line.match(/^([A-Za-z0-9._-]+):/);
                        if (match && match[1]) {
                          serversToRemove.add(match[1]);
                        }
                      });
                  } catch (textError) {
                    console.warn(
                      '⚠️ [ProviderInvocationRouter] Failed to list Codex MCP servers (text mode):',
                      textError
                    );
                  }
                };

                collectServersFromJson();
                if (serversToRemove.size === 0) {
                  collectServersFromText();
                }

                // Ensure the target server is removed even if listing returned nothing
                serversToRemove.add(codexServerName);

                for (const serverName of serversToRemove) {
                  try {
                    spawnSync(
                      codexNodeExecutable,
                      [codexCliExecutable, 'mcp', 'remove', serverName],
                      {
                        env: {
                          ...process.env,
                          AGLIT_AI_PATH: appPath,
                          AGLIT_MCP_ORIGINAL_PATH: mcpStandalonePath,
                          AGLIT_MCP_ORIGINAL_NODE: codexNodeExecutable,
                        },
                        stdio: 'ignore',
                      }
                    );
                  } catch (removeError) {
                    console.warn(
                      `⚠️ [ProviderInvocationRouter] Failed to remove Codex MCP server ${serverName}:`,
                      removeError
                    );
                  }
                }
              };

              removeCodexServers();

              try {
                const setupResult = spawnSync(
                  codexNodeExecutable,
                  [
                    codexCliExecutable,
                    'mcp',
                    'add',
                    codexServerName,
                    codexNodeExecutable,
                    '--',
                    mcpStandalonePath,
                    '--agent-id',
                    agentId,
                  ],
                  {
                    env: {
                      ...process.env,
                      AGLIT_AI_PATH: appPath,
                      AGLIT_SESSION_PATH: sessionPath,
                      AGLIT_MCP_ORIGINAL_PATH: mcpStandalonePath,
                      AGLIT_MCP_ORIGINAL_NODE: codexNodeExecutable,
                    },
                    stdio: 'ignore',
                  }
                );

                if (setupResult.error) {
                  console.warn(
                    '⚠️ [ProviderInvocationRouter] Codex MCP add process error:',
                    setupResult.error
                  );
                }
              } catch (setupError) {
                console.warn(
                  '⚠️ [ProviderInvocationRouter] Failed to configure Codex MCP server:',
                  setupError
                );
              }
            } catch (codexEnvError) {
              console.warn(
                '⚠️ [ProviderInvocationRouter] Failed to prepare Codex environment directories:',
                codexEnvError
              );
            }
          }

          let childExitCode: number | null = null;
          let childExitSignal: NodeJS.Signals | null = null;

          const terminateChild = (signal: NodeJS.Signals = 'SIGTERM') => {
            invocationHandle.kill(signal);
          };

          registerProviderInvocation(registryStreamId, {
            process: { kill: invocationHandle.kill },
            agentId,
            startTime: Date.now(),
            sessionId: actualSessionId,
            writeEvent: safeWrite,
            terminate: terminateChild,
            pid: invocationHandle.pid,
            lastActivity: Date.now(),
            agentName: agentConfig?.name,
            title: query || agentConfig?.name,
            provider: effectiveProviderForAgent,
          });
          console.log(
            `📦 [ProviderInvocationRouter] Stored CLI process for streamId: ${registryStreamId}`
          );

          invocationHandle.onExit((code, signal) => {
            childExitCode = typeof code === 'number' ? code : null;
            childExitSignal = signal;
          });

          const handleClientDisconnect = () => {
            if (clientDisconnected) {
              return;
            }

            clientDisconnected = true;

            // NOTE: We do NOT stop browser/desktop/terminal streams when client disconnects
            // Streams should continue running so they can be reconnected when the dialog reopens
            // This allows users to close/reopen sessions without losing live stream updates

            if (finished) {
              return;
            }

            console.log(
              '🛑 [ProviderInvocationRouter] Client disconnected from one-shot stream; terminating CLI process'
            );
            terminateChild('SIGTERM');

            terminationTimeout = setTimeout(() => {
              if (childExitCode === null && childExitSignal === null) {
                console.log(
                  '🛑 [ProviderInvocationRouter] Force killing CLI process after disconnect'
                );
                terminateChild('SIGKILL');
              }
            }, 5000);
          };

          req.on('aborted', handleClientDisconnect);
          res.on('close', handleClientDisconnect);

          // Watch for tool-use/*.json files to stream MCP tool execution events in real-time
          // This is needed because Codex CLI doesn't emit MCP tool events in its JSON stream
          const toolUseDir = path.join(sessionPath, 'tool-use');
          const processedToolFiles = new Map<string, number>();
          const pendingToolFileTimers = new Map<string, NodeJS.Timeout>();
          let watcher: fs.FSWatcher | null = null;

          console.log(
            '🔍 [ProviderInvocationRouter] About to set up file watcher for:',
            toolUseDir
          );

          // Ensure tool-use directory exists
          if (!fs.existsSync(toolUseDir)) {
            fs.mkdirSync(toolUseDir, { recursive: true });
            console.log('📁 [ProviderInvocationRouter] Created tool-use directory:', toolUseDir);
          } else {
            console.log(
              '📁 [ProviderInvocationRouter] Tool-use directory already exists:',
              toolUseDir
            );
          }

          const processToolFile = (filename: string) => {
            const toolFilePath = path.join(toolUseDir, filename);

            let stat: fs.Stats;
            try {
              stat = fs.statSync(toolFilePath);
            } catch {
              return;
            }

            const previous = processedToolFiles.get(filename);
            if (previous !== undefined && stat.mtimeMs <= previous) {
              console.log(
                `⏭️ [ProviderInvocationRouter] Skipping unchanged tool file: ${filename}`
              );
              return;
            }

            let toolFileContent: string;
            try {
              toolFileContent = fs.readFileSync(toolFilePath, 'utf-8');
            } catch (readError) {
              console.warn(
                `⚠️ [ProviderInvocationRouter] Failed to read tool file ${filename}:`,
                readError
              );
              return;
            }

            let toolData: any;
            try {
              toolData = JSON.parse(toolFileContent);
            } catch (parseError) {
              console.warn(
                `⚠️ [ProviderInvocationRouter] Tool file not yet valid JSON, skipping: ${filename}`
              );
              return;
            }

            processedToolFiles.set(filename, stat.mtimeMs);

            const timestampMatch = filename.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)/);
            const timestamp = timestampMatch
              ? timestampMatch[1].replace(/-(\d{2})-(\d{2})Z$/, ':$1:$2Z')
              : new Date().toISOString();

            const toolName = toolData.request?.toolName || toolData.toolName || 'unknown';
            const toolArguments = toolData.request?.arguments || toolData.arguments || {};
            const argumentsHash = computeArgumentsHash(toolArguments);
            const resolvedIdentifier = resolveToolIdentifier(toolName, toolData.metadata);

            let resolvedToolId = filename.replace('.json', '');
            let matchedIndex = -1;

            if (argumentsHash) {
              const existingEntries = codexMcpToolIndex.get(argumentsHash);
              if (existingEntries && existingEntries.length > 0) {
                const candidateIndex = existingEntries.findIndex(entry => {
                  const candidateIdentifier = resolveToolIdentifier(entry.toolName, null);
                  return (
                    candidateIdentifier === resolvedIdentifier || entry.toolId === resolvedToolId
                  );
                });
                const candidate =
                  candidateIndex >= 0
                    ? existingEntries.splice(candidateIndex, 1)[0]
                    : existingEntries.shift();

                if (candidate) {
                  resolvedToolId = candidate.toolId;
                }

                if (!existingEntries || existingEntries.length === 0) {
                  codexMcpToolIndex.delete(argumentsHash);
                } else {
                  codexMcpToolIndex.set(argumentsHash, existingEntries);
                }
              }
            }

            if (matchedIndex === -1) {
              matchedIndex = toolExecutions.findIndex(tool => {
                if (!tool || typeof tool?.id !== 'string') {
                  return false;
                }
                const toolIdentifier = resolveToolIdentifier(tool.toolName, tool.metadata);
                return (
                  tool.id === resolvedToolId ||
                  (argumentsHash &&
                    typeof tool?.metadata?.argumentsHash === 'string' &&
                    tool.metadata.argumentsHash === argumentsHash &&
                    toolIdentifier === resolvedIdentifier)
                );
              });

              if (matchedIndex !== -1) {
                resolvedToolId = toolExecutions[matchedIndex].id;
              }
            }

            if (matchedIndex === -1 && argumentsHash) {
              matchedIndex = toolExecutions.findIndex(tool => {
                if (!tool || typeof tool?.metadata?.argumentsHash !== 'string') {
                  return false;
                }
                return (
                  tool.metadata.argumentsHash === argumentsHash &&
                  resolveToolIdentifier(tool.toolName, tool.metadata) === resolvedIdentifier
                );
              });
              if (matchedIndex !== -1) {
                resolvedToolId = toolExecutions[matchedIndex].id;
              }
            }

            const isTerminalTool =
              typeof toolName === 'string' && toolName.startsWith('1p_terminal_');

            const toolStartMetadata: Record<string, unknown> = {
              provider: effectiveProvider,
              source: 'codex_mcp',
              sessionId: actualSessionId,
              toolUseFileName: filename,
              toolUseFilePath: toolFilePath,
              isExecuting: true,
            };
            if (argumentsHash) {
              toolStartMetadata.argumentsHash = argumentsHash;
            }
            if (isTerminalTool) {
              toolStartMetadata.isTerminalStream = true;
            }

            if (matchedIndex === -1) {
              toolExecutions.push({
                id: resolvedToolId,
                toolName,
                arguments: toolArguments,
                result: null,
                isError: false,
                timestamp: new Date(timestamp),
                metadata: toolStartMetadata,
              });

              console.log(
                '🔧 [ProviderInvocationRouter] MCP tool execution detected for Codex (fallback start):',
                toolName
              );

              safeWrite({
                type: 'tool_start',
                data: {
                  id: resolvedToolId,
                  toolName,
                  arguments: toolArguments,
                  timestamp,
                  metadata: toolStartMetadata,
                },
              });

              matchedIndex = toolExecutions.length - 1;
            } else {
              toolExecutions[matchedIndex] = {
                ...toolExecutions[matchedIndex],
                toolName,
                arguments: toolArguments,
                metadata: {
                  ...(toolExecutions[matchedIndex].metadata || {}),
                  ...toolStartMetadata,
                },
              };
            }

            const resolvedIndex =
              matchedIndex >= 0 ? matchedIndex : Math.max(toolExecutions.length - 1, 0);

            const resultPayload = toolData.response || toolData.result;
            const isError = toolData.isError || false;

            const completionMetadata: Record<string, unknown> = {
              ...(toolExecutions[resolvedIndex]?.metadata || {}),
              provider: effectiveProvider,
              source: 'codex_mcp',
              sessionId: actualSessionId,
              toolUseFileName: filename,
              toolUseFilePath: toolFilePath,
              isExecuting: false,
            };
            if (argumentsHash) {
              completionMetadata.argumentsHash = argumentsHash;
            }
            if (isTerminalTool) {
              completionMetadata.isTerminalStream = true;
            }

            toolExecutions[resolvedIndex] = {
              ...toolExecutions[resolvedIndex],
              toolName,
              arguments: toolArguments,
              result: resultPayload,
              isError,
              timestamp: new Date(timestamp),
              metadata: completionMetadata,
              fullToolData: toolData,
            };

            console.log(
              '✅ [ProviderInvocationRouter] MCP tool execution completed for Codex:',
              toolName
            );

            safeWrite({
              type: 'tool_complete',
              data: {
                id: resolvedToolId,
                toolName,
                arguments: toolArguments,
                result: resultPayload,
                isError,
                timestamp,
                metadata: completionMetadata,
                fullToolData: toolData,
              },
            });

            try {
              const toolLogEntry = {
                role: 'tool',
                tool_name: toolName,
                tool_use_id: resolvedToolId,
                content: resultPayload || '',
                arguments: toolArguments,
                is_error: isError || false,
                timestamp: new Date(timestamp).toISOString(),
                metadata: {
                  provider: effectiveProvider,
                  mode: 'one-shot',
                },
              };
              fs.appendFileSync(conversationLogPath, JSON.stringify(toolLogEntry) + '\n', 'utf-8');
            } catch (error) {
              console.warn(
                '⚠️  [ProviderInvocationRouter] Failed to log MCP tool execution:',
                error
              );
            }
          };

          const scheduleToolFileProcessing = (filename: string) => {
            const existingTimer = pendingToolFileTimers.get(filename);
            if (existingTimer) {
              clearTimeout(existingTimer);
            }

            const timer = setTimeout(() => {
              pendingToolFileTimers.delete(filename);
              processToolFile(filename);
            }, 50);

            pendingToolFileTimers.set(filename, timer);
          };

          try {
            watcher = fs.watch(toolUseDir, (eventType: string, filename: string) => {
              console.log(
                `📂 [ProviderInvocationRouter] File watcher triggered: eventType=${eventType}, filename=${filename}`
              );

              if (!filename || !filename.endsWith('.json')) {
                console.log(`⏭️ [ProviderInvocationRouter] Skipping non-JSON file: ${filename}`);
                return;
              }

              scheduleToolFileProcessing(filename);
            });

            console.log(
              '👀 [ProviderInvocationRouter] Watching for MCP tool files in:',
              toolUseDir
            );
          } catch (watchError) {
            console.warn('⚠️ [ProviderInvocationRouter] Failed to setup file watcher:', watchError);
          }

          const isCodexProvider = effectiveProvider === 'codex';
          const isClaudeProvider = effectiveProvider === 'claude';

          // Track tool executions for persistence to conversation.jsonl
          const toolExecutions: any[] = [];
          const blockedCommandIds = new Set<string>();
          const codexMcpToolIndex = new Map<string, CodexMcpToolStartInfo[]>();

          let codexLineBuffer = '';
          let codexPendingTool: CodexToolExecutionState | null = null;
          let lastClaudeThinkingSnapshot = '';
          let pendingClaudeSnapshot: string | null = null;
          let claudeBuffer = '';

          const safeParseJson = (value: string) => {
            try {
              return JSON.parse(value);
            } catch (_) {
              return null;
            }
          };

          // Helper to log assistant messages immediately to conversation.jsonl
          const logAssistantMessage = (
            content: string,
            options?: {
              metadata?: Record<string, unknown>;
              skipConversationLog?: boolean;
            }
          ) => {
            if (!content.trim()) return;

            const baseMetadata: Record<string, unknown> = {
              provider: effectiveProvider,
              mode: 'one-shot',
            };

            const mergedMetadata =
              options?.metadata && Object.keys(options.metadata).length > 0
                ? { ...baseMetadata, ...options.metadata }
                : baseMetadata;

            if (options?.skipConversationLog) {
              return;
            }

            try {
              const assistantLogEntry = {
                role: 'assistant',
                content,
                timestamp: new Date().toISOString(),
                metadata: mergedMetadata,
              };
              fs.appendFileSync(
                conversationLogPath,
                JSON.stringify(assistantLogEntry) + '\n',
                'utf-8'
              );
            } catch (error) {
              console.warn('⚠️ [ProviderInvocationRouter] Failed to log assistant message:', error);
            }
          };

          const handleBlockedCommandExecution = (params: {
            toolId?: string;
            commandText?: string;
          }) => {
            const attemptedCommand = params.commandText ? params.commandText.trim() : undefined;
            const guidanceLines = [
              'Direct shell access is disabled in this Aglit session.',
              'Use the MCP terminal tools to run commands instead:',
              '1. Open a terminal with `1p_terminal_open_terminal`.',
              '2. Send commands via `1p_terminal_execute_command` (full commands) or `1p_terminal_terminal_type` (interactive; include \\n for Enter).',
              '3. Read output with `1p_terminal_view_terminal`.',
              '4. Close terminals with `1p_terminal_close_terminal` when finished.',
            ];
            if (attemptedCommand) {
              guidanceLines.push('', `Attempted command: \`${attemptedCommand}\``);
            }
            const guidance = guidanceLines.join('\n');

            console.log(
              '🚫 [Codex] Blocked direct command execution attempt.',
              attemptedCommand ? `Command: ${attemptedCommand}` : ''
            );

            logAssistantMessage(guidance, {
              metadata: {
                blockedCommandExecution: true,
                ...(attemptedCommand ? { attemptedCommand } : {}),
              },
            });

            safeWrite({
              type: 'message_added',
              message: {
                role: 'assistant',
                content: guidance,
                timestamp: new Date(),
              },
            });

            safeWrite({
              type: 'output',
              data: `${guidance}\n`,
            });

            invocationHandle.kill?.('SIGINT');
          };

          const appendAssistantOutput = (chunk: string) => {
            assistantOutput += chunk;
          };

          const parseCodexTimestamp = (value: string | undefined) => {
            if (!value) {
              return new Date().toISOString();
            }

            const normalized = value.endsWith('Z') ? value : `${value}Z`;
            const parsed = new Date(normalized);
            if (Number.isNaN(parsed.getTime())) {
              return new Date().toISOString();
            }
            return parsed.toISOString();
          };

          const emitCodexToolStart = (toolState: CodexToolExecutionState) => {
            const timestampIso = toolState.startedAtIso || new Date().toISOString();
            const startEvent = {
              type: 'tool_start',
              data: {
                id: toolState.id,
                toolName: toolState.toolName,
                arguments: toolState.arguments,
                timestamp: new Date(timestampIso),
              },
            };

            safeWrite({
              ...startEvent,
              data: {
                ...startEvent.data,
                timestamp: timestampIso,
              },
            });
          };

          const normalizeCodexResponse = (rawResult: any, isError: boolean) => {
            if (rawResult && typeof rawResult === 'object') {
              const response = rawResult;
              response.isError = Boolean(isError || response.isError);
              response._meta = {
                ...(response._meta || {}),
                source: 'codex',
              };
              return response;
            }

            const fallbackText =
              typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult, null, 2);

            return {
              content: [{ type: 'text', text: fallbackText }],
              isError: Boolean(isError),
              _meta: {
                source: 'codex',
              },
            };
          };

          const ensureEmbeddedScreenshot = (response: any) => {
            if (!response || typeof response !== 'object') {
              return;
            }
            const content: any[] = Array.isArray(response.content) ? response.content : [];
            if (content.some(item => item && typeof item === 'object' && item.type === 'image')) {
              return;
            }

            const resourceItem = content.find(
              item =>
                item &&
                typeof item === 'object' &&
                item.type === 'resource_link' &&
                ((item._meta && item._meta['x-type-subtype'] === 'image') ||
                  (typeof item.mimeType === 'string' && item.mimeType.startsWith('image/')))
            );

            if (!resourceItem) {
              return;
            }

            const meta = (resourceItem as any)._meta || {};
            const defaultSessionDir = path.dirname(toolUseDir);

            const normalizeCandidate = (value: string | undefined): string | null => {
              if (!value || !value.trim()) {
                return null;
              }
              let candidate = value.trim();
              if (candidate.startsWith('file://')) {
                try {
                  candidate = decodeURIComponent(candidate.replace('file://', ''));
                } catch {
                  candidate = candidate.replace('file://', '');
                }
              }
              if (candidate.startsWith('~')) {
                candidate = path.join(os.homedir(), candidate.slice(1));
              } else if (candidate.startsWith('/.aglit-ai/')) {
                candidate = path.join(os.homedir(), candidate.slice(1));
              } else if (!path.isAbsolute(candidate)) {
                candidate = path.join(defaultSessionDir, candidate);
              }
              return candidate;
            };

            const candidatePaths: string[] = [];
            const addCandidate = (value: string | undefined) => {
              const normalized = normalizeCandidate(value);
              if (normalized && !candidatePaths.includes(normalized)) {
                candidatePaths.push(normalized);
              }
            };

            addCandidate(
              (meta && typeof meta.hostScreenshotPath === 'string' && meta.hostScreenshotPath) ||
                undefined
            );
            if (typeof resourceItem.uri === 'string') {
              addCandidate(resourceItem.uri);
            }
            addCandidate(
              (meta && typeof meta.screenshotPath === 'string' && meta.screenshotPath) || undefined
            );

            if (typeof meta.sessionId === 'string' && meta.sessionId.trim()) {
              const sessionRoot = storageManager.getFullFilePath([
                'agents',
                agentId,
                'sessions',
                meta.sessionId.trim(),
              ]);
              addCandidate(path.join(sessionRoot, 'browser', 'screenshot.png'));
            }

            addCandidate(path.join(defaultSessionDir, 'browser', 'screenshot.png'));

            const screenshotPath = candidatePaths.find(candidate => {
              try {
                return fs.existsSync(candidate);
              } catch {
                return false;
              }
            });

            if (!screenshotPath) {
              return;
            }

            let base64: string;
            try {
              const buffer = fs.readFileSync(screenshotPath);
              base64 = buffer.toString('base64');
            } catch (embedError) {
              console.warn(
                '⚠️ [One-shot] Failed to embed screenshot for tool execution:',
                embedError
              );
              return;
            }

            const mimeType =
              (typeof resourceItem.mimeType === 'string' && resourceItem.mimeType) || 'image/png';

            const imageItem = {
              type: 'image',
              mimeType,
              data: base64,
              description:
                (typeof resourceItem.description === 'string' && resourceItem.description) ||
                'Browser Screenshot',
              _meta: {
                ...(meta || {}),
                embedded: true,
                hostScreenshotPath: screenshotPath,
              },
            };

            content.push(imageItem);
            response.content = content;
          };

          const finalizeCodexTool = (toolState: CodexToolExecutionState | null, rawResult: any) => {
            if (!toolState) return;

            try {
              const timestampIso =
                toolState.completedAtIso || toolState.startedAtIso || new Date().toISOString();
              const safeTimestamp = timestampIso.replace(/:/g, '-').replace(/\./g, '-');
              const suffix = toolState.id.slice(-8);
              const fileName = `${safeTimestamp}_${suffix}.json`;
              const filePath = path.join(toolUseDir, fileName);
              toolState.fileName = fileName;
              toolState.filePath = filePath;

              processedToolFiles.set(fileName, Date.now());

              const normalizedResponse = normalizeCodexResponse(
                rawResult,
                Boolean(toolState.isError || rawResult?.isError)
              );
              ensureEmbeddedScreenshot(normalizedResponse);

              const responseMetadata =
                normalizedResponse && typeof normalizedResponse === 'object'
                  ? normalizedResponse.metadata || normalizedResponse._meta?.metadata
                  : undefined;

              const associatedSessionId =
                responseMetadata?.sessionId || toolState.arguments?.sessionId || actualSessionId;
              const associatedAgentId = responseMetadata?.agentId || toolState.arguments?.agentId;

              const toolData = {
                request: {
                  toolName: toolState.toolName,
                  arguments: toolState.arguments,
                },
                response: normalizedResponse,
                isError: Boolean(toolState.isError || normalizedResponse.isError),
                metadata: {
                  provider: effectiveProvider,
                  callId: toolState.id,
                  startedAt: toolState.startedAtIso,
                  completedAt: toolState.completedAtIso,
                  sessionId: associatedSessionId,
                  agentId: associatedAgentId,
                },
              };

              fs.writeFileSync(filePath, JSON.stringify(toolData, null, 2), 'utf-8');

              try {
                const toolLogEntry = {
                  role: 'tool',
                  tool_name: toolState.toolName,
                  tool_use_id: toolState.id,
                  content: normalizedResponse || '',
                  arguments: toolState.arguments,
                  is_error: Boolean(toolState.isError || normalizedResponse.isError),
                  timestamp: timestampIso,
                  metadata: {
                    provider: effectiveProvider,
                    mode: 'one-shot',
                    ...(associatedSessionId ? { sessionId: associatedSessionId } : {}),
                    ...(associatedAgentId ? { agentId: associatedAgentId } : {}),
                  },
                };
                fs.appendFileSync(
                  conversationLogPath,
                  JSON.stringify(toolLogEntry) + '\n',
                  'utf-8'
                );
              } catch (logError) {
                console.warn(
                  '⚠️ [ProviderInvocationRouter] Failed to log Codex tool execution:',
                  logError
                );
              }

              const completeEvent = {
                type: 'tool_complete',
                data: {
                  id: toolState.id,
                  toolName: toolState.toolName,
                  arguments: toolState.arguments,
                  timestamp: timestampIso,
                  result: normalizedResponse,
                  isError: Boolean(toolState.isError || normalizedResponse.isError),
                  filePath,
                  metadata: toolData.metadata,
                  fullToolData: toolData,
                },
              };

              safeWrite(completeEvent);
            } catch (error) {
              console.warn('⚠️ [One-shot] Failed to record Codex tool execution:', error);
            }
          };

          const processCodexOutputLine = (rawLine: string) => {
            if (!isCodexProvider) return;

            const trimmedLine = rawLine.trim();
            const sanitizedLine = stripAnsi(trimmedLine);
            if (!trimmedLine) {
              return;
            }

            const toolStartMatch = sanitizedLine.match(
              /^\[(.+?)\]\s+tool\s+([A-Za-z0-9_.-]+)\((.*)\)$/
            );
            if (toolStartMatch) {
              if (
                codexPendingTool &&
                codexPendingTool.collectingResult &&
                codexPendingTool.resultLines.length > 0
              ) {
                const pendingResult = safeParseJson(codexPendingTool.resultLines.join('\n'));
                finalizeCodexTool(
                  codexPendingTool,
                  pendingResult ?? codexPendingTool.resultLines.join('\n')
                );
              }

              let parsedArguments: Record<string, any> = {};
              if (toolStartMatch[3]) {
                try {
                  parsedArguments = JSON.parse(toolStartMatch[3]);
                } catch (parseError) {
                  console.warn('⚠️ [One-shot] Failed to parse Codex tool arguments:', parseError);
                }
              }

              const startedAtIso = parseCodexTimestamp(toolStartMatch[1]);

              codexPendingTool = {
                id: crypto.randomUUID(),
                toolName: toolStartMatch[2],
                arguments: parsedArguments,
                startedAtIso,
                completedAtIso: undefined,
                waitingForResult: false,
                collectingResult: false,
                resultLines: [],
                isError: false,
              };
              emitCodexToolStart(codexPendingTool);
              return;
            }

            if (codexPendingTool && !codexPendingTool.collectingResult) {
              const toolResultHeaderMatch = sanitizedLine.match(
                /^\[(.+?)\]\s+([A-Za-z0-9_.-]+)\((.*)\)\s+(success|error)[^:]*:/i
              );
              if (toolResultHeaderMatch && toolResultHeaderMatch[2] === codexPendingTool.toolName) {
                codexPendingTool.completedAtIso = parseCodexTimestamp(toolResultHeaderMatch[1]);
                codexPendingTool.isError = toolResultHeaderMatch[4].toLowerCase() !== 'success';
                codexPendingTool.waitingForResult = true;
                codexPendingTool.resultLines = [];
                return;
              }
            }

            if (codexPendingTool && codexPendingTool.waitingForResult) {
              codexPendingTool.waitingForResult = false;
              codexPendingTool.collectingResult = true;
              codexPendingTool.resultLines = sanitizedLine ? [sanitizedLine] : [];

              if (sanitizedLine.startsWith('{') || sanitizedLine.startsWith('[')) {
                const immediateParse = safeParseJson(sanitizedLine);
                if (immediateParse !== null) {
                  finalizeCodexTool(codexPendingTool, immediateParse);
                  codexPendingTool = null;
                }
              } else if (!trimmedLine) {
                finalizeCodexTool(codexPendingTool, {
                  content: [{ type: 'text', text: '' }],
                  isError: codexPendingTool.isError,
                });
                codexPendingTool = null;
              }
              return;
            }

            if (codexPendingTool && codexPendingTool.collectingResult) {
              if (sanitizedLine === '') {
                const textResult = codexPendingTool.resultLines.join('\n').trim();
                finalizeCodexTool(
                  codexPendingTool,
                  textResult || {
                    content: [{ type: 'text', text: '' }],
                    isError: codexPendingTool.isError,
                  }
                );
                codexPendingTool = null;
                return;
              }

              codexPendingTool.resultLines.push(sanitizedLine);
              const joined = codexPendingTool.resultLines.join('\n');
              const parsed = safeParseJson(joined);
              if (parsed !== null) {
                finalizeCodexTool(codexPendingTool, parsed);
                codexPendingTool = null;
              }
            }
          };

          const processCodexChunk = (chunk: string) => {
            if (!isCodexProvider) return;

            codexLineBuffer += chunk;
            let newlineIndex = codexLineBuffer.indexOf('\n');

            while (newlineIndex !== -1) {
              const line = codexLineBuffer.slice(0, newlineIndex);
              codexLineBuffer = codexLineBuffer.slice(newlineIndex + 1);
              processCodexOutputLine(line);
              newlineIndex = codexLineBuffer.indexOf('\n');
            }
          };

          // Stream stdout chunks in real-time
          // JSON line buffer for parsing NDJSON events
          let jsonLineBuffer = '';

          // Stream stdout chunks in real-time (now parsing JSON events)
          const shouldEmitCodexOutput = (value: string) => Boolean(value.trim());

          // Buffer for accumulating plain text before sending to UI
          let plainTextBuffer = '';
          let plainTextTimestamp: Date | null = null;
          let plainTextTail = '';
          const codexDiagnosticFilter = createCodexDiagnosticFilter();

          const flushPlainTextBuffer = () => {
            if (isCodexProvider && !plainTextTail.includes('\n')) {
              const sanitizedTail = stripAnsi(plainTextTail.trim());
              if (sanitizedTail.length > 0 && codexDiagnosticFilter.shouldSkip(sanitizedTail)) {
                plainTextTail = '';
                return;
              }
            }

            const tailToFlush = plainTextTail.trimEnd();
            if (tailToFlush.length > 0) {
              if (!plainTextTimestamp) {
                plainTextTimestamp = new Date();
              }
              if (plainTextBuffer.length > 0) {
                plainTextBuffer += '\n';
              }
              plainTextBuffer += tailToFlush;
              assistantOutput += tailToFlush.endsWith('\n') ? tailToFlush : `${tailToFlush}\n`;
              plainTextTail = '';
            }

            if (plainTextBuffer.length > 0) {
              // Log to conversation.jsonl
              logAssistantMessage(plainTextBuffer);

              const timestamp = plainTextTimestamp || new Date();

              // Send as single message to UI
              safeWrite({
                type: 'message_added',
                message: {
                  role: 'assistant',
                  content: plainTextBuffer,
                  timestamp,
                },
              });

              plainTextBuffer = '';
              plainTextTimestamp = null;
            }
          };

          const handleStdoutChunk = (rawChunk: string) => {
            const strippedChunk = stripAnsi(rawChunk);

            const chunkWithoutCarriage = strippedChunk.replace(/\r/g, '');
            const trimmedChunk = chunkWithoutCarriage.trim();
            const containsJsonSyntax =
              trimmedChunk.startsWith('{') ||
              trimmedChunk.startsWith('[') ||
              trimmedChunk.includes('{"') ||
              trimmedChunk.includes('[{');
            if (trimmedChunk && !containsJsonSyntax) {
              plainTextTail += chunkWithoutCarriage;
              // Emit incremental chunk immediately for streaming feedback
              safeWrite({
                type: 'output',
                data: chunkWithoutCarriage,
              });
            }

            if (isCodexProvider) {
              processCodexChunk(strippedChunk);
            }

            if (!strippedChunk.trim()) {
              return;
            }

            // Add to line buffer
            jsonLineBuffer += strippedChunk;

            // Process complete JSON lines
            let newlineIndex = jsonLineBuffer.indexOf('\n');
            while (newlineIndex !== -1) {
              const rawLine = jsonLineBuffer.slice(0, newlineIndex);
              jsonLineBuffer = jsonLineBuffer.slice(newlineIndex + 1);

              const line = rawLine.trim();

              // Handle non-JSON lines (plain text output from Claude/Codex)
              if (!line.startsWith('{')) {
                if (line.length > 0) {
                  const normalizedLine = stripAnsi(line);

                  if (isCodexProvider && codexDiagnosticFilter.shouldSkip(normalizedLine)) {
                    const rawLineLength = rawLine.length;
                    const consumeLength = rawLineLength + 1;
                    if (consumeLength > 0) {
                      if (plainTextTail.length >= consumeLength) {
                        plainTextTail = plainTextTail.slice(consumeLength);
                      } else {
                        plainTextTail = '';
                      }
                    }

                    newlineIndex = jsonLineBuffer.indexOf('\n');
                    continue;
                  }

                  // Track timestamp of first line
                  if (!plainTextTimestamp) {
                    plainTextTimestamp = new Date();
                  }

                  // Accumulate plain text
                  if (plainTextBuffer.length > 0) {
                    plainTextBuffer += '\n';
                  }
                  plainTextBuffer += normalizedLine;

                  // Also accumulate in assistantOutput
                  assistantOutput += normalizedLine + '\n';
                }

                const rawLineLength = rawLine.length;
                const consumeLength = rawLineLength + 1; // include newline
                if (consumeLength > 0) {
                  if (plainTextTail.length >= consumeLength) {
                    plainTextTail = plainTextTail.slice(consumeLength);
                  } else {
                    plainTextTail = '';
                  }
                }

                newlineIndex = jsonLineBuffer.indexOf('\n');
                continue;
              }

              // When we hit a JSON line, flush any accumulated plain text first
              flushPlainTextBuffer();

              // Parse JSON event
              try {
                const event = JSON.parse(line);

                const streamResult = providerInvocationService.handleStreamEvent(
                  effectiveProvider,
                  event,
                  {
                    sessionId: actualSessionId,
                    safeWrite,
                    logAssistantMessage,
                    appendAssistantOutput,
                  }
                );
                if (streamResult?.handled) {
                  if (streamResult.suppressDefault) {
                    newlineIndex = jsonLineBuffer.indexOf('\n');
                    continue;
                  }
                }

                if (
                  typeof event === 'object' &&
                  event !== null &&
                  event.type === 'message_delta' &&
                  event.delta &&
                  typeof event.delta === 'object' &&
                  event.delta.stop_reason === 'end_turn'
                ) {
                  flushPlainTextBuffer();

                  // Emit message_stream_end to signal the model finished generating
                  safeWrite({
                    type: 'message_stream_end',
                    timestamp: new Date(),
                    sessionId: actualSessionId,
                  });
                }

                if (isClaudeProvider) {
                  // Handle Claude JSON events
                  if (event.type === 'system' && event.subtype === 'init') {
                    // Session initialization (debug only, don't send to frontend)
                    console.log('✅ [Claude] Session init:', event.session_id);
                  } else if (event.type === 'assistant' && event.message?.content) {
                    // Process message content array
                    for (const content of event.message.content) {
                      if (content.type === 'tool_use') {
                        console.log(
                          `⏭️  [Claude] Ignoring provider-reported tool invocation ${content.name}`
                        );
                        continue;
                      } else if (content.type === 'text' && content.text) {
                        // Assistant text output - log immediately as separate message
                        logAssistantMessage(content.text);
                        assistantOutput += content.text;

                        // Send as message_added event (like Codex) to avoid concatenation
                        safeWrite({
                          type: 'message_added',
                          message: {
                            role: 'assistant',
                            content: content.text,
                            timestamp: new Date(),
                          },
                        });
                      }
                    }
                  } else if (event.type === 'user' && event.message?.content) {
                    // Handle user messages (which contain tool_result)
                    for (const content of event.message.content) {
                      if (content.type === 'tool_result') {
                        console.log(
                          `⏭️  [Claude] Ignoring provider-reported tool result for ${content.tool_use_id}`
                        );
                        continue;
                      }
                    }
                  } else if (event.type === 'result') {
                    // Final result with usage/cost
                    console.log('💰 [Claude] Cost:', event.total_cost_usd, 'Usage:', event.usage);
                  }
                } else if (isCodexProvider) {
                  // Handle Codex JSON events
                  if (event.type === 'session.created') {
                    console.log('✅ [Codex] Session created:', event.session_id);
                  } else if (event.type === 'item.completed' && event.item) {
                    const item = event.item;
                    const rawItemType =
                      (typeof item.item_type === 'string' ? item.item_type : undefined) ??
                      (typeof item.type === 'string' ? item.type : undefined) ??
                      '';
                    const normalizedItemType = rawItemType.toLowerCase();
                    console.log(
                      `🔍 [Codex] item.completed - item_type: ${rawItemType || 'undefined'}, keys: ${Object.keys(item).join(', ')}`
                    );

                    const isReasoning =
                      normalizedItemType === 'reasoning' ||
                      (typeof item.is_thinking === 'boolean' && item.is_thinking === true);
                    const isCommandExecution =
                      normalizedItemType === 'command_execution' ||
                      normalizedItemType === 'command_result' ||
                      normalizedItemType === 'command' ||
                      typeof item.command === 'string';
                    const isMcpToolExecution =
                      normalizedItemType === 'mcp_tool_execution' ||
                      normalizedItemType === 'mcp_tool' ||
                      typeof item.tool_name === 'string';
                    const isAssistantMessage =
                      normalizedItemType === 'assistant_message' ||
                      normalizedItemType === 'message' ||
                      (!isReasoning &&
                        !isCommandExecution &&
                        !isMcpToolExecution &&
                        typeof item.text === 'string');

                    const isFileChange =
                      normalizedItemType === 'file_change' ||
                      (Array.isArray(item.changes) && item.changes.length > 0);

                    if (isCommandExecution) {
                      const commandKey =
                        (typeof item.id === 'string' && item.id) ||
                        (typeof item.command === 'string' && item.command
                          ? `command:${item.command}`
                          : undefined) ||
                        crypto.randomUUID();

                      if (!blockedCommandIds.has(commandKey)) {
                        blockedCommandIds.add(commandKey);
                        handleBlockedCommandExecution({
                          toolId: commandKey,
                          commandText: typeof item.command === 'string' ? item.command : undefined,
                        });
                      }

                      continue;
                    }

                    if (isReasoning && item.text) {
                      // Reasoning/thinking output - log as assistant message
                      console.log('💭 [Codex] Reasoning:', item.text);
                      logAssistantMessage(item.text, {
                        metadata: { isReasoning: true },
                      });
                      assistantOutput += item.text + '\n\n';

                      // Send SSE event for this reasoning message as a separate message
                      safeWrite({
                        type: 'message_added',
                        message: {
                          role: 'assistant',
                          content: item.text,
                          timestamp: new Date(),
                        },
                      });
                    } else if (isMcpToolExecution) {
                      const toolId =
                        (typeof item.id === 'string' && item.id) || crypto.randomUUID();
                      const toolArguments = item.arguments || {};
                      const argumentsHash = computeArgumentsHash(toolArguments);

                      if (argumentsHash) {
                        const existingList = codexMcpToolIndex.get(argumentsHash);
                        if (existingList) {
                          const matchIndex = existingList.findIndex(
                            entry => entry.toolId === toolId
                          );
                          if (matchIndex !== -1) {
                            existingList.splice(matchIndex, 1);
                          }
                          if (existingList.length === 0) {
                            codexMcpToolIndex.delete(argumentsHash);
                          } else {
                            codexMcpToolIndex.set(argumentsHash, existingList);
                          }
                        }
                      }
                    } else if (isFileChange) {
                      const toolId =
                        (typeof item.id === 'string' && item.id) || crypto.randomUUID();
                      const timestamp = new Date();
                      const changes: Array<{
                        path?: string;
                        kind?: string;
                        status?: string;
                      }> = Array.isArray(item.changes) ? item.changes : [];

                      const summaryLines = changes.map(change => {
                        const changeRecord = change as Record<string, unknown>;
                        const kind =
                          (typeof changeRecord.kind === 'string' && changeRecord.kind) ||
                          (typeof changeRecord.status === 'string' && changeRecord.status) ||
                          'update';
                        const pathValue =
                          (typeof changeRecord.path === 'string' && changeRecord.path) ||
                          (typeof changeRecord.file === 'string' && changeRecord.file) ||
                          (typeof changeRecord.target === 'string' && changeRecord.target) ||
                          'unknown file';
                        const statusValue =
                          change.status && change.status !== kind ? ` (${change.status})` : '';
                        return `${kind}${statusValue}: ${pathValue}`;
                      });
                      const resultText =
                        summaryLines.length > 0
                          ? summaryLines.join('\n')
                          : typeof item.text === 'string'
                            ? item.text
                            : 'Files modified.';

                      const metadata: Record<string, unknown> = {
                        provider: effectiveProvider,
                        source: 'codex_file_change',
                        sessionId: actualSessionId,
                      };

                      const argumentsPayload = {
                        changes: changes.map(raw => {
                          const change = raw as Record<string, unknown>;
                          return {
                            path:
                              (typeof change.path === 'string' && change.path) ||
                              (typeof change.file === 'string' && change.file) ||
                              (typeof change.target === 'string' && change.target) ||
                              undefined,
                            kind: typeof change.kind === 'string' ? change.kind : undefined,
                            status: typeof change.status === 'string' ? change.status : undefined,
                          };
                        }),
                      };

                      const existingIndex = toolExecutions.findIndex(
                        tool => typeof tool?.id === 'string' && tool.id === toolId
                      );

                      if (existingIndex === -1) {
                        toolExecutions.push({
                          id: toolId,
                          toolName: 'File Change',
                          arguments: argumentsPayload,
                          result: resultText,
                          isError: false,
                          timestamp,
                          metadata,
                          sessionId: actualSessionId,
                        });
                      } else {
                        toolExecutions[existingIndex] = {
                          ...toolExecutions[existingIndex],
                          toolName: 'File Change',
                          arguments: argumentsPayload,
                          result: resultText,
                          isError: false,
                          timestamp,
                          sessionId: actualSessionId,
                          metadata: {
                            ...(toolExecutions[existingIndex].metadata || {}),
                            ...metadata,
                          },
                        };
                      }

                      safeWrite({
                        type: 'tool_complete',
                        data: {
                          id: toolId,
                          toolName: 'File Change',
                          arguments: argumentsPayload,
                          result: resultText,
                          isError: false,
                          timestamp,
                          metadata,
                        },
                      });

                      // Log to conversation for history parity
                      try {
                        const toolLogEntry = {
                          role: 'tool',
                          tool_name: 'File Change',
                          tool_use_id: toolId,
                          content: resultText,
                          arguments: argumentsPayload,
                          is_error: false,
                          timestamp: timestamp.toISOString(),
                          metadata: {
                            provider: effectiveProvider,
                            mode: 'one-shot',
                          },
                        };
                        fs.appendFileSync(
                          conversationLogPath,
                          JSON.stringify(toolLogEntry) + '\n',
                          'utf-8'
                        );
                      } catch (error) {
                        console.warn(
                          '⚠️  [ProviderInvocationRouter] Failed to log file change execution:',
                          error
                        );
                      }
                    } else if (isAssistantMessage && item.text) {
                      // Assistant message - log immediately as separate message
                      logAssistantMessage(item.text);
                      assistantOutput += item.text;

                      // Send SSE event for final assistant message
                      safeWrite({
                        type: 'message_added',
                        message: {
                          role: 'assistant',
                          content: item.text,
                          timestamp: new Date(),
                        },
                      });
                    }
                  } else if (event.type === 'item.started' && event.item) {
                    // Tool execution started
                    const item = event.item;
                    const rawItemType =
                      (typeof item.item_type === 'string' ? item.item_type : undefined) ??
                      (typeof item.type === 'string' ? item.type : undefined) ??
                      '';
                    const normalizedItemType = rawItemType.toLowerCase();
                    const isCommandExecution =
                      normalizedItemType === 'command_execution' ||
                      normalizedItemType === 'command_result' ||
                      normalizedItemType === 'command' ||
                      typeof item.command === 'string';
                    const isMcpToolExecution =
                      normalizedItemType === 'mcp_tool_execution' ||
                      normalizedItemType === 'mcp_tool' ||
                      typeof item.tool_name === 'string';
                    const isFileChange =
                      normalizedItemType === 'file_change' ||
                      (Array.isArray(item.changes) && item.changes.length > 0);

                    if (isCommandExecution) {
                      const commandKey =
                        (typeof item.id === 'string' && item.id) ||
                        (typeof item.command === 'string' && item.command
                          ? `command:${item.command}`
                          : undefined) ||
                        crypto.randomUUID();

                      if (!blockedCommandIds.has(commandKey)) {
                        blockedCommandIds.add(commandKey);
                        handleBlockedCommandExecution({
                          toolId: commandKey,
                          commandText: typeof item.command === 'string' ? item.command : undefined,
                        });
                      }

                      continue;
                    }

                    if (isMcpToolExecution || isFileChange) {
                      const toolId =
                        (typeof item.id === 'string' && item.id) || crypto.randomUUID();
                      const toolName = isFileChange ? 'File Change' : item.tool_name || 'Unknown';
                      const toolArguments = isFileChange
                        ? {
                            changes: Array.isArray(item.changes)
                              ? item.changes.map((raw: unknown) => {
                                  const change = raw as Record<string, unknown>;
                                  return {
                                    path:
                                      (typeof change.path === 'string' && change.path) ||
                                      (typeof change.file === 'string' && change.file) ||
                                      (typeof change.target === 'string' && change.target) ||
                                      undefined,
                                    kind:
                                      (typeof change.kind === 'string' && change.kind) ||
                                      (typeof change.status === 'string' && change.status) ||
                                      undefined,
                                  };
                                })
                              : [],
                          }
                        : item.arguments || {};
                      const timestampIso =
                        (typeof item.created_at === 'string' && item.created_at) ||
                        new Date().toISOString();

                      const metadata: Record<string, unknown> = {
                        provider: effectiveProvider,
                        source: isFileChange
                          ? 'codex_file_change'
                          : isMcpToolExecution
                            ? 'codex_mcp'
                            : 'codex_command',
                        isExecuting: true,
                        sessionId: actualSessionId,
                      };

                      let argumentsHash: string | undefined;
                      if (isMcpToolExecution) {
                        argumentsHash = computeArgumentsHash(toolArguments);
                        if (argumentsHash) {
                          metadata.argumentsHash = argumentsHash;

                          const newEntry: CodexMcpToolStartInfo = {
                            toolId,
                            toolName,
                            argumentsHash,
                            startedAt: Date.now(),
                          };
                          const existingList = codexMcpToolIndex.get(argumentsHash);
                          if (existingList) {
                            existingList.push(newEntry);
                          } else {
                            codexMcpToolIndex.set(argumentsHash, [newEntry]);
                          }
                        }
                      }

                      const existingIndex = toolExecutions.findIndex(
                        tool => typeof tool?.id === 'string' && tool.id === toolId
                      );

                      if (existingIndex === -1) {
                        toolExecutions.push({
                          id: toolId,
                          toolName,
                          arguments: toolArguments,
                          result: null,
                          isError: false,
                          timestamp: new Date(timestampIso),
                          metadata,
                        });
                      } else {
                        toolExecutions[existingIndex] = {
                          ...toolExecutions[existingIndex],
                          toolName,
                          arguments: toolArguments,
                          result: null,
                          isError: false,
                          timestamp: new Date(timestampIso),
                          metadata: {
                            ...(toolExecutions[existingIndex].metadata || {}),
                            ...metadata,
                          },
                        };
                      }

                      safeWrite({
                        type: 'tool_start',
                        data: {
                          id: toolId,
                          toolName,
                          arguments: toolArguments,
                          timestamp: timestampIso,
                          metadata,
                        },
                      });
                    }
                  }
                }
              } catch (parseError) {
                if (parseError instanceof SyntaxError) {
                  // Likely incomplete JSON chunk; restore to buffer and wait for more data
                  jsonLineBuffer = rawLine + '\n' + jsonLineBuffer;
                  break;
                }

                console.warn('⚠️ [JSON Parse Error]', line, parseError);
              }

              newlineIndex = jsonLineBuffer.indexOf('\n');
            }
          };

          console.log(
            `🎯 [ProviderInvocationRouter] About to attach stdout listener for ${effectiveProvider}`
          );
          invocationHandle.stdout.on('data', (data: string | Buffer) => {
            const chunk = data.toString().replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            const preview = chunk.length > 200 ? `${chunk.slice(0, 200)}…` : chunk;
            console.log(`[ProviderInvocationRouter][stdout:${effectiveProvider}]`, preview);
            handleStdoutChunk(chunk);

            // Handle backpressure: if response buffer is full, pause the stdout stream
            if (res.writableLength > 1024 * 1024) {
              // 1MB buffer threshold
              if (typeof (invocationHandle.stdout as any).pause === 'function') {
                (invocationHandle.stdout as any).pause();
                console.log('⏸️ [ProviderInvocationRouter] Paused stdout due to backpressure');

                // Resume when response drains
                const onDrain = () => {
                  if (typeof (invocationHandle.stdout as any).resume === 'function') {
                    (invocationHandle.stdout as any).resume();
                    console.log('▶️ [ProviderInvocationRouter] Resumed stdout after drain');
                  }
                  res.off('drain', onDrain);
                };
                res.once('drain', onDrain);
              }
            }
          });

          // Stream stderr chunks in real-time
          invocationHandle.stderr.on('data', (data: string | Buffer) => {
            const rawErrorChunk = data.toString().replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            const chunk = stripAnsi(rawErrorChunk);

            // JSON mode: stderr is only for debug logs, don't send to frontend
            // All important events (tool executions, output) come through stdout as JSON
            console.log(`⚠️ [stderr:${effectiveProvider}]`, chunk.replace(/\n/g, '\\n'));
          });

          // Clean up function for bypassPermissionsModeAccepted flag
          const cleanupBypassFlag = () => {
            if (effectiveProvider === 'claude') {
              try {
                const claudeConfigPath = path.join(os.homedir(), '.claude.json');
                if (fs.existsSync(claudeConfigPath)) {
                  const configContent = fs.readFileSync(claudeConfigPath, 'utf-8');
                  const config = JSON.parse(configContent);

                  if (config.projects?.[sessionPath]?.bypassPermissionsModeAccepted) {
                    delete config.projects[sessionPath].bypassPermissionsModeAccepted;
                    fs.writeFileSync(claudeConfigPath, JSON.stringify(config, null, 2), 'utf-8');
                    console.log(
                      '📄 Removed bypassPermissionsModeAccepted flag from ~/.claude.json'
                    );
                  }
                }
              } catch (error) {
                console.warn('⚠️  Failed to clean up bypassPermissionsModeAccepted flag:', error);
              }
            }
          };

          let resourcesCleaned = false;
          const cleanupResources = () => {
            if (resourcesCleaned) {
              return;
            }
            resourcesCleaned = true;

            if (!autoStartBrowserStream) {
              void stopBrowserStream('cleanup');
            }

            if (terminationTimeout) {
              clearTimeout(terminationTimeout);
              terminationTimeout = null;
            }

            invocationHandle.cleanup().catch(error => {
              console.warn(
                '⚠️ [ProviderInvocationRouter] Failed to run invocation cleanup:',
                error
              );
            });

            if (watcher) {
              try {
                watcher.close();
                console.log('👀 [ProviderInvocationRouter] File watcher closed');
              } catch (error) {
                console.warn('⚠️ [ProviderInvocationRouter] Failed to close file watcher:', error);
              } finally {
                watcher = null;
              }
            }

            pendingToolFileTimers.forEach(timer => clearTimeout(timer));
            pendingToolFileTimers.clear();
            processedToolFiles.clear();

            cleanupBypassFlag();
          };

          // Handle completion
          invocationHandle.onExit((code: number | null, signal: NodeJS.Signals | null) => {
            // Flush any remaining plain text before processing exit
            flushPlainTextBuffer();

            unregisterProviderInvocation(registryStreamId);
            console.log(
              `🧹 [ProviderInvocationRouter] Cleaned up CLI process for streamId: ${registryStreamId}`
            );

            childExitCode = code;
            childExitSignal = signal;

            const duration = Date.now() - startTime;

            if (isCodexProvider) {
              if (codexLineBuffer.trim()) {
                processCodexOutputLine(codexLineBuffer);
                codexLineBuffer = '';
              }

              if (codexPendingTool && codexPendingTool.resultLines.length > 0) {
                const parsed = safeParseJson(codexPendingTool.resultLines.join('\n'));
                finalizeCodexTool(
                  codexPendingTool,
                  parsed ?? codexPendingTool.resultLines.join('\n')
                );
                codexPendingTool = null;
              }
            }

            if (isClaudeProvider) {
              const snapshot = (pendingClaudeSnapshot || stripAnsi(claudeBuffer).trim()) ?? '';
              if (snapshot && snapshot !== lastClaudeThinkingSnapshot) {
                lastClaudeThinkingSnapshot = snapshot;
                safeWrite({
                  type: 'thinking_full_replace',
                  data: snapshot,
                  provider: effectiveProvider,
                });
              }
              pendingClaudeSnapshot = null;
              claudeBuffer = '';
            }

            cleanupResources();

            if (finished) {
              return;
            }

            finished = true;

            if (clientDisconnected) {
              console.log(
                `🛑 [ProviderInvocationRouter] One-shot execution cancelled by client (exit code ${code})`
              );
              resolve();
              return;
            }

            const effectiveExitCode = childExitCode ?? code ?? 0;

            // Store completion details for checkAndSendComplete
            completionDetails = {
              exitCode: effectiveExitCode,
              duration,
            };

            console.log('\n========== ONE-SHOT TERMINAL OUTPUT END ==========');
            console.log(
              `✅ [ProviderInvocationRouter] Completed in ${duration}ms with exit code ${effectiveExitCode}`
            );

            let assistantResponse = assistantOutput;

            if (isCodexProvider) {
              const finalMessage = extractFinalCodexMessage(assistantOutput);
              if (finalMessage) {
                assistantResponse = finalMessage;
                const finalForEvent = stripAnsi(finalMessage).replace(/[\s\u00A0]+$/, '');
                if (finalForEvent.trim()) {
                  safeWrite({ type: 'output', data: `${finalForEvent}\n` });
                }
              }
            }

            if (isClaudeProvider && lastClaudeThinkingSnapshot) {
              assistantResponse = lastClaudeThinkingSnapshot;
              safeWrite({
                type: 'thinking_full_replace',
                data: lastClaudeThinkingSnapshot,
                provider: effectiveProvider,
              });
            }

            // Assistant messages are now logged immediately as they arrive (see logAssistantMessage)
            // Tool executions are now logged immediately when tool_result arrives (see tool_result handler)
            // No need for batch logging here

            // Check if there are pending approvals
            const pendingApprovals =
              toolApprovalService.listPendingApprovalsForSession(actualSessionId);
            const hasPendingApproval = pendingApprovals.length > 0;

            // NOTE: We no longer wait for app streams to send their first frame
            // Streams should continue independently after the LLM completes
            // This prevents auto-continue when the LLM asks a question and is waiting for user input

            if (hasPendingApproval) {
              // Keep SSE alive - session is paused for approval
              console.log('⏸️ [ProviderInvocationRouter] Session paused, keeping SSE alive:', {
                sessionId: actualSessionId,
                agentId,
                exitCode: effectiveExitCode,
                hasPendingApproval,
                pendingApprovals: pendingApprovals.map(p => ({
                  toolName: p.toolName,
                  toolExecutionId: p.toolExecutionId,
                })),
              });

              safeWrite({
                type: 'session_paused',
                sessionId: actualSessionId,
                agentId,
                exitCode: effectiveExitCode,
                duration,
                pendingApprovals: pendingApprovals.map(p => ({
                  toolExecutionId: p.toolExecutionId,
                  toolName: p.toolName,
                })),
              });

              // Keep SSE connection alive - don't call res.end()
              // Connection will stay open for approval events from MCP stdio server
              // checkAndSendComplete() will be called when approval completes
            } else {
              // All conditions met - send complete immediately
              checkAndSendComplete();
            }

            resolve();
          });

          // Handle process errors
          invocationHandle.onError((error: Error) => {
            if (finished) {
              return;
            }

            finished = true;
            cleanupResources();

            console.error('❌ [ProviderInvocationRouter] Process error:', error);

            if (!clientDisconnected) {
              safeWrite({
                type: 'error',
                error: error.message,
              });

              if (!res.writableEnded) {
                res.end();
              }
            }

            resolve();
          });
        });
      });
    } catch (error) {
      console.error('❌ [ProviderInvocationRouter] Handler error:', error);

      // Send error as SSE event
      if (!res.headersSent && !res.writableEnded) {
        try {
          res.write(
            `data: ${JSON.stringify({
              type: 'error',
              error: error instanceof Error ? error.message : 'Unknown error',
            })}\n\n`
          );
        } catch (writeError) {
          console.warn(
            '⚠️ [ProviderInvocationRouter] Failed to send SSE error during exception handling:',
            writeError
          );
        }
      }

      if (!res.writableEnded) {
        res.end();
      }
    }
  };

  // Active sessions stream subscribers
  const activeSessionsStreamSubscribers = new Set<(sessions: any[]) => void>();

  // Helper to broadcast active sessions to all subscribers
  const broadcastActiveSessions = () => {
    const sessions = getActiveProviderInvocations();
    console.log(
      `📡 [ActiveSessionsStream] Broadcasting to ${activeSessionsStreamSubscribers.size} subscribers, ${sessions.length} sessions`
    );
    for (const subscriber of activeSessionsStreamSubscribers) {
      try {
        subscriber(sessions);
      } catch (error) {
        console.warn('⚠️ [ActiveSessionsStream] Failed to send to subscriber:', error);
      }
    }
  };

  // Set up callback to broadcast when active sessions change
  setActiveSessionsChangeCallback(broadcastActiveSessions);

  baseRouter.registerRoutes([
    {
      path: '/active/stream',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        // BaseRouter already applies and flushes SSE headers, so simply start streaming payloads.
        console.log('✅ [ActiveSessionsStream] Client connected');

        // Send initial list of active sessions
        const initialSessions = getActiveProviderInvocations();
        res.write(`data: ${JSON.stringify({ type: 'sessions', sessions: initialSessions })}\n\n`);

        // Create subscriber for updates
        const subscriber = (sessions: any[]) => {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ type: 'sessions', sessions })}\n\n`);
          }
        };

        activeSessionsStreamSubscribers.add(subscriber);

        // Handle client disconnect
        req.on('close', () => {
          console.log('🔌 [ActiveSessionsStream] Client disconnected');
          activeSessionsStreamSubscribers.delete(subscriber);
        });
      },
      streaming: true,
    },
    {
      path: '/sessions/:sessionId/events/stream',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const { sessionId } = req.params;

        if (!sessionId) {
          res.status(400).json({ success: false, error: 'Session ID is required' });
          return;
        }

        // Find the active session
        const activeSessions = getActiveProviderInvocations();
        const session = activeSessions.find(s => s.sessionId === sessionId);

        if (!session) {
          res.status(404).json({
            success: false,
            error: `No active session found with ID: ${sessionId}`,
          });
          return;
        }

        // Note: BaseRouter already sets SSE headers for streaming: true endpoints
        console.log(`✅ [SessionEventsStream] Client connected to session: ${sessionId}`);

        // Create event writer
        const writeEvent = (event: Record<string, unknown>) => {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(event)}\n\n`);
          }
        };

        // Subscribe to the session's stream
        const subscribed = addSubscriber(session.streamId, writeEvent);
        if (!subscribed) {
          console.log(
            `⚠️ [SessionEventsStream] Failed to subscribe to stream: ${session.streamId}`
          );
          res.write(
            `data: ${JSON.stringify({ type: 'error', error: 'Failed to subscribe to session events' })}\n\n`
          );
          res.end();
          return;
        }

        console.log(
          `✅ [SessionEventsStream] Subscribed to stream: ${session.streamId} for session: ${sessionId}`
        );

        // Send acknowledgment
        writeEvent({ type: 'connected', sessionId, streamId: session.streamId });

        // Handle client disconnect
        let clientDisconnected = false;
        const handleDisconnect = () => {
          if (clientDisconnected) return;
          clientDisconnected = true;
          console.log(`🔌 [SessionEventsStream] Client disconnected from session: ${sessionId}`);
          removeSubscriber(session.streamId, writeEvent);
        };

        req.on('close', handleDisconnect);
        req.on('aborted', handleDisconnect);
        res.on('close', handleDisconnect);
      },
      streaming: true,
    },
    {
      path: '/:agentId/stream',
      method: 'POST',
      handler: executeInvocationHandler,
      streaming: true,
    },
    {
      path: '/streams/:streamId/cancel',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const { streamId } = req.params ?? {};
        if (!streamId) {
          res.status(400).json({ success: false, error: 'Stream ID is required' });
          return;
        }

        const killed = killProviderInvocation(streamId, 'SIGTERM');
        res.json({ success: killed });
      },
    },
    {
      path: '/sessions/:sessionId/cancel',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const { sessionId } = req.params ?? {};
        if (!sessionId) {
          res.status(400).json({ success: false, error: 'Session ID is required' });
          return;
        }

        const agentIdParam =
          typeof req.query?.agentId === 'string' ? (req.query.agentId as string).trim() : undefined;

        await finalizeSessionStreamsBeforeCancel({
          sessionId,
          agentId: agentIdParam,
          browserService,
          desktopService,
          desktopCapturerService,
          terminalService,
          storageManager,
        });

        const killed = killProcessBySessionId(sessionId, 'SIGTERM');
        // Always return success=true if session doesn't exist or was already killed
        // The goal is achieved either way (session is not running)
        res.json({ success: true, wasRunning: killed });
      },
    },
  ]);

  return baseRouter.getRouter();
}

interface FinalizeSessionStreamsParams {
  sessionId: string;
  agentId?: string;
  browserService?: BrowserService;
  desktopService?: DesktopService;
  desktopCapturerService?: DesktopCapturerService;
  terminalService?: TerminalService;
  storageManager: FileStorageManager;
}

const finalizeSessionStreamsBeforeCancel = async ({
  sessionId,
  agentId,
  browserService,
  desktopService,
  desktopCapturerService,
  terminalService,
  storageManager,
}: FinalizeSessionStreamsParams): Promise<void> => {
  if (!agentId) {
    return;
  }

  // Finalize browser recordings so that replays are available when hydrating the session later
  if (browserService) {
    try {
      const recordingInfo = await browserService.finalizeSessionReplay(sessionId, agentId);
      await promoteBrowserStreamsToReplay(storageManager, agentId, sessionId, recordingInfo);
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationRouter] Failed to finalize browser session ${sessionId}:`,
        error
      );
    }
  }

  // Stop desktop captures and mark streams as ended
  try {
    await finalizeDesktopStreams(
      storageManager,
      agentId,
      sessionId,
      desktopCapturerService,
      desktopService
    );
  } catch (error) {
    console.warn(
      `⚠️ [ProviderInvocationRouter] Failed to finalize desktop session ${sessionId}:`,
      error
    );
  }

  // Capture terminal backlog so the final transcript is preserved and marked as ended
  if (terminalService) {
    try {
      const terminalIds = terminalService.getTerminalIds(sessionId);

      for (const terminalId of terminalIds) {
        try {
          const backlog = await terminalService.getTerminalBacklogSnapshot(
            terminalId,
            sessionId,
            agentId
          );
          await finalizeTerminalStreams(
            storageManager,
            agentId,
            sessionId,
            terminalId,
            backlog
          );
        } catch (terminalError) {
          console.warn(
            `⚠️ [ProviderInvocationRouter] Failed to capture terminal backlog for ${terminalId}:`,
            terminalError
          );
        }
      }
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationRouter] Failed to capture terminal backlog for ${sessionId}:`,
        error
      );
    }
  }
};

const promoteBrowserStreamsToReplay = async (
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string,
  recordingInfo?: { recordingPath?: string; thumbnailPath?: string }
): Promise<void> => {
  const state = loadLiveStreamState(storageManager, agentId, sessionId);
  const entries = Object.entries(state).filter(([, entry]) => entry.streamType === 'browser');
  if (entries.length === 0) {
    return;
  }

  const statusMessage = 'App closed.';

  for (const [streamId, entry] of entries) {
    const snapshotResult = buildReplaySnapshot({
      streamType: 'browser',
      title: entry.title ?? 'Browser',
      toolName: entry.toolName ?? entry.title ?? 'Browser',
      statusWithoutRecording: 'ended',
      statusMessage,
      reason: 'session_cancelled',
      recordingInfo,
      existingMedia: entry.media,
      extraMetadata: {
        statusMessage,
        reason: 'session_cancelled',
      },
    });

    persistLiveStreamSnapshot(storageManager, agentId, sessionId, streamId, snapshotResult.update);
  }
};

const resolveDesktopMediaLocalPath = (
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string,
  media: Record<string, unknown> | null | undefined
): string | null => {
  if (!media || typeof media !== 'object') {
    return null;
  }

  const metadata =
    media.metadata && typeof media.metadata === 'object'
      ? (media.metadata as Record<string, unknown>)
      : null;

  const localPath = metadata && typeof metadata.localPath === 'string' ? metadata.localPath : null;
  if (localPath && fs.existsSync(localPath)) {
    return localPath;
  }

  const candidatePaths: (string | undefined)[] = [];

  if (typeof media.path === 'string') {
    candidatePaths.push(media.path);
  }
  if (metadata && typeof metadata.sessionAssetUri === 'string') {
    candidatePaths.push(metadata.sessionAssetUri as string);
  }

  for (const candidate of candidatePaths) {
    if (!candidate) {
      continue;
    }
    if (candidate.startsWith('file://')) {
      try {
        const hostPath = fileURLToPath(candidate);
        if (fs.existsSync(hostPath)) {
          return hostPath;
        }
      } catch {
        // ignore conversion errors
      }
      continue;
    }

    if (candidate.startsWith('aglit-session://')) {
      const relative = candidate.replace('aglit-session://', '');
      const segments = relative.split('/').filter(Boolean);
      const fullPath = storageManager.getFullFilePath(segments, { ensureParent: false });
      if (fs.existsSync(fullPath)) {
        return fullPath;
      }
      continue;
    }

    if (candidate.startsWith('/session-assets/')) {
      const [, , encodedAgent, encodedSession, ...rest] = candidate.split('/');
      if (encodedAgent && encodedSession && rest.length > 0) {
        const decodedAgent = decodeURIComponent(encodedAgent);
        const decodedSession = decodeURIComponent(encodedSession);
        const fullPath = storageManager.getFullFilePath(
          ['agents', decodedAgent, 'sessions', decodedSession, ...rest],
          { ensureParent: false }
        );
        if (fs.existsSync(fullPath)) {
          return fullPath;
        }
      }
    }
  }

  return null;
};

const finalizeDesktopStreams = async (
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string,
  desktopCapturerService?: DesktopCapturerService,
  desktopService?: DesktopService
): Promise<void> => {
  if (desktopCapturerService) {
    try {
      await desktopCapturerService.stopAllCaptures();
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationRouter] Failed to stop desktop captures for ${sessionId}:`,
        error
      );
    }
  }

  const state = loadLiveStreamState(storageManager, agentId, sessionId);
  const entries = Object.entries(state).filter(([, entry]) => {
    const streamType = entry.streamType;
    return streamType === 'app' || streamType === 'desktop';
  });
  if (entries.length === 0) {
    return;
  }

  for (const [streamId, entry] of entries) {
    const entryStreamType: 'app' | 'desktop' =
      entry.streamType === 'desktop' ? 'desktop' : 'app';
    const defaultLabel = entryStreamType === 'desktop' ? 'Desktop Stream' : 'App Stream';
    const statusMessage =
      entryStreamType === 'desktop'
        ? 'Desktop stream ended.'
        : 'App stream ended.';
    const existingMedia = entry.media as Record<string, unknown> | null | undefined;
    const fallbackMedia = existingMedia
      ? existingMedia
      : {
          kind: 'text' as const,
          text: statusMessage,
          label: entry.title ?? defaultLabel,
          format: 'plain',
          metadata: null,
        };

    let recordingInfo: { recordingPath?: string; thumbnailPath?: string } | null = null;
    if (desktopService) {
      const lastFramePath = resolveDesktopMediaLocalPath(
        storageManager,
        agentId,
        sessionId,
        existingMedia
      );
      try {
        recordingInfo = await desktopService.ensureDesktopRecordingAssetsFromImage(
          sessionId,
          agentId,
          streamId,
          lastFramePath
        );
      } catch (error) {
        console.warn(
          `⚠️ [ProviderInvocationRouter] Failed to finalize desktop recording for ${streamId}:`,
          error
        );
      }
    }

    const snapshotResult = buildReplaySnapshot({
      streamType: entryStreamType,
      title: entry.title ?? defaultLabel,
      toolName: entry.toolName ?? entry.title ?? defaultLabel,
      statusWithoutRecording: 'ended',
      statusMessage,
      reason: 'session_cancelled',
      recordingInfo: recordingInfo ?? undefined,
      existingMedia: existingMedia ?? fallbackMedia,
      extraMetadata: {
        statusMessage,
        reason: 'session_cancelled',
      },
    });

    persistLiveStreamSnapshot(storageManager, agentId, sessionId, streamId, snapshotResult.update);
  }
};

const finalizeTerminalStreams = async (
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string,
  terminalId: string | undefined,
  backlog: string
): Promise<void> => {
  const state = loadLiveStreamState(storageManager, agentId, sessionId);
  const entries = Object.entries(state).filter(([streamKey, entry]) => {
    if (entry.streamType !== 'terminal') {
      return false;
    }
    if (!terminalId) {
      return true;
    }

    const metadata = (entry.metadata as Record<string, unknown>) ?? {};
    const metaTerminalId =
      (metadata.terminalSessionId as string) ||
      ((metadata.terminal as Record<string, unknown>)?.['terminalSessionId'] as string) ||
      metadata.terminalStreamId;

    if (typeof metaTerminalId === 'string' && metaTerminalId.trim().length > 0) {
      return metaTerminalId.trim() === terminalId;
    }

    return streamKey.split(':').pop() === terminalId;
  });
  if (entries.length === 0) {
    return;
  }

  const statusMessage = 'Terminal exited.';
  const normalizedBacklog = backlog && backlog.trim().length > 0 ? backlog : undefined;

  for (const [streamId, entry] of entries) {
    const existingMedia = entry.media;
    let combinedMedia = existingMedia;

    if (normalizedBacklog) {
      if (combinedMedia && combinedMedia.kind === 'text') {
        combinedMedia = { ...combinedMedia, text: normalizedBacklog };
      } else {
        combinedMedia = {
          kind: 'text' as const,
          text: normalizedBacklog,
          label: entry.title ?? 'Terminal',
          format: 'plain',
          metadata: (combinedMedia && combinedMedia.metadata) || null,
        };
      }
    } else if (!combinedMedia) {
      combinedMedia = {
        kind: 'text' as const,
        text: statusMessage,
        label: entry.title ?? 'Terminal',
        format: 'plain',
        metadata: null,
      };
    }

    const snapshotResult = buildReplaySnapshot({
      streamType: 'terminal',
      title: entry.title ?? 'Terminal',
      toolName: entry.toolName ?? entry.title ?? 'Terminal',
      statusWithoutRecording: 'ended',
      statusMessage,
      reason: 'session_cancelled',
      existingMedia: combinedMedia,
      extraMetadata: {
        statusMessage,
        reason: 'session_cancelled',
      },
    });

    persistLiveStreamSnapshot(storageManager, agentId, sessionId, streamId, snapshotResult.update);
  }
};
const liveStreamStateCache = new Map<
  string,
  Record<
    string,
    {
      streamId: string;
      streamType: 'browser' | 'app' | 'desktop' | 'terminal' | 'other';
      title: string;
      toolName?: string | null;
      status?: 'running' | 'ended' | 'completed' | 'error';
      updatedAt?: number;
      media:
        | {
            kind: 'text';
            text: string;
            label?: string | null;
            format?: string;
            metadata?: Record<string, unknown> | null;
          }
        | {
            kind: 'image' | 'video';
            path: string;
            mimeType?: string;
            label?: string | null;
            metadata?: Record<string, unknown> | null;
          };
    }
  >
>();

const formatToExtension = (format?: string | null): string => {
  if (!format) {
    return 'png';
  }
  const normalized = format.toLowerCase();
  if (normalized === 'jpg') {
    return 'jpg';
  }
  if (normalized === 'jpeg') {
    return 'jpg';
  }
  if (normalized === 'png') {
    return 'png';
  }
  if (normalized === 'webp') {
    return 'webp';
  }
  if (normalized.startsWith('video/')) {
    return normalized.split('/')[1] || 'mp4';
  }
  return normalized;
};

const formatToMimeType = (format?: string | null): string => {
  if (!format) {
    return 'image/png';
  }
  const normalized = format.toLowerCase();
  if (normalized.startsWith('image/')) {
    return normalized;
  }
  if (normalized.startsWith('video/')) {
    return normalized;
  }
  if (normalized === 'jpg' || normalized === 'jpeg') {
    return 'image/jpeg';
  }
  if (normalized === 'png') {
    return 'image/png';
  }
  if (normalized === 'webp') {
    return 'image/webp';
  }
  return `image/${normalized}`;
};

const getLiveStreamStatePaths = (manager: FileStorageManager, agent: string, session: string) => {
  const baseDir = manager.getFullFilePath(['agents', agent, 'sessions', session, 'live-streams'], {
    ensureDirectory: true,
  });
  const statePath = path.join(baseDir, 'state.json');
  return { baseDir, statePath };
};

const loadLiveStreamState = (manager: FileStorageManager, agent: string, session: string) => {
  const cacheKey = `${agent}:${session}`;
  if (liveStreamStateCache.has(cacheKey)) {
    return liveStreamStateCache.get(cacheKey)!;
  }

  const { statePath } = getLiveStreamStatePaths(manager, agent, session);
  if (!fs.existsSync(statePath)) {
    const empty: Record<string, any> = {};
    liveStreamStateCache.set(cacheKey, empty);
    return empty;
  }

  try {
    const raw = fs.readFileSync(statePath, 'utf-8');
    const parsed = raw.trim() ? (JSON.parse(raw) as Record<string, any>) : {};
    liveStreamStateCache.set(cacheKey, parsed);
    return parsed;
  } catch (error) {
    console.warn(
      `⚠️ [ProviderInvocationRouter] Failed to read live stream state for ${agent}/${session}:`,
      error
    );
    const empty: Record<string, any> = {};
    liveStreamStateCache.set(cacheKey, empty);
    return empty;
  }
};

const writeLiveStreamState = (
  manager: FileStorageManager,
  agent: string,
  session: string,
  state: Record<string, any>
) => {
  try {
    const { statePath } = getLiveStreamStatePaths(manager, agent, session);
    enqueueFileWrite(
      `state:${statePath}`,
      async () => {
        const tmpPath = `${statePath}.${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
        const serialized = JSON.stringify(state, null, 2);
        await fs.promises.writeFile(tmpPath, serialized, 'utf-8');
        await fs.promises.rename(tmpPath, statePath);
      },
      error => {
        console.warn(
          `⚠️ [ProviderInvocationRouter] Failed to persist live stream state for ${agent}/${session}:`,
          error
        );
      }
    );
  } catch (error) {
    console.warn(
      `⚠️ [ProviderInvocationRouter] Failed to persist live stream state for ${agent}/${session}:`,
      error
    );
  }
};

const MAX_LIVE_STREAM_TEXT_LENGTH = 20000;

const persistLiveStreamSnapshot = (
  manager: FileStorageManager,
  agent: string,
  session: string,
  streamId: string,
  update: {
    streamType?: 'browser' | 'app' | 'desktop' | 'terminal' | 'annotation' | 'other';
    title?: string;
    toolName?: string | null;
    status?: 'running' | 'ended' | 'completed' | 'error';
    updatedAt?: number;
    recordingPath?: string;
    thumbnailPath?: string;
    media?:
      | {
          kind: 'text';
          text: string;
          label?: string | null;
          format?: string;
          metadata?: Record<string, unknown> | null;
        }
      | {
          kind: 'image' | 'video';
          path: string;
          mimeType?: string;
          label?: string | null;
          metadata?: Record<string, unknown> | null;
        };
    type?: string;
    interaction?: StreamInteractionDefinition | null;
  }
) => {
  try {
    const state = loadLiveStreamState(manager, agent, session);
    const existing = state[streamId] || {};
    const next = {
      streamId,
      streamType: update.streamType ?? existing.streamType ?? update.type ?? 'other',
      title: update.title ?? existing.title ?? 'Live Stream',
      toolName: update.toolName !== undefined ? update.toolName : (existing.toolName ?? null),
      status: update.status ?? existing.status ?? 'running',
      updatedAt: update.updatedAt ?? Date.now(),
      recordingPath: update.recordingPath ?? existing.recordingPath ?? null,
      thumbnailPath: update.thumbnailPath ?? existing.thumbnailPath ?? null,
      media: update.media ?? existing.media,
      interaction:
        update.interaction !== undefined
          ? (update.interaction ?? null)
          : ((existing.interaction as StreamInteractionDefinition | null | undefined) ?? null),
    };

    if (
      update.media &&
      update.media.kind === 'text' &&
      existing.media &&
      existing.media.kind === 'text'
    ) {
      const combinedText = [existing.media.text, update.media.text]
        .filter(text => typeof text === 'string' && text.length > 0)
        .join('\n');
      const trimmedText =
        typeof combinedText === 'string' && combinedText.length > MAX_LIVE_STREAM_TEXT_LENGTH
          ? combinedText.slice(-MAX_LIVE_STREAM_TEXT_LENGTH)
          : combinedText;
      next.media = {
        kind: 'text',
        text: trimmedText,
        label: update.media.label ?? existing.media.label ?? null,
        format: update.media.format ?? existing.media.format ?? 'plain',
        metadata: {
          ...(existing.media.metadata ?? {}),
          ...(update.media.metadata ?? {}),
        },
      };
    }

    if (!next.media) {
      return;
    }

    if (
      next.media &&
      next.media.kind === 'text' &&
      typeof next.media.text === 'string' &&
      next.media.text.length > MAX_LIVE_STREAM_TEXT_LENGTH
    ) {
      const textMedia = next.media;
      next.media = {
        ...textMedia,
        text: textMedia.text.slice(-MAX_LIVE_STREAM_TEXT_LENGTH),
      };
    }

    if (streamId.startsWith(`${session}:terminal_`)) {
      const aggregatedStreamId = `${session}:terminal`;
      if (aggregatedStreamId !== streamId && aggregatedStreamId in state) {
        delete state[aggregatedStreamId];
      }
    }

    state[streamId] = next;
    liveStreamStateCache.set(`${agent}:${session}`, state);
    writeLiveStreamState(manager, agent, session, state);

    // Propagate snapshot to remote access mapping for Anywhere Access / remote chat
    try {
      console.log(
        `[RemoteAccessTest] container has RemoteAccessService: ${container.isRegistered('RemoteAccessService')}, env=${process.env.AGLIT_ALLOW_LOCAL_REMOTE_CHAT}`
      );

      if (container.isRegistered('RemoteAccessService')) {
        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
        const snapshot = convertLiveStreamToPersistedSnapshot(session, streamId, next);
        console.log(
          `[RemoteAccessTest] convertLiveStreamToPersistedSnapshot stream=${streamId} ` +
            `type=${next.streamType} media=${next.media?.kind ?? 'unknown'} ` +
            `snapshot=${snapshot ? 'yes' : 'no'} env=${process.env.AGLIT_ALLOW_LOCAL_REMOTE_CHAT}`
        );

        if (snapshot) {
          const updates: StreamSnapshotUpdates = {};
          const streamType = (next.streamType ?? 'other') as string;
          console.log(
            `🛰️ [RemoteAccessTest] Snapshot candidate ${streamId} type=${streamType} session=${session}`
          );
          if (streamType === 'terminal') {
            updates.terminalSnapshots = { [streamId]: snapshot };
          } else if (streamType === 'browser' || streamType === 'app' || streamType === 'desktop') {
            updates.browserSnapshots = { [streamId]: snapshot };
          } else if (
            streamType === 'annotation' &&
            (snapshot.kind === 'image' || snapshot.kind === 'video')
          ) {
            updates.browserSnapshots = { [streamId]: snapshot };
          }
          if (session && session.trim().length > 0) {
            updates.sessionId = session.trim();
          }
          if (updates.browserSnapshots || updates.terminalSnapshots) {
            void remoteAccessService.updateStreamSnapshots(agent, updates).catch(error => {
              if (process.env.NODE_ENV !== 'production') {
                console.warn(
                  `⚠️ [RemoteAccess] Failed to sync stream snapshot for ${agent}/${streamId}:`,
                  error instanceof Error ? error.message : error
                );
              }
            });
          }
        }
      }
    } catch (syncError) {
      if (process.env.NODE_ENV !== 'production') {
        console.warn(
          '⚠️ [RemoteAccess] Snapshot sync error:',
          syncError instanceof Error ? syncError.message : syncError
        );
      }
    }
  } catch (error) {
    console.warn(
      `⚠️ [ProviderInvocationRouter] Failed to update live stream snapshot for ${agent}/${session}/${streamId}:`,
      error
    );
  }
};

const convertLiveStreamToPersistedSnapshot = (
  sessionId: string,
  streamId: string,
  snapshot: {
    streamType: string;
    title?: string;
    status: string;
    updatedAt: number;
    media?:
      | {
          kind: 'text';
          text: string;
          label?: string | null;
          format?: string;
          metadata?: Record<string, unknown> | null;
        }
      | {
          kind: 'image' | 'video';
          path: string;
          mimeType?: string;
          label?: string | null;
          metadata?: Record<string, unknown> | null;
        };
    interaction?: StreamInteractionDefinition | null;
  }
): PersistedStreamSnapshot | null => {
  if (!snapshot.media) {
    return null;
  }

  const base: PersistedStreamSnapshot = {
    kind: snapshot.media.kind,
    label: snapshot.media.label ?? snapshot.title ?? null,
    metadata:
      snapshot.media.metadata && typeof snapshot.media.metadata === 'object'
        ? { ...snapshot.media.metadata }
        : null,
    updatedAt: snapshot.updatedAt,
    streamId,
    sessionId,
    interaction: snapshot.interaction ?? null,
  };

  if (snapshot.media.kind === 'text') {
    return {
      ...base,
      kind: 'text',
      text: snapshot.media.text,
      format:
        typeof snapshot.media.format === 'string'
          ? (snapshot.media.format as PersistedStreamSnapshot['format'])
          : undefined,
    };
  }

  const srcPath = snapshot.media.path?.trim();
  if (!srcPath) {
    return null;
  }

  return {
    ...base,
    kind: snapshot.media.kind,
    src: srcPath,
    mimeType: snapshot.media.mimeType ?? null,
  };
};

const persistFrameAsset = (
  manager: FileStorageManager,
  agent: string,
  session: string,
  streamId: string,
  format: string | undefined,
  base64Data: string
): { path: string; mimeType: string; localPath: string } | null => {
  try {
    if (!base64Data || typeof base64Data !== 'string') {
      return null;
    }
    const extension = formatToExtension(format);
    const mimeType = formatToMimeType(format);
    const sanitized = sanitizeStreamId(streamId);
    const fileName = `${sanitized}.${extension}`;
    const { baseDir } = getLiveStreamStatePaths(manager, agent, session);
    const assetPath = path.join(baseDir, fileName);
    enqueueFileWrite(
      `frame:${assetPath}`,
      async () => {
        await fs.promises.mkdir(path.dirname(assetPath), { recursive: true });
        const buffer = Buffer.from(base64Data, 'base64');
        await fs.promises.writeFile(assetPath, buffer);
      },
      error => {
        console.warn(
          `⚠️ [ProviderInvocationRouter] Failed to persist live stream frame for ${agent}/${session}/${streamId}:`,
          error
        );
      }
    );
    const sessionUri = `aglit-session://agents/${agent}/sessions/${session}/live-streams/${fileName}`;
    return { path: sessionUri, mimeType, localPath: assetPath };
  } catch (error) {
    console.warn(
      `⚠️ [ProviderInvocationRouter] Failed to persist live stream frame for ${agent}/${session}/${streamId}:`,
      error
    );
    return null;
  }
};
