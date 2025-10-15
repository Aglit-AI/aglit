import analyticsService from '@/analytics';
import { normalizeSessionProvider } from '@/utils/provider';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  AgentConfig,
  SessionConversation,
  SessionPausedAction,
  ToolExecutionRecord,
  ToolName,
} from '@aglit-ai/types';
import { Play, X } from 'lucide-react';

import api from '../../hooks/api';
import { streamProviderInvocation } from '../../hooks/useProviderInvocationStream';
import { useToast } from '../../hooks/useToast';
import { ToolTestModal } from '../../pages/tools/ToolTestModal';
import { useAgentStore } from '../../stores/agentStore';
import { DelegationRecord, useDelegationStore } from '../../stores/delegationStore';
import { useSessionNavigationStore } from '../../stores/sessionNavigationStore';
import {
  type ActiveSessionMetadata,
  type LiveStreamEntry,
  type LiveStreamMedia as StoreLiveStreamMedia,
  useSessionStreamingStore,
} from '../../stores/sessionStreamingStore';
import { MCPTool } from '../../types/toolTypes';
import { ensureAskPrefix } from '../../utils/messagePrefix';
import { resolveSessionAssetSrc } from '../../utils/sessionAssetUtils';
import { dedupeSessionToolExecutions, dedupeToolExecutions } from '../../utils/toolExecutionUtils';
import { Dialog } from '../Dialog';
import { AgentHighlight, BuilderHighlight, ToolHighlight } from '../LiveTestPanel';
import { SessionPublishDialog } from './SessionPublishDialog';
import { SessionViewerDialog } from './SessionViewerDialog';

type Provider = 'claude' | 'codex';

type BuilderType = 'agent' | 'tool';

type ImprovementRequestOptions = {
  additionalNotes: string;
  startDirectory: string | null;
};

interface AgentImprovementSessionState {
  isOpen: boolean;
  initialMessage: string;
  provider: Provider;
  enhancementTarget: {
    id: string;
    name: string;
    description?: string | null;
    version?: number | null;
    updatedAt?: string | null;
    summaryTitle?: string;
  } | null;
}

type StreamMedia =
  | {
      kind: 'image';
      src: string;
      mimeType: string;
      label?: string | null;
      metadata?: Record<string, any> | null;
    }
  | {
      kind: 'video';
      src: string;
      mimeType: string;
      label?: string | null;
      metadata?: Record<string, any> | null;
    }
  | {
      kind: 'text';
      text: string;
      label?: string | null;
      metadata?: Record<string, any> | null;
      format?: 'plain' | 'ansi' | 'markdown';
    };

const BROWSER_STREAM_DEFAULT_LABEL = 'Browser';
const TERMINAL_STREAM_DEFAULT_LABEL = 'Terminal';

const getBrowserStreamId = (sessionId: string): string => `${sessionId}:browser-live`;
const getTerminalStreamId = (sessionId: string): string => `${sessionId}:terminal-live`;

const resolveStreamSessionId = (payload: any, fallback?: string | null): string | null => {
  if (payload && typeof payload === 'object') {
    const candidateSources: Array<unknown> = [
      payload.sessionId,
      payload.session_id,
      payload.data?.sessionId,
      payload.data?.session_id,
      payload.metadata?.sessionId,
      payload.metadata?.session_id,
    ];
    for (const candidate of candidateSources) {
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    }
  }
  if (fallback && fallback.trim().length > 0) {
    return fallback.trim();
  }
  return null;
};

const extractSessionIdFromSegments = (segments: string[]): string | null => {
  if (segments.length >= 4 && segments[0] === 'agents' && segments[2] === 'sessions') {
    return segments[3];
  }
  if (segments.length >= 3 && segments[0] === 'session-assets') {
    return segments[2];
  }
  if (segments.length >= 2 && segments[0] === 'sessions') {
    return segments[1];
  }
  if (segments.length >= 2 && segments[0] === 'agents') {
    const sessionsIndex = segments.indexOf('sessions');
    if (sessionsIndex >= 0 && sessionsIndex + 1 < segments.length) {
      return segments[sessionsIndex + 1];
    }
  }
  return null;
};

const extractSessionIdFromCandidate = (candidate?: unknown): string | null => {
  if (typeof candidate !== 'string') {
    return null;
  }

  const trimmed = candidate.trim();
  if (!trimmed) {
    return null;
  }

  const normalizeAndExtract = (value: string): string | null => {
    const segments = value.split(/[\\/]/).filter(Boolean);
    if (segments.length === 0) {
      return null;
    }
    const sessionId = extractSessionIdFromSegments(segments);
    return sessionId ? sessionId.trim() : null;
  };

  const stripSchemes = (value: string) =>
    value
      .replace(/^aglit-session:\/\//i, '')
      .replace(/^session-assets:\/\//i, '')
      .replace(/^https?:\/\/[^/]+/i, '');

  if (trimmed.startsWith('~/.aglit-ai') || trimmed.startsWith('/~/.aglit-ai')) {
    const normalized = trimmed.replace(/^\/?~\/\.aglit-ai\/?/, '');
    const result = normalizeAndExtract(normalized);
    if (result) {
      return result;
    }
  }

  if (trimmed.includes('/session-assets/')) {
    const match = trimmed.match(/\/session-assets\/([^/]+)\/([^/]+)/i);
    if (match && match[2]) {
      try {
        return decodeURIComponent(match[2]);
      } catch {
        return match[2];
      }
    }
  }

  const stripped = stripSchemes(trimmed);
  if (stripped !== trimmed) {
    const result = normalizeAndExtract(stripped);
    if (result) {
      return result;
    }
  }

  const result = normalizeAndExtract(trimmed.startsWith('/') ? trimmed.slice(1) : trimmed);
  return result;
};

interface ParsedFrameMedia {
  kind: 'image' | 'video';
  src: string;
  mimeType: string;
  label: string | null;
  updatedAt: number;
}

interface PersistedStreamSnapshotPayload {
  kind: 'image' | 'video' | 'text';
  src?: string | null;
  mimeType?: string | null;
  text?: string | null;
  format?: 'plain' | 'ansi' | 'markdown';
  label?: string | null;
  updatedAt?: number | null;
  streamId?: string | null;
  sessionId?: string | null;
  metadata?: Record<string, any> | null;
}

const parseBrowserStreamFrame = (payload: any): ParsedFrameMedia | null => {
  const rawFrame =
    typeof payload?.frame === 'string'
      ? payload.frame
      : typeof payload?.data === 'string'
        ? payload.data
        : null;
  if (!rawFrame) {
    return null;
  }

  const format =
    typeof payload?.format === 'string' && payload.format.trim().length > 0
      ? payload.format.trim().toLowerCase()
      : 'jpeg';
  const isVideo = format.startsWith('video');
  const mimeType = isVideo
    ? format
    : format === 'png'
      ? 'image/png'
      : format === 'jpg' || format === 'jpeg'
        ? 'image/jpeg'
        : `image/${format}`;
  const src = `data:${mimeType};base64,${rawFrame}`;
  const updatedAt =
    typeof payload?.metadata?.receivedAt === 'number'
      ? payload.metadata.receivedAt
      : typeof payload?.metadata?.timestamp === 'number'
        ? payload.metadata.timestamp
        : Date.now();
  const label =
    typeof payload?.toolName === 'string' && payload.toolName.trim().length > 0
      ? payload.toolName.trim()
      : null;

  return {
    kind: isVideo ? 'video' : 'image',
    src,
    mimeType,
    label,
    updatedAt,
  };
};

const toStoreLiveStreamMedia = (
  media: StreamMedia | null | undefined
): StoreLiveStreamMedia | null => {
  if (!media) {
    return null;
  }
  if (media.kind === 'text') {
    return {
      kind: 'text',
      text: media.text,
      label: media.label ?? null,
      format: media.format,
      metadata: media.metadata ?? null,
    };
  }
  return {
    kind: media.kind,
    src: media.src,
    mimeType: media.mimeType,
    label: media.label ?? null,
    metadata: media.metadata ?? null,
  };
};

const decodeEscapedInput = (value: string): string =>
  value
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\r/g, '\r')
    .replace(/\\x([0-9a-fA-F]{2})/g, (_: string, hex: string) =>
      String.fromCharCode(parseInt(hex, 16))
    )
    .replace(/[\u0000-\u001F\u007F]/g, char => {
      const code = char.charCodeAt(0);
      if (code === 0x0a || code === 0x0d || code === 0x09) {
        return char;
      }
      if (code === 0x03) {
        return '^C';
      }
      const caret = String.fromCharCode((code + 64) % 128);
      return `^${caret}`;
    });

const extractCommandText = (payload: any): string => {
  if (payload?.arguments) {
    if (typeof payload.arguments.command === 'string') {
      return payload.arguments.command;
    }
    if (typeof payload.arguments.text_to_be_typed === 'string') {
      return decodeEscapedInput(payload.arguments.text_to_be_typed);
    }
  }
  if (typeof payload?.command === 'string') {
    return payload.command;
  }
  return '';
};

const stylizeFilesystemOutput = (command: string, text: string): string => {
  const normalizedCommand = command.toLowerCase();
  const shouldStyle =
    normalizedCommand.includes('ls') ||
    normalizedCommand.startsWith('dir') ||
    normalizedCommand.includes('tree');
  if (!shouldStyle) {
    return text;
  }

  return text
    .split('\n')
    .map(line => {
      if (!line.trim()) {
        return line;
      }
      return line.replace(/\S+/g, token => {
        if (token.includes('\u001b')) {
          return token;
        }
        if (token === '.' || token === '..') {
          return `${ANSI_DIM}${token}${ANSI_RESET}`;
        }
        if (token.endsWith('/') || token.endsWith('@')) {
          return `${ANSI_DIR}${token}${ANSI_RESET}`;
        }
        if (token.endsWith('*')) {
          return `${ANSI_EXEC}${token}${ANSI_RESET}`;
        }
        if (token.startsWith('.')) {
          return `${ANSI_DOTFILE}${token}${ANSI_RESET}`;
        }
        if (!token.includes('.') && !token.includes(':') && token !== '-' && token !== '--') {
          return `${ANSI_DIR}${token}${ANSI_RESET}`;
        }
        return token;
      });
    })
    .join('\n');
};

const formatToolDisplayName = (toolName?: string | null): string => {
  if (!toolName) {
    return 'Tool Execution';
  }
  const cleaned = toolName
    .replace(/^1p[_-]/, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  return cleaned
    .split(' ')
    .filter(Boolean)
    .map(token => token.charAt(0).toUpperCase() + token.slice(1))
    .join(' ');
};

const COMMAND_KEYWORDS = [
  'terminal',
  'command',
  'shell',
  'bash',
  'powershell',
  'cmd',
  'sh',
  'zsh',
  'exec',
  'execute',
  'python',
  'ls',
  'tree',
];

const ANSI_RESET = '\u001b[0m';
const ANSI_PROMPT = '\u001b[38;5;111m';
const ANSI_DIM = '\u001b[38;5;242m';
const ANSI_ERROR = '\u001b[38;5;203m';
const ANSI_DIR = '\u001b[38;5;75m';
const ANSI_DOTFILE = '\u001b[38;5;102m';
const ANSI_EXEC = '\u001b[38;5;208m';

const shouldStreamToolEvent = (
  toolName?: string | null,
  metadata?: Record<string, any> | null | undefined
): boolean => {
  const normalized = typeof toolName === 'string' ? toolName.toLowerCase() : '';
  const sourceRaw =
    typeof metadata?.source === 'string'
      ? metadata.source.toLowerCase()
      : typeof metadata?.provider === 'string'
        ? metadata.provider.toLowerCase()
        : '';

  const hasCommandKeyword = normalized
    ? COMMAND_KEYWORDS.some(keyword => normalized.includes(keyword))
    : false;
  const sourceHasCommandKeyword = sourceRaw
    ? COMMAND_KEYWORDS.some(keyword => sourceRaw.includes(keyword))
    : false;
  const includesTerminalHint =
    normalized.includes('terminal') ||
    normalized.includes('shell') ||
    normalized.includes('cli') ||
    hasCommandKeyword;
  const isFirstParty = normalized.startsWith('1p_');
  const includesBrowser = normalized.includes('browser');

  if (isFirstParty || includesTerminalHint || sourceHasCommandKeyword || hasCommandKeyword) {
    return true;
  }

  if (includesBrowser) {
    return false;
  }

  if (sourceRaw && sourceRaw.includes('mcp')) {
    return hasCommandKeyword || sourceHasCommandKeyword;
  }

  return Boolean(sourceRaw);
};

const summarizeArguments = (args: unknown): string | null => {
  if (!args || typeof args !== 'object') {
    return null;
  }

  if (
    'text_to_be_typed' in (args as Record<string, any>) &&
    typeof (args as any).text_to_be_typed === 'string'
  ) {
    return decodeEscapedInput((args as any).text_to_be_typed as string);
  }

  if ('command' in (args as Record<string, any>) && typeof (args as any).command === 'string') {
    return (args as any).command as string;
  }

  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
};

const sanitizeOutputText = (value: string): string =>
  value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

const extractToolOutputText = (result: unknown): string | null => {
  if (!result) {
    return null;
  }

  if (typeof result === 'string') {
    return sanitizeOutputText(result);
  }

  if (Array.isArray(result)) {
    const segments = result
      .map(entry => (typeof entry === 'string' ? entry : null))
      .filter((entry): entry is string => Boolean(entry));
    if (segments.length > 0) {
      return sanitizeOutputText(segments.join('\n'));
    }
    return null;
  }

  if (typeof result === 'object') {
    const data = result as Record<string, any>;
    const terminalMeta = data._meta?.terminal ?? data.terminal ?? data.metadata?.terminal;
    if (terminalMeta) {
      if (typeof terminalMeta.rawOutput === 'string' && terminalMeta.rawOutput.trim()) {
        return sanitizeOutputText(terminalMeta.rawOutput);
      }
      if (typeof terminalMeta.output === 'string' && terminalMeta.output.trim()) {
        return sanitizeOutputText(terminalMeta.output);
      }
    }

    if (typeof data.output === 'string' && data.output.trim()) {
      return sanitizeOutputText(data.output);
    }
    if (typeof data.stdout === 'string' && data.stdout.trim()) {
      return sanitizeOutputText(data.stdout);
    }

    if (Array.isArray(data.content)) {
      const textSegments = data.content
        .map((item: any) => {
          if (item && typeof item === 'object') {
            if (typeof item.text === 'string') {
              return item.text;
            }
            if (typeof item.output === 'string') {
              return item.output;
            }
          }
          return null;
        })
        .filter((entry): entry is string => Boolean(entry));
      if (textSegments.length > 0) {
        return sanitizeOutputText(textSegments.join('\n'));
      }
    }

    if (typeof data.text === 'string') {
      return sanitizeOutputText(data.text);
    }

    try {
      return JSON.stringify(result, null, 2);
    } catch {
      return String(result);
    }
  }

  return null;
};

const limitTextLength = (value: string, maxLength = 6000): string => {
  if (value.length <= maxLength) {
    return value;
  }
  return value.slice(value.length - maxLength);
};

const buildToolStreamId = (sessionId: string, payload: any): string => {
  const toolId =
    typeof payload?.id === 'string' && payload.id
      ? payload.id
      : typeof payload?.metadata?.callId === 'string' && payload.metadata.callId
        ? payload.metadata.callId
        : typeof payload?.toolName === 'string'
          ? payload.toolName
          : `tool-${Date.now()}`;
  return `${sessionId}:tool:${toolId}`;
};

interface ToolStreamUpdateParams {
  sessionId: string;
  payload: any;
  phase: 'start' | 'complete' | 'error';
  result?: any;
  errorText?: string;
  updateLiveStream: (sessionId: string, entry: LiveStreamEntry | null) => void;
  markSessionActive: (sessionId: string, metadata?: ActiveSessionMetadata) => void;
  setShowStreamsPanel?: (value: boolean) => void;
  allowTerminalStreaming?: boolean;
}

interface ToolStreamUpdateResult {
  streamId: string;
  entry: LiveStreamEntry;
  isTerminalStream: boolean;
}

const appendToolStreamUpdate = ({
  sessionId,
  payload,
  phase,
  result,
  errorText,
  updateLiveStream,
  markSessionActive,
  setShowStreamsPanel,
  allowTerminalStreaming,
}: ToolStreamUpdateParams): ToolStreamUpdateResult | null => {
  if (!sessionId || !payload) {
    return null;
  }

  const toolName =
    (typeof payload.toolName === 'string' && payload.toolName) ||
    (typeof payload.name === 'string' && payload.name) ||
    '';

  const canStream = shouldStreamToolEvent(toolName, payload.metadata);
  const streamId = canStream
    ? getTerminalStreamId(sessionId)
    : buildToolStreamId(sessionId, payload);
  const storeState = useSessionStreamingStore.getState();
  const existing = storeState.liveStreams[sessionId]?.[streamId];
  const activeEntry = storeState.activeSessions[sessionId];
  const isTerminalStream = canStream;

  if (isTerminalStream && allowTerminalStreaming === false) {
    return null;
  }

  if (canStream) {
    const sessionStreams = storeState.liveStreams[sessionId];
    if (sessionStreams) {
      const staleStreamIds = Object.keys(sessionStreams).filter(
        id => id.startsWith(`${sessionId}:tool:`) && id !== streamId
      );
      if (staleStreamIds.length > 0) {
        const clearLiveStream = useSessionStreamingStore.getState().clearLiveStream;
        staleStreamIds.forEach(staleId => {
          clearLiveStream(sessionId, staleId);
        });
      }
    }
  }

  if (!canStream && !existing) {
    return null;
  }

  const friendlyName = formatToolDisplayName(toolName);
  const existingText = existing && existing.media?.kind === 'text' ? existing.media.text : '';
  const commandText = extractCommandText(payload);

  const segments: string[] = [];

  if (phase === 'start') {
    const summary = summarizeArguments(payload.arguments);
    if (canStream) {
      if (summary) {
        segments.push(`${ANSI_PROMPT}❯ ${sanitizeOutputText(summary).trimEnd()}${ANSI_RESET}`);
      } else {
        segments.push(`${ANSI_PROMPT}❯ ${friendlyName}${ANSI_RESET}`);
      }
    } else if (summary) {
      const normalized = sanitizeOutputText(summary).trimEnd();
      segments.push(`▶ ${friendlyName}`);
      segments.push(`\`\`\`\n${normalized}\n\`\`\``);
    } else {
      segments.push(`▶ ${friendlyName} started`);
    }
  } else if (phase === 'complete') {
    const outputText = result ? extractToolOutputText(result) : null;
    if (canStream) {
      if (outputText && outputText.trim()) {
        let normalized = sanitizeOutputText(outputText).trimEnd();
        normalized = stylizeFilesystemOutput(commandText, normalized);
        segments.push(normalized);
      } else {
        segments.push(`${ANSI_DIM}⎯⎯ (no output)${ANSI_RESET}`);
      }
    } else if (outputText && outputText.trim()) {
      const normalized = sanitizeOutputText(outputText).trimEnd();
      segments.push(`⏹ ${friendlyName} output\n`);
      segments.push(`\`\`\`\n${normalized}\n\`\`\``);
    } else {
      segments.push(`⏹ ${friendlyName} completed`);
    }
  } else if (phase === 'error') {
    const message = sanitizeOutputText(errorText || 'Tool execution failed.').trim();
    if (canStream) {
      segments.push(
        message
          ? `${ANSI_ERROR}✖ ${message}${ANSI_RESET}`
          : `${ANSI_ERROR}✖ ${friendlyName}${ANSI_RESET}`
      );
    } else {
      segments.push(`⛔ ${friendlyName} failed`);
      if (message) {
        segments.push(message);
      }
    }
  }

  const cleanedSegments = segments.filter(Boolean);
  const segmentText = cleanedSegments.length > 0 ? cleanedSegments.join('\n') : '';
  if (!segmentText && !existingText) {
    return null;
  }

  const mergedText = limitTextLength(
    [existingText, segmentText].filter(Boolean).join(existingText ? '\n' : ''),
    6000
  );

  const status = phase === 'start' ? 'running' : phase === 'complete' ? 'ended' : 'error';
  const updatedAt = Date.now();

  const ensurePanelVisible =
    typeof setShowStreamsPanel === 'function' ? setShowStreamsPanel : () => {};

  const mergedEntry: LiveStreamEntry = {
    streamId,
    title: canStream ? TERMINAL_STREAM_DEFAULT_LABEL : friendlyName,
    media: {
      kind: 'text',
      text: mergedText || `${friendlyName} activity`,
      label: canStream ? TERMINAL_STREAM_DEFAULT_LABEL : friendlyName,
      format: canStream ? 'ansi' : 'plain',
    },
    updatedAt,
    toolName: canStream ? 'terminal' : toolName || friendlyName,
    status,
  };

  updateLiveStream(sessionId, mergedEntry);

  if (status === 'running') {
    markSessionActive(sessionId, {
      streamId,
      lastActivity: updatedAt,
    });
  } else if (activeEntry?.streamId) {
    markSessionActive(sessionId, {
      streamId: null,
      lastActivity: updatedAt,
    });
  }

  ensurePanelVisible(true);

  return isTerminalStream
    ? {
        streamId,
        entry: mergedEntry,
        isTerminalStream: true,
      }
    : null;
};

const getToolResultContentItemsForPreview = (result: any): any[] => {
  if (!result) {
    return [];
  }

  if (Array.isArray(result)) {
    return result;
  }

  if (Array.isArray(result.content)) {
    return result.content;
  }

  if (Array.isArray(result.result?.content)) {
    return result.result.content;
  }

  if (Array.isArray(result.data?.content)) {
    return result.data.content;
  }

  return [];
};

const formatSessionAssetLabel = (
  meta: Record<string, unknown> | null | undefined,
  ...fallbacks: Array<string | null | undefined>
): string | undefined => {
  const candidates = [
    typeof meta?.['sessionAssetUri'] === 'string' ? (meta.sessionAssetUri as string) : null,
    typeof meta?.['screenshotPath'] === 'string' ? (meta.screenshotPath as string) : null,
    typeof meta?.['fileUri'] === 'string' ? (meta.fileUri as string) : null,
  ];
  const resolved = resolveSessionAssetSrc(candidates);
  if (resolved) {
    return resolved;
  }
  for (const fallback of fallbacks) {
    if (typeof fallback === 'string' && fallback.trim().length > 0) {
      return fallback.trim();
    }
  }
  return undefined;
};

const resolveToolIdentifier = (
  toolName?: string | null,
  metadata?: Record<string, unknown> | null
): string => {
  const raw =
    (typeof metadata?.resolvedToolId === 'string' && metadata.resolvedToolId) || toolName || '';
  return String(raw).trim().toLowerCase();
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
    identifier.includes('chromium') ||
    identifier.includes('screenshot') ||
    identifier.includes('webview')
  );
};

const extractStreamMediaFromToolEvent = (toolEventData: any): StreamMedia | null => {
  if (!toolEventData) {
    return null;
  }

  const rawResult = toolEventData.fullToolData ?? toolEventData.result;
  const contentItems = getToolResultContentItemsForPreview(rawResult);

  for (let index = contentItems.length - 1; index >= 0; index -= 1) {
    const item = contentItems[index];
    if (!item || typeof item !== 'object') {
      continue;
    }

    if (item.type === 'image' && typeof item.data === 'string' && item.data.length > 0) {
      const mimeType = typeof item.mimeType === 'string' ? item.mimeType : 'image/png';
      return {
        kind: 'image',
        src: `data:${mimeType};base64,${item.data}`,
        mimeType,
        label:
          (typeof item._meta?.screenshotPath === 'string' && item._meta.screenshotPath) ||
          toolEventData.toolName ||
          null,
        metadata: item._meta || null,
      };
    }

    if (item.type === 'resource' && item.resource && typeof item.resource === 'object') {
      const { mimeType, blob, uri } = item.resource as {
        mimeType?: string;
        blob?: string;
        uri?: string;
      };

      if (
        typeof mimeType === 'string' &&
        mimeType.startsWith('video/') &&
        typeof blob === 'string'
      ) {
        return {
          kind: 'video',
          src: `data:${mimeType};base64,${blob}`,
          mimeType,
          label: uri || toolEventData.toolName || null,
          metadata: { uri: uri ?? null } as Record<string, any>,
        };
      }
    }

    if (item.type === 'resource_link') {
      const meta = (item as any)._meta ?? {};
      const rawCandidates: Array<string | null | undefined> = [
        typeof meta.sessionAssetUri === 'string' ? meta.sessionAssetUri : null,
        typeof item.uri === 'string' ? item.uri : null,
        typeof meta.fileUri === 'string' ? meta.fileUri : null,
        typeof meta.screenshotPath === 'string' ? meta.screenshotPath : null,
        typeof meta.hostScreenshotPath === 'string' ? meta.hostScreenshotPath : null,
      ];

      const inlineData = rawCandidates.find(
        candidate => typeof candidate === 'string' && candidate.startsWith('data:')
      );
      if (inlineData) {
        const separatorIndex = inlineData.indexOf(';base64,');
        const inferredMime = separatorIndex > 5 ? inlineData.slice(5, separatorIndex) : 'image/png';
        const inferredKind = inferredMime.startsWith('video/') ? 'video' : 'image';
        return {
          kind: inferredKind,
          src: inlineData,
          mimeType: inferredMime,
          label:
            formatSessionAssetLabel(meta, item.description, item.name, toolEventData.toolName) ||
            toolEventData.toolName ||
            null,
          metadata: meta || null,
        };
      }

      const resolvedAsset = resolveSessionAssetSrc(rawCandidates);
      if (resolvedAsset) {
        const mimeType =
          (typeof item.mimeType === 'string' && item.mimeType) ||
          (typeof meta.mimeType === 'string' && meta.mimeType) ||
          'image/png';
        const inferredKind = mimeType.startsWith('video/') ? 'video' : 'image';
        return {
          kind: inferredKind,
          src: resolvedAsset,
          mimeType,
          label:
            formatSessionAssetLabel(meta, item.description, item.name, toolEventData.toolName) ||
            toolEventData.toolName ||
            null,
          metadata: meta || null,
        };
      }

      const fileUri = rawCandidates.find(
        candidate => typeof candidate === 'string' && candidate.startsWith('file://')
      );
      if (fileUri) {
        const mimeType =
          (typeof item.mimeType === 'string' && item.mimeType) ||
          (typeof meta.mimeType === 'string' && meta.mimeType) ||
          'image/png';
        const inferredKind = mimeType.startsWith('video/') ? 'video' : 'image';
        return {
          kind: inferredKind,
          src: encodeURI(fileUri),
          mimeType,
          label:
            formatSessionAssetLabel(meta, item.description, item.name, toolEventData.toolName) ||
            toolEventData.toolName ||
            null,
          metadata: meta || null,
        };
      }
    }
  }

  return null;
};

const extractTextFromToolEvent = (toolEventData: any): string | null => {
  if (!toolEventData) {
    return null;
  }

  const rawResult = toolEventData.fullToolData ?? toolEventData.result;
  const contentItems = getToolResultContentItemsForPreview(rawResult);
  const textParts: string[] = [];

  contentItems.forEach(item => {
    if (item && typeof item === 'object') {
      if (item.type === 'text' && typeof item.text === 'string') {
        const trimmed = item.text.trim();
        if (trimmed) {
          textParts.push(trimmed);
        }
      }
    }
  });

  if (textParts.length > 0) {
    return textParts.join('\n\n');
  }

  if (typeof rawResult === 'string' && rawResult.trim()) {
    return rawResult.trim();
  }

  return null;
};

const formatDateIso = (value: Date | string): string => {
  try {
    if (value instanceof Date) {
      return value.toISOString();
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
  } catch {
    return String(value);
  }
};

const truncateText = (value: string, maxLength = 600): string => {
  if (!value) {
    return '';
  }
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength).trimEnd()}…`;
};

const safePrettyJson = (value: unknown): string => {
  try {
    return JSON.stringify(value, null, 2);
  } catch (error) {
    console.error(
      '⚠️ [AgentSessionDialog] Failed to stringify payload for improvement prompt:',
      error
    );
    return typeof value === 'string' ? value : String(value);
  }
};

const flattenStructuredData = (value: unknown, prefix: string): string[] => {
  const lines: string[] = [];

  const append = (linePrefix: string, primitive: unknown) => {
    if (primitive === undefined) {
      lines.push(`${linePrefix}: undefined`);
    } else if (primitive === null) {
      lines.push(`${linePrefix}: null`);
    } else if (primitive instanceof Date) {
      lines.push(`${linePrefix}: ${primitive.toISOString()}`);
    } else if (typeof primitive === 'object') {
      lines.push(`${linePrefix}: ${safePrettyJson(primitive)}`);
    } else {
      lines.push(`${linePrefix}: ${String(primitive)}`);
    }
  };

  const walk = (current: unknown, currentPrefix: string) => {
    if (current === null || current === undefined) {
      append(currentPrefix, current);
      return;
    }

    if (Array.isArray(current)) {
      if (current.length === 0) {
        append(currentPrefix, '[]');
        return;
      }
      current.forEach((item, index) => {
        const nextPrefix = `${currentPrefix}[${index}]`;
        if (typeof item === 'object' && item !== null) {
          walk(item, nextPrefix);
        } else {
          append(nextPrefix, item);
        }
      });
      return;
    }

    if (current instanceof Date) {
      append(currentPrefix, current.toISOString());
      return;
    }

    if (typeof current === 'object') {
      const entries = Object.entries(current as Record<string, unknown>);
      if (entries.length === 0) {
        append(currentPrefix, '{}');
        return;
      }
      entries.forEach(([key, nested]) => {
        const nextPrefix = currentPrefix ? `${currentPrefix}.${key}` : key;
        if (typeof nested === 'object' && nested !== null && !(nested instanceof Date)) {
          walk(nested, nextPrefix);
        } else {
          append(nextPrefix, nested);
        }
      });
      return;
    }

    append(currentPrefix, current);
  };

  walk(value, prefix);
  return lines;
};

const buildAgentImprovementPrompt = ({
  agentConfig,
  session,
  additionalNotes,
  startDirectory,
}: {
  agentConfig: AgentConfig;
  session: SessionConversation;
  additionalNotes: string;
  startDirectory?: string | null;
}): string => {
  const chosenStartDir =
    startDirectory && startDirectory.trim().length > 0
      ? startDirectory.trim()
      : agentConfig.startDirectory || null;

  const configurationSnapshot = {
    id: agentConfig.id,
    name: agentConfig.name,
    shortDescription: agentConfig.shortDescription,
    systemPrompt: agentConfig.systemPrompt,
    categories: agentConfig.categories,
    startDirectory: chosenStartDir,
    remoteMcpEnabled: agentConfig.remoteMcpEnabled ?? false,
    remoteChatEnabled: agentConfig.remoteChatEnabled ?? false,
    remoteAccessDomain: agentConfig.remoteAccessDomain ?? null,
    securityConfig: agentConfig.securityConfig ?? null,
    toolIds: agentConfig.toolIds,
    toolIdToAgentSpecificToolContext: agentConfig.toolIdToAgentSpecificToolContext ?? {},
    examplePhrases: agentConfig.examplePhrases ?? [],
  };

  const recentMessages = (session.messages || []).slice(-6).map(message => ({
    role: message.role,
    timestamp: formatDateIso(message.timestamp),
    preview: truncateText(
      typeof message.content === 'string' ? message.content : String(message.content)
    ),
  }));

  const recentTools = (session.toolExecutions || []).slice(-5).map(execution => ({
    toolName: execution.toolName,
    timestamp: formatDateIso(execution.timestamp),
    isError: execution.isError,
    approvalStatus:
      execution.approvalStatus ?? (execution.requiresApproval ? 'pending' : 'executed'),
  }));

  const sessionSummary = {
    sessionId: session.id,
    agentId: session.agentId,
    startedAt: formatDateIso(session.startTime),
    lastActivity: formatDateIso(session.lastActivity),
    projectPath: session.metadata?.project ?? null,
    messageCount: session.messages?.length ?? 0,
    toolExecutionCount: session.toolExecutions?.length ?? 0,
    recentMessages,
    recentToolExecutions: recentTools,
  };

  const sections: Array<string | null> = [
    'You are the Agent Builder. Review the agent configuration below and recommend targeted improvements focused on safety, capability, reliability, and maintainability.',
    additionalNotes.trim().length > 0 ? `Operator notes:\n${additionalNotes.trim()}` : null,
    `Preferred working directory: ${chosenStartDir || 'Not specified (use the existing configuration or confirm with the operator).'}`,
    (() => {
      const lines = flattenStructuredData(configurationSnapshot, 'configuration');
      return lines.length > 0
        ? `Current agent configuration snapshot:\n${lines.join('\n')}`
        : 'Current agent configuration snapshot:\nconfiguration: (empty)';
    })(),
    (() => {
      const lines = flattenStructuredData(sessionSummary, 'session');
      return lines.length > 0
        ? `Recent session summary:\n${lines.join('\n')}`
        : 'Recent session summary:\nsession: (empty)';
    })(),
    'Provide concrete recommendations for updates (system prompt revisions, tool changes, guardrails, or missing capabilities) and explain the rationale for each change before applying them.',
  ];

  return sections.filter(Boolean).join('\n\n');
};

const extractMessageContent = (value: any): string => {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    const joined = value
      .map(entry => {
        if (!entry) return '';
        if (typeof entry === 'string') return entry;
        if (typeof entry === 'object' && typeof entry.text === 'string') {
          return entry.text;
        }
        if (typeof entry === 'object' && typeof entry.value === 'string') {
          return entry.value;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
    if (joined.trim().length > 0) {
      return joined;
    }
  }
  if (value && typeof value === 'object' && typeof value.text === 'string') {
    return value.text;
  }
  return safePrettyJson(value);
};

const buildSessionEvaluationPrompt = (session: SessionConversation): string => {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  const toolExecutions = Array.isArray(session.toolExecutions) ? session.toolExecutions : [];

  const messageSnapshots = messages.slice(-12).map((message, index) => ({
    key: message.toolUseId
      ? `tool-${message.toolUseId}`
      : `message-${messages.length - 12 + index}`,
    role: message.role,
    timestamp: formatDateIso(message.timestamp),
    contentPreview: truncateText(extractMessageContent(message.content), 800),
  }));

  const toolSnapshots = toolExecutions.slice(-10).map(execution => ({
    id: execution.id,
    toolName: execution.toolName,
    timestamp: formatDateIso(execution.timestamp),
    isError: execution.isError,
    approvalStatus:
      execution.approvalStatus ??
      (execution.requiresApproval ? 'pending' : execution.isError ? 'errored' : 'completed'),
    arguments: execution.arguments,
    resultPreview: truncateText(safePrettyJson(execution.result), 600),
    metadata: execution.metadata ?? null,
  }));

  const failedTools = toolSnapshots.filter(entry => entry.isError);

  const sessionMetadata = {
    sessionId: session.id,
    agentId: session.agentId,
    title: session.title,
    startedAt: formatDateIso(session.startTime),
    lastActivity: formatDateIso(session.lastActivity),
    totalMessages: messages.length,
    totalToolExecutions: toolExecutions.length,
    projectPath: session.metadata?.project ?? null,
  };

  const sections: Array<string | null> = [
    'You are the Agent Evaluator. Review the recent agent session below, identify failure modes, and determine how the agent could improve its performance and safety.',
    (() => {
      const lines = flattenStructuredData(sessionMetadata, 'session');
      return lines.length > 0
        ? `Session metadata:\n${lines.join('\n')}`
        : 'Session metadata:\nsession: (empty)';
    })(),
    messageSnapshots.length > 0
      ? `Recent message timeline:\n${flattenStructuredData(messageSnapshots, 'messages').join('\n')}`
      : null,
    toolSnapshots.length > 0
      ? `Tool execution summary:\n${flattenStructuredData(toolSnapshots, 'tools').join('\n')}`
      : null,
    failedTools.length > 0
      ? `Tool runs that failed or returned unexpected results:\n${flattenStructuredData(failedTools, 'failedTools').join('\n')}`
      : null,
    'How could we have improved this session? Call out failing tools, gaps in reasoning, or missing guardrails. Provide actionable feedback and, when ready, submit your findings via the evaluation tooling (for example, `submit_evaluation`).',
  ];

  return sections.filter(Boolean).join('\n\n');
};

interface BuilderCatalogEntry<T> {
  id: string;
  name: string;
  signature: string;
  updatedAt?: string | number | null;
  item: T;
}

interface AgentQuickTestModalProps {
  agent: AgentConfig;
  isOpen: boolean;
  provider: Provider;
  onClose: () => void;
  initialMessage?: string;
  streamPreferences: {
    browser: boolean;
    desktop: boolean;
    terminal: boolean;
  };
}

function AgentQuickTestModal({
  agent,
  isOpen,
  provider,
  onClose,
  initialMessage,
  streamPreferences,
}: AgentQuickTestModalProps) {
  const [message, setMessage] = useState('');
  const [output, setOutput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [streamMedia, setStreamMedia] = useState<StreamMedia | null>(null);
  const [showStreamsPanel, setShowStreamsPanel] = useState(() => streamPreferences.browser);
  const [isStreamModalOpen, setIsStreamModalOpen] = useState(false);
  const [activeStreamId, setActiveStreamId] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastStreamSessionIdRef = useRef<string | null>(null);
  const lastAppliedInitialMessageRef = useRef('');
  const {
    browser: browserStreamingEnabled,
    desktop: desktopStreamingEnabled,
    terminal: terminalStreamingEnabled,
  } = streamPreferences;

  // Session streaming store hooks
  const markSessionActive = useSessionStreamingStore(state => state.markActive);
  const updateLiveStream = useSessionStreamingStore(state => state.updateLiveStream);
  const clearLiveStream = useSessionStreamingStore(state => state.clearLiveStream);

  const markStreamsEnded = useCallback(
    (targetSessionId: string, targetStreamId?: string) => {
      const storeState = useSessionStreamingStore.getState();
      const sessionStreams = storeState.liveStreams[targetSessionId];
      if (!sessionStreams) {
        return;
      }

      if (targetStreamId) {
        const existing = sessionStreams[targetStreamId];
        if (existing) {
          updateLiveStream(targetSessionId, {
            ...existing,
            status: 'ended',
            updatedAt: Date.now(),
          });
        }
        return;
      }

      Object.values(sessionStreams).forEach(existing => {
        if (!existing) {
          return;
        }
        updateLiveStream(targetSessionId, {
          ...existing,
          status: 'ended',
          updatedAt: Date.now(),
        });
      });
    },
    [updateLiveStream]
  );

  useEffect(() => {
    if (!isOpen) {
      setMessage('');
      setOutput('');
      setError(null);
      setStreamMedia(null);
      setShowStreamsPanel(true);
      setIsStreamModalOpen(false);
      if (activeStreamId && window.electronAPI?.agentSessions) {
        window.electronAPI.agentSessions.removeExecuteOneShotListeners(activeStreamId);
        setActiveStreamId(null);
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      lastAppliedInitialMessageRef.current = '';
    }
  }, [isOpen, activeStreamId]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const normalized = (initialMessage || '').trim();
    if (!normalized) {
      return;
    }

    if (normalized !== lastAppliedInitialMessageRef.current || message.trim().length === 0) {
      setMessage(normalized);
      lastAppliedInitialMessageRef.current = normalized;
    }
  }, [initialMessage, isOpen, message]);

  const handleCancel = useCallback(() => {
    try {
      if (activeStreamId && window.electronAPI?.agentSessions) {
        window.electronAPI.agentSessions.cancelExecuteOneShot(activeStreamId);
        window.electronAPI.agentSessions.removeExecuteOneShotListeners(activeStreamId);
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    } catch (cancelError) {
      console.warn('⚠️ [AgentQuickTestModal] Cancel request failed:', cancelError);
    } finally {
      abortControllerRef.current = null;
      setActiveStreamId(null);
      setLoading(false);
      setStreamMedia(null);
      setShowStreamsPanel(true);
      setIsStreamModalOpen(false);
      if (browserStreamingEnabled && lastStreamSessionIdRef.current) {
        markStreamsEnded(lastStreamSessionIdRef.current);
        lastStreamSessionIdRef.current = null;
      }
    }
  }, [activeStreamId, browserStreamingEnabled, markStreamsEnded]);

  useEffect(() => {
    if (!streamMedia) {
      setIsStreamModalOpen(false);
    }
  }, [streamMedia]);

  const executeTest = useCallback(async () => {
    const trimmed = message.trim();
    if (!trimmed) {
      return;
    }

    setShowStreamsPanel(browserStreamingEnabled);
    setLoading(true);
    setOutput('');
    setError(null);
    setStreamMedia(null);

    const processEvent = (event: any) => {
      if (!event || typeof event !== 'object') {
        return;
      }

      if (
        !browserStreamingEnabled &&
        (event.type === 'browser_stream_begin' ||
          event.type === 'browser_stream_frame' ||
          event.type === 'browser_stream_end')
      ) {
        return;
      }

      if (event.type === 'browser_stream_begin') {
        const payload = event.data || {};
        const sessionKey = resolveStreamSessionId(payload);
        if (sessionKey) {
          const streamId = getBrowserStreamId(sessionKey);
          clearLiveStream(sessionKey);
          markSessionActive(sessionKey, {
            streamId,
            lastActivity: Date.now(),
          });
          updateLiveStream(sessionKey, {
            streamId,
            title: BROWSER_STREAM_DEFAULT_LABEL,
            media: {
              kind: 'text',
              text: 'Connecting to browser stream…',
              label: BROWSER_STREAM_DEFAULT_LABEL,
              format: 'plain',
            },
            updatedAt: Date.now(),
            toolName: BROWSER_STREAM_DEFAULT_LABEL,
            status: 'running',
          });
          lastStreamSessionIdRef.current = sessionKey;
        }
        setShowStreamsPanel(true);
        setStreamMedia(null);
        return;
      }

      if (event.type === 'browser_stream_frame') {
        const payload = event.data || {};
        const sessionKey = resolveStreamSessionId(payload);
        const parsedMedia = parseBrowserStreamFrame(payload);

        if (parsedMedia) {
          setStreamMedia({
            kind: parsedMedia.kind,
            src: parsedMedia.src,
            mimeType: parsedMedia.mimeType,
            label: parsedMedia.label,
            metadata: payload.metadata || null,
          });
          setShowStreamsPanel(true);

          if (sessionKey) {
            const streamId = getBrowserStreamId(sessionKey);
            updateLiveStream(sessionKey, {
              streamId,
              title: parsedMedia.label || BROWSER_STREAM_DEFAULT_LABEL,
              media: {
                kind: parsedMedia.kind,
                src: parsedMedia.src,
                mimeType: parsedMedia.mimeType,
                label: parsedMedia.label,
              },
              updatedAt: parsedMedia.updatedAt,
              toolName: parsedMedia.label,
              format: payload.format,
              status: 'running',
            });
            markSessionActive(sessionKey, {
              streamId,
              lastActivity: parsedMedia.updatedAt,
            });
            lastStreamSessionIdRef.current = sessionKey;
          }
        }

        if (typeof payload.text === 'string' && payload.text.trim()) {
          setOutput(payload.text.trim());
        }

        return;
      }

      if (event.type === 'asset_image_stream') {
        const payload = event.data || {};
        const sessionKey = resolveStreamSessionId(payload);
        const parsedMedia = parseBrowserStreamFrame(payload);

        if (parsedMedia) {
          setStreamMedia({
            kind: parsedMedia.kind,
            src: parsedMedia.src,
            mimeType: parsedMedia.mimeType,
            label: parsedMedia.label,
            metadata: payload.metadata || null,
          });
          setShowStreamsPanel(true);

          if (sessionKey) {
            const streamId = `${sessionKey}:asset-image`;
            updateLiveStream(sessionKey, {
              streamId,
              title: parsedMedia.label || 'Asset Citation',
              media: {
                kind: parsedMedia.kind,
                src: parsedMedia.src,
                mimeType: parsedMedia.mimeType,
                label: parsedMedia.label,
              },
              updatedAt: parsedMedia.updatedAt,
              toolName: 'cite_from_asset',
              format: payload.format,
              status: 'running',
            });
            markSessionActive(sessionKey, {
              streamId,
              lastActivity: parsedMedia.updatedAt,
            });
            lastStreamSessionIdRef.current = sessionKey;
          }
        }

        if (typeof payload.text === 'string' && payload.text.trim()) {
          setOutput(payload.text.trim());
        }

        return;
      }

      if (event.type === 'browser_stream_end') {
        const payload = event.data || {};
        const sessionKey = resolveStreamSessionId(payload);
        if (sessionKey) {
          const storeState = useSessionStreamingStore.getState();
          const existingStreams = storeState.liveStreams[sessionKey];
          const browserStreamId = getBrowserStreamId(sessionKey);
          const existing = existingStreams ? existingStreams[browserStreamId] : undefined;
          const fallbackMedia = existing?.media ?? toStoreLiveStreamMedia(streamMedia);
          if (fallbackMedia) {
            updateLiveStream(sessionKey, {
              streamId: existing?.streamId ?? browserStreamId,
              title: existing?.title || streamMedia?.label || BROWSER_STREAM_DEFAULT_LABEL,
              media: fallbackMedia,
              updatedAt: Date.now(),
              toolName: existing?.toolName ?? streamMedia?.label ?? null,
              format: existing?.format ?? payload.format,
              status: 'ended',
            });
          }
          markSessionActive(sessionKey, {
            streamId: null,
            lastActivity: Date.now(),
          });
          if (lastStreamSessionIdRef.current === sessionKey) {
            lastStreamSessionIdRef.current = null;
          }
        }
        setStreamMedia(prev =>
          prev
            ? {
                ...prev,
                metadata: {
                  ...(prev.metadata ?? {}),
                  endedAt: Date.now(),
                  reason: payload.reason ?? null,
                },
              }
            : prev
        );
        return;
      }

      if (event.type === 'tool_start') {
        const payload = event.data || {};
        if (isBrowserToolEvent(payload)) {
          setStreamMedia(null);
          return;
        }

        const sessionKey = resolveStreamSessionId(payload);
        if (sessionKey) {
          appendToolStreamUpdate({
            sessionId: sessionKey,
            payload,
            phase: 'start',
            updateLiveStream,
            markSessionActive,
            allowTerminalStreaming: terminalStreamingEnabled,
          });
        }
        return;
      }

      if (event.type === 'tool_complete') {
        const payload = event.data || {};
        if (isBrowserToolEvent(payload)) {
          const media = extractStreamMediaFromToolEvent(payload);
          if (media) {
            setStreamMedia(media);
          }
          const textSummary = extractTextFromToolEvent(payload);
          if (textSummary) {
            setOutput(textSummary);
          }
        } else {
          const sessionKey = resolveStreamSessionId(payload);
          if (sessionKey) {
            appendToolStreamUpdate({
              sessionId: sessionKey,
              payload,
              phase: 'complete',
              result: payload.result ?? payload.fullToolData ?? payload,
              updateLiveStream,
              markSessionActive,
              allowTerminalStreaming: terminalStreamingEnabled,
            });
          }
          const textSummary = extractTextFromToolEvent(payload);
          if (textSummary) {
            setOutput(textSummary);
          }
        }
        return;
      }

      if (event.type === 'tool_error') {
        const payload = event.data || {};
        if (!isBrowserToolEvent(payload)) {
          const sessionKey = resolveStreamSessionId(payload);
          if (sessionKey) {
            const message =
              (typeof payload?.error === 'string' && payload.error) ||
              (typeof event.error === 'string' && event.error) ||
              'Tool execution failed.';
            appendToolStreamUpdate({
              sessionId: sessionKey,
              payload,
              phase: 'error',
              errorText: message,
              updateLiveStream,
              markSessionActive,
              allowTerminalStreaming: terminalStreamingEnabled,
            });
          }
        }
        return;
      }

      if (event.type === 'output' || event.type === 'error_output') {
        const chunk =
          typeof event.data === 'string'
            ? event.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
            : '';
        if (!chunk) {
          return;
        }
        setOutput(prev => (prev ? `${prev}${chunk}` : chunk));
      } else if (event.type === 'error') {
        const errMessage =
          typeof event.error === 'string' && event.error
            ? event.error
            : 'Agent reported an error while running the test.';
        throw new Error(errMessage);
      }
    };

    const cleanup = () => {
      if (abortControllerRef.current) {
        abortControllerRef.current = null;
      }
      setActiveStreamId(null);
    };

    try {
      const controller = new AbortController();
      abortControllerRef.current = controller;

      await streamProviderInvocation({
        agentId: agent.id,
        body: {
          provider,
          query: trimmed,
          enableBrowserStream: browserStreamingEnabled,
          enableDesktopStream: desktopStreamingEnabled,
        },
        signal: controller.signal,
        onStart: streamId => {
          setActiveStreamId(streamId);
        },
        onEvent: payload => {
          try {
            processEvent(payload);
          } catch (eventError) {
            console.error('❌ [AgentQuickTestModal] Stream event error:', eventError);
            setError(eventError instanceof Error ? eventError.message : 'Unknown stream error');
          }
        },
      });
    } catch (err: unknown) {
      console.error('❌ [AgentQuickTestModal] Test execution failed:', err);
      const errMessage = err instanceof Error ? err.message : 'Unexpected error during agent test.';
      setError(errMessage);
    } finally {
      cleanup();
      setLoading(false);
    }
  }, [
    agent.id,
    message,
    provider,
    browserStreamingEnabled,
    desktopStreamingEnabled,
    terminalStreamingEnabled,
    clearLiveStream,
    markSessionActive,
    setShowStreamsPanel,
    updateLiveStream,
  ]);

  const handleClose = useCallback(() => {
    if (loading) {
      handleCancel();
    }
    onClose();
  }, [handleCancel, loading, onClose]);

  return (
    <>
      <Dialog
        isOpen={isOpen}
        onClose={handleClose}
        title={`Quick Test: ${agent.name}`}
        maxWidth="3xl"
        showCloseButton={!loading}
        className="h-[88vh] max-h-[88vh] flex flex-col"
      >
        <div className="rounded-2xl border border-blue-400/20 bg-slate-950/70 shadow-[0_20px_40px_rgba(15,23,42,0.35)]">
          <div className="flex flex-col lg:flex-row">
            <div className="flex-1 space-y-4 p-5 lg:p-6">
              <p className="text-sm text-blue-200/70">
                Send a quick prompt to validate the agent before leaving the builder.
              </p>

              <textarea
                value={message}
                onChange={event => setMessage(event.target.value)}
                placeholder={`Example: Give me a 2-sentence summary using ${agent.name}.`}
                className="w-full rounded-lg border border-blue-400/20 bg-slate-900/60 px-4 py-3 text-blue-100 placeholder-blue-200/30 focus:border-blue-400/60 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                rows={4}
                disabled={loading}
              />

              {error ? (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
                  {error}
                </div>
              ) : null}

              <div className="flex items-center justify-between gap-3 border-t border-blue-400/20 pt-4">
                <button
                  type="button"
                  onClick={handleClose}
                  className="rounded-lg px-5 py-2 text-sm font-medium text-blue-200/80 transition-colors duration-200 hover:bg-slate-800/60"
                  disabled={loading}
                >
                  Close
                </button>
                <div className="flex items-center gap-3">
                  {loading && (
                    <button
                      type="button"
                      onClick={handleCancel}
                      className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2 text-sm font-semibold text-red-200 transition-colors duration-200 hover:bg-red-500/20"
                    >
                      Stop
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={executeTest}
                    disabled={loading || !message.trim()}
                    className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-emerald-500/80 via-teal-500/80 to-sky-500/80 px-5 py-2 text-sm font-semibold text-white shadow-[0_0_30px_rgba(16,185,129,0.35)] transition-all duration-200 hover:shadow-[0_0_40px_rgba(16,185,129,0.55)] disabled:opacity-50"
                  >
                    {loading ? (
                      <div className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                    ) : (
                      <Play className="h-4 w-4" />
                    )}
                    Run Test
                  </button>
                </div>
              </div>
            </div>

            {showStreamsPanel ? (
              <>
                <div className="h-px bg-slate-800/60 lg:hidden" aria-hidden role="presentation" />
                <div
                  className="hidden w-px self-stretch bg-slate-800/60 lg:block"
                  aria-hidden
                  role="presentation"
                />

                <div className="flex w-full flex-col gap-3 p-5 lg:w-2/5 lg:p-6">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold uppercase tracking-wide text-blue-100/90">
                        Streams
                      </h3>
                      <p className="text-xs text-blue-200/60">
                        Watch the agent&apos;s live response while the quick test runs.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowStreamsPanel(false)}
                      className="rounded-full border border-blue-400/30 bg-slate-900/60 p-1 text-blue-200 transition hover:border-blue-300/60 hover:text-blue-100"
                      aria-label="Hide streams panel"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <div className="min-h-[200px] flex-1 rounded-lg border border-blue-400/20 bg-slate-900/70 p-0">
                    {streamMedia ? (
                      <button
                        type="button"
                        onClick={() => setIsStreamModalOpen(true)}
                        className="group flex h-full w-full flex-col gap-3 rounded-lg p-4 text-left transition hover:bg-slate-900/80"
                      >
                        {streamMedia.kind === 'image' ? (
                          <figure className="flex h-full flex-col gap-3">
                            <img
                              src={streamMedia.src}
                              alt={streamMedia.label || 'Browser preview'}
                              className="h-full w-full rounded-lg border border-blue-400/20 object-contain shadow-[0_0_30px_rgba(56,189,248,0.25)] group-hover:border-blue-300/40"
                            />
                            {streamMedia.label ? (
                              <figcaption className="text-xs italic text-blue-200/60">
                                {streamMedia.label}
                              </figcaption>
                            ) : null}
                          </figure>
                        ) : streamMedia.kind === 'video' ? (
                          <video
                            src={streamMedia.src}
                            className="h-full w-full rounded-lg border border-blue-400/20 shadow-[0_0_30px_rgba(56,189,248,0.25)] group-hover:border-blue-300/40"
                            autoPlay
                            muted
                            loop
                            controls
                          >
                            Your browser does not support embedded video.
                          </video>
                        ) : (
                          <pre className="whitespace-pre-wrap bg-slate-950/60 p-3 text-xs font-mono text-blue-200/70">
                            {streamMedia.text}
                          </pre>
                        )}
                        {output ? (
                          <pre className="mt-auto whitespace-pre-wrap text-xs text-blue-200/70">
                            {output}
                          </pre>
                        ) : null}
                        <span className="text-[10px] uppercase tracking-wide text-blue-300/60">
                          Click to open full stream
                        </span>
                      </button>
                    ) : output ? (
                      <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap text-sm text-blue-100">
                        {output}
                      </pre>
                    ) : (
                      <div className="flex h-full items-center justify-center text-center text-sm text-blue-200/50">
                        The live stream will appear here once the agent opens the browser or
                        terminal.
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : null}
          </div>
          {!showStreamsPanel ? (
            <div className="border-t border-slate-800/60 bg-slate-950/80 px-5 py-3 text-right text-xs text-blue-200/60">
              <button
                type="button"
                onClick={() => setShowStreamsPanel(true)}
                className="inline-flex items-center gap-2 rounded-lg border border-blue-400/30 px-3 py-1 text-xs font-semibold text-blue-100 transition hover:border-blue-300/60 hover:text-white"
              >
                Show streams
              </button>
            </div>
          ) : null}
        </div>
      </Dialog>
      <StreamPreviewDialog
        media={streamMedia}
        isOpen={isStreamModalOpen && !!streamMedia}
        onClose={() => setIsStreamModalOpen(false)}
        output={output}
      />
    </>
  );
}

function StreamPreviewDialog({
  media,
  isOpen,
  onClose,
  output,
}: {
  media: StreamMedia | null;
  isOpen: boolean;
  onClose: () => void;
  output: string;
}) {
  if (!media) {
    return null;
  }

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={media.label || 'Live Stream'} maxWidth="5xl">
      <div className="space-y-4">
        <div className="rounded-2xl border border-blue-400/20 bg-slate-950/70 p-4">
          {media.kind === 'image' ? (
            <img
              src={media.src}
              alt={media.label || 'Browser stream preview'}
              className="w-full rounded-xl border border-blue-400/30 object-contain shadow-[0_0_40px_rgba(56,189,248,0.35)]"
            />
          ) : media.kind === 'video' ? (
            <video
              src={media.src}
              className="w-full rounded-xl border border-blue-400/30 shadow-[0_0_40px_rgba(56,189,248,0.35)]"
              autoPlay
              muted
              loop
              controls
            >
              Your browser does not support embedded video.
            </video>
          ) : (
            <pre className="max-h-[60vh] whitespace-pre-wrap overflow-y-auto bg-slate-950/60 p-4 text-sm text-blue-200/80">
              {media.text}
            </pre>
          )}
        </div>

        {output ? (
          <div className="rounded-2xl border border-blue-400/20 bg-slate-950/60 p-4 text-sm text-blue-100/90">
            <pre className="whitespace-pre-wrap">{output}</pre>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

interface AgentSessionDialogProps {
  isOpen: boolean;
  onClose: () => void;
  agentId: string;
  provider: Provider;
  initialMessage?: string;
  autoLaunch?: boolean;
  onAutoLaunchComplete?: () => void;
  initialSession?: SessionConversation | null;
  shouldPrefillInitialMessage?: boolean;
  messagePlaceholder?: string;
  maxMessageLines?: number;
  enhancementTarget?: {
    id: string;
    name: string;
    description?: string | null;
    version?: number | null;
    updatedAt?: string | null;
    summaryTitle?: string;
  } | null;
  allowSessionActions?: boolean;
  headerVariant?: 'default' | 'compact';
  inlineModeOverride?: boolean;
  streamPreferencesOverride?: {
    browser?: boolean;
    desktop?: boolean;
    terminal?: boolean;
  };
  agentConfigOverride?: AgentConfig | null;
  hideToolEvents?: boolean;
}

export function AgentSessionDialog({
  isOpen,
  onClose,
  agentId,
  provider,
  initialMessage,
  autoLaunch = false,
  onAutoLaunchComplete,
  initialSession = null,
  shouldPrefillInitialMessage = true,
  messagePlaceholder,
  maxMessageLines = 10,
  enhancementTarget = null,
  allowSessionActions,
  headerVariant,
  inlineModeOverride,
  streamPreferencesOverride,
  agentConfigOverride = null,
  hideToolEvents = false,
}: AgentSessionDialogProps) {
  const [message, setMessage] = useState(() =>
    shouldPrefillInitialMessage ? initialMessage || '' : ''
  );
  const [selectedProvider, setSelectedProvider] = useState<Provider>(provider);
  const [loading, setLoading] = useState(false);
  const [showUnsafeMessageWarning, setShowUnsafeMessageWarning] = useState(
    !autoLaunch && !!initialMessage && shouldPrefillInitialMessage
  );
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [currentSession, setCurrentSession] = useState<SessionConversation | null>(null);
  const persistedSessionRef = useRef<SessionConversation | null>(null);
  const [streamingOutput, setStreamingOutput] = useState('');
  const [, setSessionStreamMedia] = useState<StreamMedia | null>(null);
  const [delegateSessionState, setDelegateSessionState] = useState<{
    status: 'running' | 'completed';
    targetAgentName: string;
    targetAgentId?: string;
    delegatedChatId?: string;
    startedAt: Date;
  } | null>(null);
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  const [activeStreamId, setActiveStreamId] = useState<string | null>(null);
  const [pendingToolApproval, setPendingToolApproval] = useState<SessionPausedAction | null>(null);
  const [agentImprovementSession, setAgentImprovementSession] =
    useState<AgentImprovementSessionState | null>(null);
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publishAgentConfig, setPublishAgentConfig] = useState<AgentConfig | null>(null);
  const [publishLoading, setPublishLoading] = useState(false);
  const [agentEvaluationSession, setAgentEvaluationSession] = useState<{
    key: string;
    isOpen: boolean;
    initialMessage: string;
    provider: Provider;
    autoLaunch: boolean;
  } | null>(null);
  const [evaluationTriggered, setEvaluationTriggered] = useState(false);
  const evaluationHistoryRef = useRef<Set<string>>(new Set());
  const streamCleanupRef = useRef<(() => void) | null>(null);
  const cancelRequestedRef = useRef(false);
  const codexStreamBufferRef = useRef('');
  const approvalPauseRef = useRef(false);
  const awaitingApprovalRef = useRef(false);
  const backgroundToolWatchersRef = useRef<Map<string, { cancelled: boolean }>>(new Map());
  const resolvedToolIdsRef = useRef<Set<string>>(new Set());
  const approvedToolIdsRef = useRef<Set<string>>(new Set());
  const initializingSessionRef = useRef(false);
  const autoLaunchTriggeredRef = useRef(false);
  const activeStreamStorageKeyRef = useRef<string | null>(null);
  const activeStreamingSessionIdRef = useRef<string | null>(null);
  const initialMessageRef = useRef(initialMessage || '');
  const appliedInitialMessageRef = useRef<string | null>(null);
  const lastProcessedInitialSessionRef = useRef<string | null>(null);
  const targetRefreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const builderRefreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [targetInfo, setTargetInfo] = useState<{
    id: string;
    name: string;
    description?: string | null;
    version?: number | null;
    updatedAt?: string | null;
  } | null>(null);
  const [recentTargetUpdate, setRecentTargetUpdate] = useState<{
    version: number;
    timestamp: number;
  } | null>(null);
  const streamPreferences = useMemo(() => {
    const defaults = { browser: true, desktop: false, terminal: true };
    if (!streamPreferencesOverride) {
      return defaults;
    }
    return {
      browser:
        typeof streamPreferencesOverride.browser === 'boolean'
          ? streamPreferencesOverride.browser
          : defaults.browser,
      desktop:
        typeof streamPreferencesOverride.desktop === 'boolean'
          ? streamPreferencesOverride.desktop
          : defaults.desktop,
      terminal:
        typeof streamPreferencesOverride.terminal === 'boolean'
          ? streamPreferencesOverride.terminal
          : defaults.terminal,
    };
  }, [streamPreferencesOverride]);

  const { info, error: showError } = useToast();
  const agents = useAgentStore(state => state.agents);
  const globalInjectedAgent = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    const payload = (window as any).__AGENT_CONFIG__;
    if (payload && typeof payload === 'object') {
      return payload as Partial<AgentConfig>;
    }
    return null;
  }, []);
  const agent =
    agents.find(a => a.id === agentId) ?? agentConfigOverride ?? (globalInjectedAgent as AgentConfig | null);
  const examplePhraseEntries = useMemo(() => {
    const phrases =
      agent?.examplePhrases ??
      (Array.isArray(globalInjectedAgent?.examplePhrases)
        ? globalInjectedAgent.examplePhrases
        : []);
    return phrases
      .map(example => {
        if (!example) {
          return null;
        }
        if (typeof example === 'string') {
          const trimmed = example.trim();
          return trimmed ? { phrase: trimmed, safeForAutoLaunch: false } : null;
        }
        if (typeof example === 'object' && 'phrase' in example) {
          const value = (example as { phrase?: string; safeForAutoLaunch?: boolean }).phrase ?? '';
          const trimmed = value.trim();
          if (!trimmed) {
            return null;
          }
          return {
            phrase: trimmed,
            safeForAutoLaunch: Boolean(
              (example as { safeForAutoLaunch?: boolean }).safeForAutoLaunch
            ),
          };
        }
        return null;
      })
      .filter((entry): entry is { phrase: string; safeForAutoLaunch: boolean } => Boolean(entry));
  }, [agent?.examplePhrases]);

  const examplePhraseList = useMemo(
    () => examplePhraseEntries.map(entry => entry.phrase),
    [examplePhraseEntries]
  );
  const isPublicChatMode = useMemo(
    () => typeof window !== 'undefined' && Boolean((window as any).__PUBLIC_CHAT_MODE__),
    []
  );
  const shouldPersistSnapshots = useMemo(
    () => !isPublicChatMode && Boolean(agent?.remoteChatEnabled),
    [isPublicChatMode, agent?.remoteChatEnabled]
  );
  const registerDelegation = useDelegationStore(state => state.registerDelegation);
  const attachDelegationChild = useDelegationStore(state => state.attachChild);
  const completeDelegation = useDelegationStore(state => state.markCompleted);
  const delegationRecords = useDelegationStore(state => state.records);
  const delegationLinksByParent = useDelegationStore(state => state.linksByParent);
  const delegationLinksByChild = useDelegationStore(state => state.linksByChild);
  const markSessionActive = useSessionStreamingStore(state => state.markActive);
  const markSessionComplete = useSessionStreamingStore(state => state.markComplete);
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);
  const updateLiveStream = useSessionStreamingStore(state => state.updateLiveStream);
  const clearLiveStream = useSessionStreamingStore(state => state.clearLiveStream);
  const requestSessionNavigation = useSessionNavigationStore(state => state.requestNavigation);
  const agentName = agent?.name || agentId;
  const markStreamsEnded = useCallback(
    (targetSessionId: string, targetStreamId?: string) => {
      const storeState = useSessionStreamingStore.getState();
      const sessionStreams = storeState.liveStreams[targetSessionId];
      if (!sessionStreams) {
        return;
      }

      if (targetStreamId) {
        const existing = sessionStreams[targetStreamId];
        if (existing) {
          updateLiveStream(targetSessionId, {
            ...existing,
            status: 'ended',
            updatedAt: Date.now(),
          });
        }
        return;
      }

      Object.values(sessionStreams).forEach(existing => {
        if (!existing) {
          return;
        }
        updateLiveStream(targetSessionId, {
          ...existing,
          status: 'ended',
          updatedAt: Date.now(),
        });
      });
    },
    [updateLiveStream]
  );

  const persistChatSnapshots = useCallback(
    async (updates: {
      browserSnapshots?: Record<string, PersistedStreamSnapshotPayload | null | undefined>;
      terminalSnapshots?: Record<string, PersistedStreamSnapshotPayload | null | undefined>;
    }) => {
      if (!shouldPersistSnapshots || !agentId) {
        return;
      }

      try {
        await api.call<{ success: boolean }>({
          method: 'POST',
          path: `/remote-access/agent/${agentId}/snapshots`,
          body: updates,
        });
      } catch (error) {
        console.warn('⚠️ [AgentSessionDialog] Failed to persist remote chat snapshots:', error);
      }
    },
    [agentId, shouldPersistSnapshots]
  );

  const buildSnapshotFromMedia = useCallback(
    (
      media: StoreLiveStreamMedia | null | undefined,
      updatedAt: number,
      formatHint?: string | null,
      options?: { streamId?: string | null; sessionId?: string | null }
    ): PersistedStreamSnapshotPayload | null => {
      const normalizeFormat = (formatValue?: string | null) =>
        formatValue === 'ansi' || formatValue === 'markdown' || formatValue === 'plain'
          ? formatValue
          : undefined;

      if (!media) {
        return null;
      }

      const rawMetadata = (media as any)?.metadata;
      const metadata = rawMetadata && typeof rawMetadata === 'object' ? { ...rawMetadata } : null;
      const metadataSessionId =
        metadata && (metadata.sessionId || metadata.session_id || metadata['session-id'])
          ? extractSessionIdFromCandidate(
              metadata.sessionId ?? metadata.session_id ?? metadata['session-id']
            )
          : null;
      const metadataUriCandidates: Array<unknown> = metadata
        ? [
            metadata.sessionAssetUri,
            metadata.sessionAssetURL,
            metadata.screenshotPath,
            metadata.hostScreenshotPath,
            metadata.fileUri,
            metadata.capturePath,
          ]
        : [];
      const metadataUriSessionId =
        metadataUriCandidates
          .map(candidate => extractSessionIdFromCandidate(candidate))
          .find((value): value is string => typeof value === 'string' && value.length > 0) ?? null;
      const srcSessionId =
        typeof (media as any).src === 'string'
          ? extractSessionIdFromCandidate((media as any).src)
          : null;
      const inferredSessionId = metadataSessionId ?? metadataUriSessionId ?? srcSessionId ?? null;

      if (media.kind === 'text') {
        if (!media.text) {
          return null;
        }
        return {
          kind: 'text',
          text: media.text,
          format: media.format ?? normalizeFormat(formatHint) ?? 'plain',
          label: media.label ?? null,
          updatedAt,
          streamId:
            typeof options?.streamId === 'string' && options.streamId.trim().length > 0
              ? options.streamId
              : null,
          sessionId: options?.sessionId ?? inferredSessionId,
          metadata,
        };
      }

      if (media.kind === 'image' || media.kind === 'video') {
        if (!media.src) {
          return null;
        }
        return {
          kind: media.kind,
          src: media.src,
          mimeType: media.mimeType ?? null,
          label: media.label ?? null,
          updatedAt,
          streamId:
            typeof options?.streamId === 'string' && options.streamId.trim().length > 0
              ? options.streamId
              : null,
          sessionId: options?.sessionId ?? inferredSessionId,
          metadata,
        };
      }

      return null;
    },
    []
  );

  const handleCloseStoredStream = useCallback(
    (streamId?: string) => {
      const storeState = useSessionStreamingStore.getState();

      let resolvedSessionId: string | null = null;
      let resolvedStreamId: string | undefined;

      if (streamId && streamId.includes(':')) {
        const [candidateSession] = streamId.split(':');
        if (storeState.liveStreams[candidateSession]?.[streamId]) {
          resolvedSessionId = candidateSession;
          resolvedStreamId = streamId;
        }
      }

      if (!resolvedSessionId) {
        resolvedSessionId = currentSession?.id || sessionId || null;
      }

      if (!resolvedSessionId) {
        return;
      }

      markStreamsEnded(resolvedSessionId, resolvedStreamId);
      markSessionActive(resolvedSessionId, { streamId: null, lastActivity: Date.now() });
    },
    [currentSession?.id, sessionId, markSessionActive, markStreamsEnded]
  );

  const refreshSessionFromServer = useCallback(
    async (sessionKey: string, options?: { streamId?: string | null }) => {
      if (!sessionKey) {
        return;
      }

      try {
        const result = await api.call<{
          success: boolean;
          conversation: SessionConversation;
        }>({
          method: 'GET',
          path: `/sessions/${sessionKey}?agentId=${agentId}`,
        });

        if (result.success && result.conversation) {
          const normalizedConversation = dedupeSessionToolExecutions(result.conversation);
          setCurrentSession(normalizedConversation);
          persistedSessionRef.current = normalizedConversation;
          if (normalizedConversation.id) {
            setSessionId(prev =>
              prev === normalizedConversation.id ? prev : normalizedConversation.id
            );
          }

          markSessionActive(sessionKey, {
            hasPendingApproval: normalizedConversation.pausedAction?.status === 'pending',
            pausedAction: normalizedConversation.pausedAction ?? null,
            streamId:
              typeof options?.streamId === 'undefined'
                ? activeStreamingSessionIdRef.current === sessionKey
                  ? activeStreamId
                  : null
                : options.streamId,
            lastActivity: Date.now(),
          });
        }
      } catch (error) {
        console.warn('⚠️ [AgentSessionDialog] Failed to refresh session from server:', error);
      }
    },
    [agentId, activeStreamId, markSessionActive, setSessionId]
  );

  const handleNavigateToSession = useCallback(
    async (targetSessionId: string | null | undefined, fallbackAgentId?: string | null) => {
      if (!targetSessionId) {
        info('Delegated session is not available yet. Try again once the agent starts.');
        return;
      }

      const agentForLookup = fallbackAgentId || agentId;
      if (!agentForLookup) {
        info('Unable to determine which agent owns the delegated session.');
        return;
      }

      try {
        const result = await api.call<{ success: boolean; conversation: SessionConversation }>({
          method: 'GET',
          path: `/sessions/${targetSessionId}?agentId=${agentForLookup}`,
        });

        if (result.success && result.conversation) {
          const providerLabel = normalizeSessionProvider(result.conversation.metadata?.provider);
          requestSessionNavigation({
            agentId: result.conversation.agentId || agentForLookup,
            provider: providerLabel,
            session: result.conversation,
            source: 'delegation',
            createdAt: Date.now(),
          });
          info('Opening delegated session…');
        } else {
          info('Delegated session is not ready yet. Please try again shortly.');
        }
      } catch (error) {
        console.error('❌ [AgentSessionDialog] Failed to open delegated session:', error);
        info(
          'Unable to open delegated session automatically. Check Recent Conversations for details.'
        );
      }
    },
    [agentId, info, requestSessionNavigation]
  );

  const builderType = useMemo<BuilderType | null>(() => {
    if (!agentId) return null;
    if (agentId === 'agent-builder') return 'agent';
    if (agentId === 'tool-builder') return 'tool';
    return null;
  }, [agentId]);

  const builderCatalogRef = useRef<Map<string, BuilderCatalogEntry<any>>>(new Map());
  const builderHistoryRef = useRef<Map<string, string>>(new Map());
  const builderInitializedRef = useRef(false);
  const sessionCreatedItemsRef = useRef<Set<string>>(new Set());
  const toolMetadataCacheRef = useRef<
    Map<string, { autoExecute: boolean | null; canonicalId: string | null }>
  >(new Map());
  const toolMetadataLoadedRef = useRef(false);
  const toolMetadataLoadPromiseRef = useRef<Promise<void> | null>(null);
  const [builderHighlights, setBuilderHighlights] = useState<BuilderHighlight[]>([]);
  const [builderSyncing, setBuilderSyncing] = useState(false);
  const [toolTestCandidate, setToolTestCandidate] = useState<
    (MCPTool & { updatedAt?: string | null; version?: number | null }) | null
  >(null);
  const [agentTestCandidate, setAgentTestCandidate] = useState<AgentConfig | null>(null);
  const [agentTestInitialMessage, setAgentTestInitialMessage] = useState('');
  const [showToolTestModal, setShowToolTestModal] = useState(false);
  const [showAgentTestModal, setShowAgentTestModal] = useState(false);
  const initRequestedRef = useRef(false);

  useEffect(() => {
    if (!isOpen) {
      appliedInitialMessageRef.current = null;
    }
  }, [isOpen]);

  const resetAndClose = useCallback(() => {
    if (streamCleanupRef.current) {
      streamCleanupRef.current();
      streamCleanupRef.current = null;
    }
    if (activeStreamId && window.electronAPI?.agentSessions) {
      window.electronAPI.agentSessions.removeExecuteOneShotListeners(activeStreamId);
    }
    setActiveStreamId(null);

    setMessage('');
    setSessionId(null);
    setCurrentSession(null);
    setStreamingOutput('');
    setDelegateSessionState(null);
    setAbortController(null);
    setLoading(false);
    persistedSessionRef.current = null;
    initRequestedRef.current = false;
    if (activeStreamStorageKeyRef.current) {
      sessionStorage.removeItem(activeStreamStorageKeyRef.current);
      activeStreamStorageKeyRef.current = null;
    }
    activeStreamingSessionIdRef.current = null;
    initialMessageRef.current = '';
    appliedInitialMessageRef.current = null;
    setTargetInfo(null);
    setRecentTargetUpdate(null);
    if (targetRefreshTimeoutRef.current) {
      clearTimeout(targetRefreshTimeoutRef.current);
      targetRefreshTimeoutRef.current = null;
    }
    if (builderRefreshTimeoutRef.current) {
      clearTimeout(builderRefreshTimeoutRef.current);
      builderRefreshTimeoutRef.current = null;
    }
    onClose();
  }, [activeStreamId, onClose]);

  const resetAndCloseRef = useRef(resetAndClose);
  useEffect(() => {
    resetAndCloseRef.current = resetAndClose;
  }, [resetAndClose]);

  const safeStringify = useCallback((value: unknown): string => {
    try {
      return JSON.stringify(value);
    } catch (error) {
      console.warn(
        '⚠️ [AgentSessionDialog] Failed to stringify value for builder comparison:',
        error
      );
      return `${Date.now()}:${Math.random()}`;
    }
  }, []);

  const normalizeTool = useCallback(
    (
      raw: any
    ):
      | (MCPTool & {
          updatedAt?: string | null;
          version?: number | null;
          metadata?: any;
          testCases?: any;
        })
      | null => {
      if (!raw) {
        return null;
      }
      const id = raw.id || raw.name;
      if (!id) {
        return null;
      }

      const normalized: MCPTool & {
        updatedAt?: string | null;
        version?: number | null;
        metadata?: any;
        testCases?: any;
      } = {
        id,
        name: raw.name || id,
        description: raw.description || '',
        providerId: raw.providerId,
        category: raw.category,
        categories: raw.categories,
        tags: raw.tags,
        requiredScopes: raw.requiredScopes,
        inputSchema: raw.inputSchema,
        outputSchema: raw.outputSchema,
        examplePhrases: Array.isArray(raw.examplePhrases) ? raw.examplePhrases : undefined,
      };

      if (raw.metadata) {
        normalized.metadata = raw.metadata;
      }
      if (raw.testCases) {
        normalized.testCases = raw.testCases;
      }
      if (raw.updatedAt) {
        normalized.updatedAt = raw.updatedAt;
      }
      if (raw.version !== undefined) {
        normalized.version = raw.version;
      }

      return normalized;
    },
    []
  );

  const registerToolMetadata = useCallback((raw: any) => {
    if (!raw || typeof raw !== 'object') {
      return;
    }

    let autoExecuteValue: boolean | null = null;

    if (typeof raw.autoExecute === 'boolean') {
      autoExecuteValue = raw.autoExecute;
    } else if (typeof raw.metadata?.autoExecute === 'boolean') {
      autoExecuteValue = raw.metadata.autoExecute;
    } else {
      const flattened =
        raw.metadata && typeof raw.metadata === 'object'
          ? Object.values(raw.metadata).find(
              entry =>
                entry &&
                typeof entry === 'object' &&
                typeof (entry as any).autoExecute === 'boolean'
            )
          : null;
      if (flattened && typeof (flattened as any).autoExecute === 'boolean') {
        autoExecuteValue = (flattened as any).autoExecute;
      }
    }

    const canonicalId =
      typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : typeof raw.id === 'string' && raw.id.trim()
          ? raw.id.trim()
          : null;

    const cache = toolMetadataCacheRef.current;
    const keys = new Set<string>();

    const addKey = (value?: string) => {
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed) {
          keys.add(trimmed);
        }
      }
    };

    const addUnderscoreVariants = (value?: string) => {
      if (!value || typeof value !== 'string' || !value.includes('_')) {
        return;
      }
      const parts = value.split('_').filter(Boolean);
      for (let i = parts.length; i > 0; i--) {
        const suffix = parts.slice(-i).join('_');
        if (suffix) {
          keys.add(suffix);
        }
      }
    };

    addKey(raw.id as string | undefined);
    addKey(raw.name as string | undefined);
    addKey(raw.normalizedName as string | undefined);

    const nameString = typeof raw.name === 'string' ? raw.name : undefined;
    if (nameString && nameString.includes(':')) {
      const suffix = nameString.slice(nameString.lastIndexOf(':') + 1);
      addKey(suffix);
    }

    addUnderscoreVariants(raw.id as string | undefined);
    addUnderscoreVariants(nameString);

    keys.forEach(key => {
      cache.set(key, {
        autoExecute: autoExecuteValue,
        canonicalId,
      });
    });
  }, []);

  const ensureToolMetadataLoaded = useCallback(async () => {
    if (toolMetadataLoadedRef.current) {
      return;
    }

    if (!toolMetadataLoadPromiseRef.current) {
      toolMetadataLoadPromiseRef.current = (async () => {
        try {
          const response = await api.call<{
            tools?: any[];
            availableTools?: any[];
            unavailableTools?: any[];
            customTools?: any[];
          }>({
            method: 'GET',
            path: '/user/tools',
          });

          const available = response.tools || response.availableTools || [];
          available.forEach(registerToolMetadata);

          if (Array.isArray(response.unavailableTools)) {
            response.unavailableTools.forEach(registerToolMetadata);
          }

          if (Array.isArray(response.customTools)) {
            for (const custom of response.customTools) {
              if (!custom) continue;
              if (custom.tool && typeof custom.tool === 'object') {
                const toolData = {
                  ...(custom.tool as any),
                  id: typeof custom.id === 'string' ? custom.id : (custom.tool as any).id,
                  name: (custom.tool as any).name || custom.id,
                };
                registerToolMetadata(toolData);
              }
            }
          }
        } catch (error) {
          console.warn(
            '⚠️ [AgentSessionDialog] Failed to load tool metadata for approval checks:',
            error
          );
        } finally {
          toolMetadataLoadedRef.current = true;
          toolMetadataLoadPromiseRef.current = null;
        }
      })();
    }

    await toolMetadataLoadPromiseRef.current;
  }, [registerToolMetadata]);

  const resolveAutoExecute = useCallback(
    async (
      toolId: string
    ): Promise<{ autoExecute: boolean | null; canonicalId: string | null } | null> => {
      if (!toolId) {
        return null;
      }

      const cache = toolMetadataCacheRef.current;
      const lookup = (
        key?: string
      ): { autoExecute: boolean | null; canonicalId: string | null } | undefined => {
        if (!key) {
          return undefined;
        }
        return cache.get(key);
      };

      let cached = lookup(toolId);
      if (cached) {
        return cached;
      }

      await ensureToolMetadataLoaded();

      cached = lookup(toolId);
      if (cached) {
        return cached;
      }

      if (toolId.includes(':')) {
        const suffix = toolId.slice(toolId.lastIndexOf(':') + 1);
        const colonMatch = lookup(suffix);
        if (colonMatch) {
          return colonMatch;
        }
      }

      if (toolId.includes('_')) {
        const parts = toolId.split('_').filter(Boolean);
        for (let i = parts.length; i > 0; i--) {
          const candidate = parts.slice(-i).join('_');
          const match = lookup(candidate);
          if (match) {
            return match;
          }
        }
      }

      return null;
    },
    [ensureToolMetadataLoaded]
  );

  const fetchBuilderEntries = useCallback(async (): Promise<BuilderCatalogEntry<any>[]> => {
    if (!builderType) {
      return [];
    }

    if (builderType === 'agent') {
      const response = await api.call<{ agents?: AgentConfig[] }>({
        method: 'GET',
        path: '/agents',
      });
      const agentsList = response.agents || [];
      return agentsList
        .filter(agentItem => Boolean(agentItem?.id))
        .map(
          agentItem =>
            ({
              id: agentItem.id,
              name: agentItem.name || agentItem.id,
              signature: safeStringify(agentItem),
              updatedAt: (agentItem as any).updatedAt ?? (agentItem as any).version ?? null,
              item: agentItem,
            }) satisfies BuilderCatalogEntry<AgentConfig>
        );
    }

    const response = await api.call<{
      tools?: any[];
      availableTools?: any[];
      unavailableTools?: any[];
      customTools?: any[];
    }>({
      method: 'GET',
      path: '/user/tools',
    });

    const entries: BuilderCatalogEntry<
      MCPTool & { updatedAt?: string | null; version?: number | null }
    >[] = [];
    const seen = new Set<string>();

    const addToolEntry = (raw: any) => {
      if (!raw) {
        return;
      }

      const normalized = normalizeTool(raw);
      if (!normalized) {
        return;
      }

      const id = normalized.id || normalized.name;
      if (!id || seen.has(id)) {
        return;
      }
      seen.add(id);

      entries.push({
        id,
        name: normalized.name || id,
        signature: safeStringify(normalized),
        updatedAt: normalized.updatedAt ?? normalized.version ?? null,
        item: normalized,
      });
    };

    if (Array.isArray(response.tools)) {
      response.tools.forEach(addToolEntry);
    }

    if (Array.isArray(response.availableTools)) {
      response.availableTools.forEach(addToolEntry);
    }

    if (Array.isArray(response.unavailableTools)) {
      response.unavailableTools.forEach(addToolEntry);
    }

    if (Array.isArray(response.customTools)) {
      for (const custom of response.customTools) {
        if (!custom) continue;

        if (custom.tool && typeof custom.tool === 'object') {
          const toolData = {
            ...(custom.tool as any),
            id: typeof custom.id === 'string' ? custom.id : (custom.tool as any).id,
            name: (custom.tool as any).name || custom.id,
          };
          addToolEntry(toolData);
          continue;
        }

        addToolEntry(custom);
      }
    }

    return entries;
  }, [builderType, normalizeTool, safeStringify]);

  const captureBuilderHighlights = useCallback(
    (entries: BuilderCatalogEntry<any>[]) => {
      if (!builderType) {
        return;
      }

      if (!builderInitializedRef.current) {
        builderCatalogRef.current = new Map(entries.map(entry => [entry.id, entry]));
        builderHistoryRef.current = new Map(
          entries.map(entry => [`${builderType}:${entry.id}`, entry.signature])
        );
        builderInitializedRef.current = true;
        return;
      }

      const previous = builderCatalogRef.current;
      const nextMap = new Map<string, BuilderCatalogEntry<any>>();
      const updates: BuilderHighlight[] = [];
      const now = Date.now();

      for (const entry of entries) {
        nextMap.set(entry.id, entry);
        const prevEntry = previous.get(entry.id);
        let changeType: 'created' | 'updated' | null = null;

        if (!prevEntry) {
          changeType = 'created';
        } else if (prevEntry.signature !== entry.signature) {
          changeType = 'updated';
        }

        if (changeType) {
          const historyKey = `${builderType}:${entry.id}`;
          const lastSignature = builderHistoryRef.current.get(historyKey);
          if (lastSignature === entry.signature) {
            continue;
          }

          builderHistoryRef.current.set(historyKey, entry.signature);

          const itemName = entry.item.name || entry.item.id;
          const isSessionCreated = sessionCreatedItemsRef.current.has(itemName);

          if (builderType === 'tool') {
            updates.push({
              kind: 'tool',
              changeType,
              tool: entry.item as MCPTool,
              timestamp: now + updates.length,
              sessionCreated: isSessionCreated,
            });
          } else {
            updates.push({
              kind: 'agent',
              changeType,
              agent: entry.item as AgentConfig,
              timestamp: now + updates.length,
              sessionCreated: isSessionCreated,
            });
          }
        }
      }

      builderCatalogRef.current = nextMap;

      if (updates.length === 0) {
        return;
      }

      setBuilderHighlights(prev => {
        const combined = [...updates, ...prev];
        const seen = new Set<string>();
        const deduped: BuilderHighlight[] = [];

        for (const highlight of combined) {
          const key =
            highlight.kind === 'tool'
              ? `tool:${highlight.tool.id}:${(highlight.tool as any).updatedAt ?? highlight.timestamp}`
              : `agent:${highlight.agent.id}:${(highlight.agent as any).updatedAt ?? highlight.timestamp}`;

          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          deduped.push(highlight);
          if (deduped.length >= 6) {
            break;
          }
        }

        return deduped;
      });

      const toolUpdates = updates.filter(
        (update): update is ToolHighlight => update.kind === 'tool'
      );
      const agentUpdates = updates.filter(
        (update): update is AgentHighlight => update.kind === 'agent'
      );

      if (typeof window !== 'undefined') {
        if (toolUpdates.length > 0) {
          window.dispatchEvent(
            new CustomEvent('builder:tools-updated', {
              detail: {
                tools: toolUpdates.map(update => update.tool),
              },
            })
          );
        }
        if (agentUpdates.length > 0) {
          window.dispatchEvent(
            new CustomEvent('builder:agents-updated', {
              detail: {
                agents: agentUpdates.map(update => update.agent),
              },
            })
          );
        }
      }

      if (agentUpdates.length > 0) {
        Promise.resolve(useAgentStore.getState().refreshAgents?.()).catch(error => {
          console.warn(
            '⚠️ [AgentSessionDialog] Failed to refresh agent store after builder update:',
            error
          );
        });
      }
    },
    [builderType]
  );

  const refreshBuilderCatalog = useCallback(
    async (silent = false) => {
      if (!builderType) {
        return;
      }

      if (!silent) {
        setBuilderSyncing(true);
      }

      try {
        const entries = await fetchBuilderEntries();
        captureBuilderHighlights(entries);
      } catch (error) {
        console.error('❌ [AgentSessionDialog] Failed to refresh builder catalog:', error);
      } finally {
        if (!silent) {
          setBuilderSyncing(false);
        }
      }
    },
    [builderType, captureBuilderHighlights, fetchBuilderEntries]
  );

  const scheduleBuilderCatalogRefresh = useCallback(() => {
    void refreshBuilderCatalog(true);

    if (builderRefreshTimeoutRef.current) {
      clearTimeout(builderRefreshTimeoutRef.current);
    }

    builderRefreshTimeoutRef.current = setTimeout(() => {
      void refreshBuilderCatalog(true);
      builderRefreshTimeoutRef.current = null;
    }, 1200);
  }, [refreshBuilderCatalog]);

  const handleExecuteToolFromModal = useCallback(
    async (
      tool: MCPTool,
      parameters: Record<string, any>,
      browserProfileId?: string,
      containerProfileId?: string,
      sessionId?: string
    ) => {
      try {
        const body: any = {
          params: {
            name: tool.id,
            arguments: parameters,
          },
        };

        if (sessionId && sessionId.trim()) {
          const trimmedSession = sessionId.trim();
          body._meta = { ...(body._meta || {}), sessionId: trimmedSession };
          body.params.context = { ...(body.params.context || {}), sessionId: trimmedSession };

          if ((tool?.inputSchema as any)?.properties?.sessionId) {
            body.params.arguments = { ...body.params.arguments, sessionId: trimmedSession };
          }

          if ((tool?.inputSchema as any)?.properties?.context?.properties?.sessionId) {
            body.params.arguments = {
              ...body.params.arguments,
              context: {
                ...(body.params.arguments.context || {}),
                sessionId: trimmedSession,
              },
            };
          }
        }

        if (browserProfileId || containerProfileId) {
          body.profiles = {};
          if (browserProfileId) body.profiles.browser = browserProfileId;
          if (containerProfileId) body.profiles.terminal = containerProfileId;
        }

        return await api.call({
          method: 'POST',
          path: '/agents/root-agent/tools/execute',
          body,
        });
      } catch (error) {
        console.error('❌ [AgentSessionDialog] Tool execution failed:', error);
        throw error;
      }
    },
    []
  );

  const handleOpenToolTest = useCallback((tool: MCPTool) => {
    setToolTestCandidate(tool);
    setShowToolTestModal(true);
  }, []);

  const handleOpenAgentTest = useCallback((agentConfig: AgentConfig, initialPrompt?: string) => {
    setAgentTestCandidate(agentConfig);
    setAgentTestInitialMessage(initialPrompt ? initialPrompt.trim() : '');
    setShowAgentTestModal(true);
  }, []);

  const handleOpenPublishDialog = useCallback(async () => {
    const activeSession = currentSession ?? persistedSessionRef.current;
    if (!activeSession?.agentId) {
      showError('This session is missing agent metadata, so publishing is unavailable.');
      return;
    }

    setPublishLoading(true);
    setPublishAgentConfig(null);
    try {
      const agentConfig = await api.call<AgentConfig>({
        method: 'GET',
        path: `/agents/${activeSession.agentId}`,
      });
      setPublishAgentConfig(agentConfig);
      setPublishDialogOpen(true);
    } catch (error) {
      console.error('❌ [AgentSessionDialog] Failed to load agent for publish dialog:', error);
      showError('Unable to load agent details for publishing. Please try again.');
    } finally {
      setPublishLoading(false);
    }
  }, [api, currentSession, showError]);

  const handleClosePublishDialog = useCallback(() => {
    setPublishDialogOpen(false);
    setPublishAgentConfig(null);
  }, []);

  const handleLaunchEvaluationSession = useCallback(() => {
    if (evaluationTriggered) {
      return;
    }
    const activeSession = currentSession ?? persistedSessionRef.current;
    if (!activeSession) {
      showError('Session data is still loading. Try again once the session finishes initializing.');
      return;
    }

    const evaluationPrompt = buildSessionEvaluationPrompt(activeSession);
    if (activeSession.id) {
      evaluationHistoryRef.current.add(activeSession.id);
    }
    setEvaluationTriggered(true);
    setAgentEvaluationSession({
      key: `evaluation-${activeSession.id}-${Date.now()}`,
      isOpen: true,
      initialMessage: evaluationPrompt,
      provider: selectedProvider,
      autoLaunch: true,
    });
  }, [currentSession, evaluationTriggered, selectedProvider, showError]);
  void handleLaunchEvaluationSession;

  const handleRequestAgentImprovement = useCallback(
    async ({ additionalNotes, startDirectory }: ImprovementRequestOptions) => {
      const activeSession = currentSession ?? persistedSessionRef.current;
      if (!activeSession) {
        showError(
          'Session data is still loading. Try again once the session finishes initializing.'
        );
        return;
      }

      try {
        const agentConfig = await api.call<AgentConfig>({
          method: 'GET',
          path: `/agents/${agentId}`,
        });

        if (!agentConfig) {
          throw new Error('Agent configuration could not be loaded.');
        }

        const fallbackStartDirectory = (() => {
          if (startDirectory && startDirectory.trim().length > 0) {
            return startDirectory.trim();
          }
          if (agentConfig.startDirectory && agentConfig.startDirectory.trim().length > 0) {
            return agentConfig.startDirectory.trim();
          }
          const projectPath = activeSession.metadata?.project;
          if (projectPath && projectPath.trim().length > 0) {
            return projectPath.trim();
          }
          if (import.meta.env?.DEV) {
            return '/Users/allen/Projects/aglit-ai';
          }
          return '';
        })();

        const improvementPrompt = buildAgentImprovementPrompt({
          agentConfig,
          session: activeSession,
          additionalNotes,
          startDirectory: fallbackStartDirectory,
        });

        const version = (agentConfig as any)?.version ?? null;
        const updatedAt = (agentConfig as any)?.updatedAt ?? null;

        setAgentImprovementSession({
          isOpen: true,
          initialMessage: improvementPrompt,
          provider: selectedProvider,
          enhancementTarget: {
            id: agentId,
            name: agentConfig.name || activeSession.agentName,
            description:
              agentConfig.shortDescription || agentConfig.description || activeSession.title,
            version,
            updatedAt,
            summaryTitle: 'Improve Agent',
          },
        });
      } catch (error) {
        console.error('❌ [AgentSessionDialog] Failed to launch agent improvement session:', error);
        showError('Unable to start agent improvement session. Please try again.');
      }
    },
    [agentId, api, currentSession, selectedProvider, showError]
  );

  // No longer needed - JSON mode provides clean text output

  const enhancementSummaryTitle = useMemo(() => {
    if (enhancementTarget?.summaryTitle) {
      return enhancementTarget.summaryTitle;
    }
    return enhancementTarget ? 'Launch Enhanced Agent' : 'Launch Session';
  }, [enhancementTarget]);

  const refreshTargetInfo = useCallback(async () => {
    if (!isOpen || !enhancementTarget) {
      return;
    }

    try {
      const agent = await api.call<AgentConfig | undefined>({
        method: 'GET',
        path: `/agents/${enhancementTarget.id}`,
      });

      if (!agent) {
        return;
      }

      setTargetInfo(prev => {
        const previousVersion = prev?.version ?? enhancementTarget.version ?? null;
        const nextVersion = typeof agent.version === 'number' ? agent.version : null;

        if (nextVersion !== null) {
          if (previousVersion === null || nextVersion > previousVersion) {
            setRecentTargetUpdate({ version: nextVersion, timestamp: Date.now() });
          }
        }

        return {
          id: enhancementTarget.id,
          name: agent.name || enhancementTarget.name,
          description: agent.shortDescription || agent.description || enhancementTarget.description,
          version: nextVersion,
          updatedAt: agent.updatedAt || enhancementTarget.updatedAt || null,
        };
      });
    } catch (error) {
      console.error('❌ [AgentSessionDialog] Failed to refresh enhancement target info:', error);
    }
  }, [enhancementTarget, isOpen]);

  const scheduleTargetRefresh = useCallback(
    (delay = 0) => {
      if (!enhancementTarget || !isOpen) {
        return;
      }

      if (targetRefreshTimeoutRef.current) {
        return;
      }

      targetRefreshTimeoutRef.current = setTimeout(() => {
        targetRefreshTimeoutRef.current = null;
        void refreshTargetInfo();
      }, delay);
    },
    [enhancementTarget, isOpen, refreshTargetInfo]
  );

  useEffect(() => {
    if (currentSession) {
      persistedSessionRef.current = currentSession;
    }
  }, [currentSession, markSessionActive]);

  useEffect(() => {
    const session = currentSession ?? persistedSessionRef.current;
    if (!session) {
      return;
    }

    const pendingExecution = session.toolExecutions
      ?.slice()
      .reverse()
      .find(execution => {
        if (!execution) {
          return false;
        }
        if (resolvedToolIdsRef.current.has(execution.id)) {
          return false;
        }
        const metadata = execution.metadata as Record<string, any> | undefined;
        const awaitingApproval =
          execution.approvalStatus === 'pending' || execution.result === 'PENDING_APPROVAL';
        if (!awaitingApproval) {
          return false;
        }
        if (metadata?.isExecuting) {
          return false;
        }
        return true;
      });

    if (pendingExecution) {
      const metadata = pendingExecution.metadata as Record<string, any> | undefined;
      const resolvedId =
        metadata && typeof metadata.resolvedToolId === 'string'
          ? metadata.resolvedToolId
          : pendingExecution.toolName;
      const message =
        metadata && typeof metadata.message === 'string' ? metadata.message : undefined;
      const pendingAction: SessionPausedAction = {
        id: pendingExecution.id,
        type: 'tool',
        status: 'pending',
        createdAt:
          pendingExecution.timestamp instanceof Date
            ? pendingExecution.timestamp
            : new Date(pendingExecution.timestamp ?? Date.now()),
        agentId: session.agentId,
        sessionId: session.id,
        tool: {
          name: pendingExecution.toolName,
          resolvedId,
          arguments: pendingExecution.arguments || {},
        },
        message,
      };

      awaitingApprovalRef.current = true;
      setPendingToolApproval(prev =>
        prev && prev.id === pendingExecution.id ? prev : pendingAction
      );
      approvalPauseRef.current = true;
      const sessionKey = session.id;
      if (sessionKey) {
        markSessionActive(sessionKey, { hasPendingApproval: true, pausedAction: pendingAction });
      }
    } else if (
      session.pausedAction &&
      session.pausedAction.status === 'pending' &&
      !resolvedToolIdsRef.current.has(session.pausedAction.id)
    ) {
      awaitingApprovalRef.current = true;
      setPendingToolApproval(prev =>
        prev && prev.id === session.pausedAction?.id ? prev : session.pausedAction || null
      );
      approvalPauseRef.current = true;
      if (session.pausedAction?.sessionId) {
        markSessionActive(session.pausedAction.sessionId, {
          hasPendingApproval: true,
          pausedAction: session.pausedAction,
        });
      }
    } else {
      approvalPauseRef.current = false;
      awaitingApprovalRef.current = false;
      setPendingToolApproval(null);
      if (session.id) {
        const isStreaming =
          activeStreamingSessionIdRef.current === session.id || Boolean(activeStreamId);
        markSessionActive(session.id, {
          hasPendingApproval: false,
          pausedAction: null,
          streamId: isStreaming ? (activeStreamId ?? null) : null,
          lastActivity: Date.now(),
        });
        if (!isStreaming) {
          markSessionComplete(session.id);
        }
      }
    }
  }, [currentSession, markSessionActive]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    // When a one-click example launches a fresh session we set autoLaunch to true and
    // immediately start streaming. That streaming updates activeSessions which would
    // normally retrigger this effect. Without this guard we would constantly reset the
    // session state, call executeMessage again, and create infinite sessions.
    const autoLaunchInFlight = autoLaunch && autoLaunchTriggeredRef.current && !initialSession;
    if (autoLaunchInFlight) {
      return;
    }

    if (streamCleanupRef.current) {
      streamCleanupRef.current();
      streamCleanupRef.current = null;
    }
    setActiveStreamId(null);
    cancelRequestedRef.current = false;
    codexStreamBufferRef.current = '';

    const normalizedInitial = typeof initialMessage === 'string' ? initialMessage : '';

    initialMessageRef.current = normalizedInitial;

    const shouldPrefillMessage = shouldPrefillInitialMessage && !autoLaunch;
    if (shouldPrefillMessage) {
      if (appliedInitialMessageRef.current !== normalizedInitial) {
        setMessage(normalizedInitial);
        appliedInitialMessageRef.current = normalizedInitial;
      }
    } else {
      appliedInitialMessageRef.current = null;
      setMessage('');
    }
    setSelectedProvider(provider);
    if (initialSession) {
      persistedSessionRef.current = initialSession;
      initRequestedRef.current = true;
      setSessionId(initialSession.id);
      setCurrentSession(initialSession);
      persistedSessionRef.current = initialSession;
    } else if (persistedSessionRef.current) {
      setSessionId(persistedSessionRef.current.id);
      initRequestedRef.current = true;
      setCurrentSession(persistedSessionRef.current);
    } else {
      setSessionId(null);
      setCurrentSession(null);
    }
    setStreamingOutput('');
    setAbortController(null);
    setLoading(false);

    if (enhancementTarget) {
      setTargetInfo({
        id: enhancementTarget.id,
        name: enhancementTarget.name,
        description: enhancementTarget.description,
        version: enhancementTarget.version ?? null,
        updatedAt: enhancementTarget.updatedAt ?? null,
      });
      setRecentTargetUpdate(null);
      scheduleTargetRefresh();
    } else {
      setTargetInfo(null);
      setRecentTargetUpdate(null);
    }

    if (initialSession) {
      // Use provided session
      setCurrentSession(initialSession);
      setSessionId(initialSession.id);
      setSelectedProvider(normalizeSessionProvider(initialSession.metadata?.provider));

      // Restore session-created items from tool executions
      if (builderType && initialSession.toolExecutions) {
        for (const toolExecution of initialSession.toolExecutions) {
          const toolName = toolExecution.toolName;
          const isCreateTool = toolName?.includes('create_tool');
          const isUpdateTool = toolName?.includes('update_tool');
          const isCreateAgent = toolName?.includes('create_agent');
          const isUpdateAgent = toolName?.includes('update_agent');

          if (
            (builderType === 'tool' && (isCreateTool || isUpdateTool)) ||
            (builderType === 'agent' && (isCreateAgent || isUpdateAgent))
          ) {
            const itemName =
              toolExecution.arguments?.name ||
              toolExecution.arguments?.toolName ||
              toolExecution.arguments?.agentName;
            if (itemName && !toolExecution.isError) {
              console.log(
                `🔧 [AgentSessionDialog] Restoring session-created item from history: ${itemName}`
              );
              sessionCreatedItemsRef.current.add(itemName);
            }
          }
        }
      }

      // If this session is still actively streaming, restore the streaming UI state
      // Use getState() to read current value without subscribing to changes
      const currentActiveSessions = useSessionStreamingStore.getState().activeSessions;
      const activeEntry = currentActiveSessions[initialSession.id];
      const isSessionActive = Boolean(activeEntry);
      if (isSessionActive) {
        console.log('📋 [AgentSessionDialog] Reopened active session:', initialSession.id);
        if (activeEntry?.streamId) {
          setActiveStreamId(activeEntry.streamId);
        }
        setLoading(true);
      } else {
        setLoading(false);
      }
    } else if (!initRequestedRef.current && !initializingSessionRef.current) {
      initRequestedRef.current = true;
      initializingSessionRef.current = true;
      let cancelled = false;

      (async () => {
        try {
          // In public chat mode, agent ID is derived from subdomain
          const isPublicChatMode =
            typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__;
          const sessionInitPath = isPublicChatMode
            ? '/sessions/init'
            : `/agents/${agentId}/sessions/init`;

          const initRequestBody: Record<string, any> = {};
          if (!isPublicChatMode) {
            initRequestBody.provider = provider;
          }

          const init = await api.call<{
            success: boolean;
            sessionId?: string;
            provider?: string;
            model?: string | null;
          }>({
            method: 'POST',
            path: sessionInitPath,
            body: initRequestBody,
          });

          if (!init?.success || typeof init.sessionId !== 'string' || !init.sessionId.trim()) {
            throw new Error('Session initialization failed');
          }

          if (cancelled) {
            return;
          }

          const initializedSessionId = init.sessionId.trim();
          const normalizedProvider = normalizeSessionProvider(init.provider);
          const normalizedModel =
            typeof init.model === 'string' && init.model.trim() ? init.model.trim() : undefined;

          const newSession: SessionConversation = {
            id: initializedSessionId,
            agentId,
            agentName,
            sessionPath: '',
            startTime: new Date(),
            lastActivity: new Date(),
            title: normalizedInitial
              ? normalizedInitial.substring(0, 60) + (normalizedInitial.length > 60 ? '...' : '')
              : 'New Session',
            messages: [],
            toolExecutions: [],
            metadata: {
              provider: normalizedProvider,
              ...(normalizedModel ? { model: normalizedModel } : {}),
            },
          };

          persistedSessionRef.current = newSession;
          initRequestedRef.current = true;
          setSessionId(initializedSessionId);
          setCurrentSession(newSession);
          setSelectedProvider(normalizedProvider);
        } catch (initError) {
          console.error('❌ [AgentSessionDialog] Failed to initialize session:', initError);
          if (!cancelled) {
            alert(
              `Failed to start session: ${initError instanceof Error ? initError.message : 'Unknown error'}`
            );
            resetAndCloseRef.current?.();
          }
          initRequestedRef.current = false;
        } finally {
          initializingSessionRef.current = false;
        }
      })();

      return () => {
        cancelled = true;
      };
    }
  }, [
    agentId,
    agentName,
    autoLaunch,
    builderType,
    enhancementTarget,
    initialMessage,
    initialSession,
    isOpen,
    provider,
    scheduleTargetRefresh,
    shouldPrefillInitialMessage,
  ]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const currentId = currentSession?.id || sessionId || null;
    if (!currentId) return;

    const key = `agent-session-stream-${currentId}`;
    if (activeStreamStorageKeyRef.current === key) {
      return;
    }

    activeStreamStorageKeyRef.current = key;
    const saved = sessionStorage.getItem(key);
    if (saved) {
      setStreamingOutput(saved);
    } else {
      setStreamingOutput('');
    }
  }, [isOpen, currentSession?.id, sessionId]);

  useEffect(() => {
    const key = activeStreamStorageKeyRef.current;
    if (!key) return;

    if (streamingOutput) {
      sessionStorage.setItem(key, streamingOutput);
    } else {
      sessionStorage.removeItem(key);
    }
  }, [streamingOutput]);

  const handleCancel = useCallback(
    (options?: { silent?: boolean; keepActive?: boolean }) => {
      console.log('🛑 [AgentSessionDialog] Cancelling active request');

      cancelRequestedRef.current = true;

      if (abortController) {
        abortController.abort();
      }

      const activeSessionKey = currentSession?.id || sessionId;
      const storedStreamId = activeSessionKey ? activeSessions[activeSessionKey]?.streamId : null;
      const streamIdToCancel = activeStreamId || storedStreamId || null;

      if (streamIdToCancel && window.electronAPI?.agentSessions) {
        try {
          window.electronAPI.agentSessions.cancelExecuteOneShot(streamIdToCancel);
          window.electronAPI.agentSessions.removeExecuteOneShotListeners(streamIdToCancel);
        } catch (error) {
          console.warn(
            '⚠️ [AgentSessionDialog] Failed to cancel provider invocation stream:',
            error
          );
        }
      } else if (streamIdToCancel && !window.electronAPI?.agentSessions) {
        void api
          .call<{ success: boolean }>({
            method: 'POST',
            path: `/provider-invocations/streams/${encodeURIComponent(streamIdToCancel)}/cancel`,
          })
          .catch(error => {
            console.warn('⚠️ [AgentSessionDialog] Failed to cancel stream via API:', error);
          });
      }

      if (streamCleanupRef.current) {
        streamCleanupRef.current();
        streamCleanupRef.current = null;
      }

      setActiveStreamId(null);

      setAbortController(null);
      setLoading(false);
      setDelegateSessionState(null);
      if (!options?.silent) {
        info('Session request cancelled');
      }
      if (!options?.keepActive && activeStreamingSessionIdRef.current) {
        markSessionComplete(activeStreamingSessionIdRef.current);
        activeStreamingSessionIdRef.current = null;
      }
    },
    [
      abortController,
      activeSessions,
      activeStreamId,
      currentSession?.id,
      info,
      markSessionComplete,
      sessionId,
    ]
  );

  const executeMessage = useCallback(
    async (
      overrideMessage?: string,
      options?: { bypassApprovalGuard?: boolean; clearDraft?: boolean; suppressUserEcho?: boolean }
    ) => {
      if (!options?.bypassApprovalGuard && (awaitingApprovalRef.current || pendingToolApproval)) {
        console.warn('⚠️ [AgentSessionDialog] Attempted to send while a tool approval is pending.');
        return;
      }
      approvalPauseRef.current = false;
      const sourceMessage = typeof overrideMessage === 'string' ? overrideMessage : message;
      const trimmedMessage = sourceMessage.trim();
      const trimmedInitialPrompt = initialMessageRef.current.trim();
      const isFollowUp = Boolean(sessionId);

      const shouldIncludeInitialPrompt = Boolean(
        !isFollowUp &&
          trimmedInitialPrompt &&
          (!shouldPrefillInitialMessage || trimmedInitialPrompt !== trimmedMessage)
      );

      const segments: string[] = [];
      if (shouldIncludeInitialPrompt) {
        segments.push(trimmedInitialPrompt);
      }
      if (
        trimmedMessage &&
        !(shouldIncludeInitialPrompt && trimmedMessage === trimmedInitialPrompt)
      ) {
        segments.push(trimmedMessage);
      }

      const combinedMessage =
        segments.length > 0 ? segments.join('\n\n').trim() : trimmedMessage || trimmedInitialPrompt;

      if (!combinedMessage) return;

      const shouldRecordUser = !options?.suppressUserEcho;

      if (!overrideMessage || options?.clearDraft || options?.suppressUserEcho) {
        setMessage('');
      }
      const messageContent = isFollowUp
        ? combinedMessage
        : ensureAskPrefix(agentName, combinedMessage);
      const metadataProvider = currentSession?.metadata?.provider;
      const providerForRequest =
        metadataProvider === 'claude' || metadataProvider === 'codex'
          ? metadataProvider
          : selectedProvider;
      const metadataModel =
        typeof currentSession?.metadata?.model === 'string'
          ? currentSession.metadata.model
          : undefined;
      const modelForRequest = metadataModel;
      const existingSessionId = sessionId || currentSession?.id;

      setLoading(true);

      let sessionToUse = existingSessionId;
      let effectiveProvider: 'claude' | 'codex' = providerForRequest;
      let effectiveModel = modelForRequest ?? null;
      let sourceSession = currentSession ?? persistedSessionRef.current;

      let finalSessionId: string | null = null;
      const browserStreamingEnabled = streamPreferences.browser;
      const desktopStreamingEnabled = streamPreferences.desktop;

      if (!sessionToUse) {
        try {
          // In public chat mode, agent ID is derived from subdomain
          const isPublicChatMode =
            typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__;
          const sessionInitPath = isPublicChatMode
            ? '/sessions/init'
            : `/agents/${agentId}/sessions/init`;

          const initRequestBody: Record<string, any> = {};
          if (!isPublicChatMode) {
            initRequestBody.provider = providerForRequest;
          }
          if (modelForRequest) {
            initRequestBody.model = modelForRequest;
          }

          const init = await api.call<{
            success: boolean;
            sessionId?: string;
            provider?: string;
            model?: string | null;
          }>({
            method: 'POST',
            path: sessionInitPath,
            body: initRequestBody,
          });

          if (!(init?.success && typeof init.sessionId === 'string' && init.sessionId.trim())) {
            throw new Error('Session initialization failed');
          }

          sessionToUse = init.sessionId.trim();
          if (init.provider) {
            effectiveProvider = normalizeSessionProvider(init.provider);
          }
          if (typeof init.model === 'string' && init.model.trim()) {
            effectiveModel = init.model.trim();
          }

          if (sourceSession) {
            sourceSession = {
              ...sourceSession,
              id: sessionToUse,
              metadata: {
                ...sourceSession.metadata,
                provider: effectiveProvider,
                ...(effectiveModel ? { model: effectiveModel } : {}),
              },
            };
          }
        } catch (initError) {
          console.error('❌ [AgentSessionDialog] Failed to initialize session:', initError);
          setLoading(false);
          setAbortController(null);
          setActiveStreamId(null);
          alert(
            `Failed to start session: ${initError instanceof Error ? initError.message : 'Unknown error'}`
          );
          return;
        }
      }

      if (
        activeStreamingSessionIdRef.current &&
        activeStreamingSessionIdRef.current !== sessionToUse
      ) {
        markSessionComplete(activeStreamingSessionIdRef.current);
      }

      activeStreamingSessionIdRef.current = sessionToUse;
      let trackedSessionId = sessionToUse;

      try {
        if (streamCleanupRef.current) {
          streamCleanupRef.current();
          streamCleanupRef.current = null;
        }

        cancelRequestedRef.current = false;

        setStreamingOutput('');
        setDelegateSessionState(null);
        setAbortController(null);

        analyticsService.trackEvent('agent_one_shot_launched', {
          agent_id: agentId,
          provider: effectiveProvider,
          source: existingSessionId ? 'agent_session_dialog_follow_up' : 'agent_session_dialog',
          timestamp: Date.now(),
          session_id: sessionToUse,
        });

        console.log('🚀 [AgentSessionDialog] Sending message', {
          agentId,
          provider: effectiveProvider,
          sessionId: sessionToUse,
        });

        const baseSession: SessionConversation = sourceSession
          ? (() => {
              const messages = sourceSession.messages ? [...sourceSession.messages] : [];
              if (shouldRecordUser) {
                messages.push({
                  role: 'user',
                  content: messageContent,
                  timestamp: new Date(),
                });
              }

              return {
                ...sourceSession,
                id: sessionToUse,
                lastActivity: new Date(),
                metadata: {
                  ...sourceSession.metadata,
                  provider: effectiveProvider,
                  ...(effectiveModel ? { model: effectiveModel } : {}),
                },
                messages,
                toolExecutions: sourceSession.toolExecutions
                  ? [...sourceSession.toolExecutions]
                  : [],
                pausedAction: sourceSession.pausedAction ?? null,
              };
            })()
          : {
              id: sessionToUse,
              agentId,
              agentName,
              sessionPath: '',
              startTime: new Date(),
              lastActivity: new Date(),
              title: messageContent.substring(0, 60) + (messageContent.length > 60 ? '...' : ''),
              messages: shouldRecordUser
                ? [
                    {
                      role: 'user',
                      content: messageContent,
                      timestamp: new Date(),
                    },
                  ]
                : [],
              toolExecutions: [],
              pausedAction: null,
              metadata: {
                provider: effectiveProvider,
                ...(effectiveModel ? { model: effectiveModel } : {}),
              },
            };

        const normalizedBaseSession = dedupeSessionToolExecutions(baseSession);

        persistedSessionRef.current = normalizedBaseSession;
        initRequestedRef.current = true;
        markSessionActive(sessionToUse, {
          agentId,
          agentName,
          title: normalizedBaseSession.title,
          provider: effectiveProvider,
          lastActivity: Date.now(),
        });

        setSessionId(sessionToUse);
        setCurrentSession(normalizedBaseSession);
        if (enhancementTarget) {
          scheduleTargetRefresh();
        }
        initialMessageRef.current = '';
        let streamedSessionId: string | null = null;
        let streamingAccumulator = '';
        let claudeActiveMessageIndex: number | null = null;
        let claudeLastCompletedMessageIndex: number | null = null;
        let streamError: Error | null = null;

        const processEvent = async (event: any, { throwOnError }: { throwOnError: boolean }) => {
          if (!event || typeof event !== 'object') {
            return;
          }

          if (
            !browserStreamingEnabled &&
            (event.type === 'browser_stream_begin' ||
              event.type === 'browser_stream_frame' ||
              event.type === 'browser_stream_end')
          ) {
            return;
          }

          if (event.type === 'browser_stream_begin') {
            const payload = event.data || {};
            const sessionKey = resolveStreamSessionId(payload, trackedSessionId || sessionToUse);
            if (sessionKey) {
              const streamId = getBrowserStreamId(sessionKey);
              clearLiveStream(sessionKey);
              markSessionActive(sessionKey, {
                streamId,
                lastActivity: Date.now(),
              });
              updateLiveStream(sessionKey, {
                streamId,
                title: BROWSER_STREAM_DEFAULT_LABEL,
                media: {
                  kind: 'text',
                  text: 'Connecting to browser stream…',
                  label: BROWSER_STREAM_DEFAULT_LABEL,
                  format: 'plain',
                },
                updatedAt: Date.now(),
                toolName: BROWSER_STREAM_DEFAULT_LABEL,
                status: 'running',
              });
            }
            setSessionStreamMedia(null);
            return;
          }

          if (event.type === 'browser_stream_frame') {
            const payload = event.data || {};
            const sessionKey = resolveStreamSessionId(payload, trackedSessionId || sessionToUse);
            const parsedMedia = parseBrowserStreamFrame(payload);

            if (parsedMedia && sessionKey) {
              const streamId = getBrowserStreamId(sessionKey);
              setSessionStreamMedia({
                kind: parsedMedia.kind,
                src: parsedMedia.src,
                mimeType: parsedMedia.mimeType,
                label: parsedMedia.label,
                metadata: payload.metadata || null,
              });
              updateLiveStream(sessionKey, {
                streamId,
                title: parsedMedia.label || BROWSER_STREAM_DEFAULT_LABEL,
                media: {
                  kind: parsedMedia.kind,
                  src: parsedMedia.src,
                  mimeType: parsedMedia.mimeType,
                  label: parsedMedia.label,
                },
                updatedAt: parsedMedia.updatedAt,
                toolName: parsedMedia.label,
                format: payload.format,
                status: 'running',
              });
              markSessionActive(sessionKey, {
                streamId,
                lastActivity: parsedMedia.updatedAt,
              });
            }

            return;
          }

          if (event.type === 'asset_image_stream') {
            const payload = event.data || {};
            const sessionKey = resolveStreamSessionId(payload, trackedSessionId || sessionToUse);
            const parsedMedia = parseBrowserStreamFrame(payload);

            if (parsedMedia && sessionKey) {
              const streamId = `${sessionKey}:asset-image`;
              setSessionStreamMedia({
                kind: parsedMedia.kind,
                src: parsedMedia.src,
                mimeType: parsedMedia.mimeType,
                label: parsedMedia.label,
                metadata: payload.metadata || null,
              });
              updateLiveStream(sessionKey, {
                streamId,
                title: parsedMedia.label || 'Asset Citation',
                media: {
                  kind: parsedMedia.kind,
                  src: parsedMedia.src,
                  mimeType: parsedMedia.mimeType,
                  label: parsedMedia.label,
                },
                updatedAt: parsedMedia.updatedAt,
                toolName: 'cite_from_asset',
                format: payload.format,
                status: 'running',
              });
              markSessionActive(sessionKey, {
                streamId,
                lastActivity: parsedMedia.updatedAt,
              });
            }

            return;
          }

          if (event.type === 'browser_stream_end') {
            const payload = event.data || {};
            const sessionKey = resolveStreamSessionId(payload, trackedSessionId || sessionToUse);
            if (sessionKey) {
              const storeState = useSessionStreamingStore.getState();
              const existingStreams = storeState.liveStreams[sessionKey];
              if (existingStreams) {
                const now = Date.now();
                const browserSnapshots: Record<string, PersistedStreamSnapshotPayload | null> = {};
                const browserStreamId = getBrowserStreamId(sessionKey);

                for (const existing of Object.values(existingStreams)) {
                  updateLiveStream(sessionKey, {
                    streamId: existing.streamId,
                    title: existing.title,
                    media: existing.media,
                    updatedAt: now,
                    toolName: existing.toolName,
                    format: existing.format,
                    status: 'ended',
                  });

                  const isBrowserStream =
                    existing.streamId === browserStreamId ||
                    (existing.streamId?.includes(':browser') ?? false) ||
                    (existing.toolName?.toLowerCase().includes('browser') ?? false);

                  if (isBrowserStream) {
                    const snapshot = buildSnapshotFromMedia(existing.media, now, existing.format, {
                      streamId: existing.streamId,
                      sessionId: sessionKey,
                    });
                    if (snapshot) {
                      const key =
                        snapshot.streamId && snapshot.streamId.trim().length > 0
                          ? snapshot.streamId
                          : (existing.streamId ?? browserStreamId);
                      browserSnapshots[key] = snapshot;
                    }
                  }
                }

                if (Object.keys(browserSnapshots).length > 0) {
                  persistChatSnapshots({ browserSnapshots });
                } else if (browserStreamId) {
                  persistChatSnapshots({ browserSnapshots: { [browserStreamId]: null } });
                }
              }
              markSessionActive(sessionKey, {
                streamId: null,
                lastActivity: Date.now(),
              });
            }
            return;
          }

          if (event.type === 'tool_approval_required') {
            event.type = 'paused_action_created';
          } else if (event.type === 'tool_approval_resolved') {
            event.type = 'paused_action_resolved';
          }

          if (approvalPauseRef.current) {
            const allowedDuringPause = new Set([
              'paused_action_created',
              'paused_action_resolved',
              'tool_approval_required', // backward compatibility with older events
              'tool_approval_resolved',
              'tool_start',
              'tool_complete',
              'tool_error',
              'error',
              'complete',
            ]);
            if (!allowedDuringPause.has(event.type)) {
              // Ignore streaming tokens while waiting for approval
              return;
            }
          }

          if (event.type === 'system_message') {
            const normalizedChunk =
              typeof event.data === 'string'
                ? event.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
                : '';

            if (!normalizedChunk) {
              return;
            }

            // Add system message to currentSession.messages so SessionViewerDialog can display it
            setCurrentSession(prev => {
              if (!prev) return prev;

              const messages = prev.messages ? [...prev.messages] : [];

              // Check if system message already exists
              const hasSystemMessage = messages.some(msg => msg.role === 'system');

              if (!hasSystemMessage) {
                // Add system message at the beginning
                messages.unshift({
                  role: 'system',
                  content: normalizedChunk,
                  timestamp: new Date(),
                });
              }

              return {
                ...prev,
                messages,
                lastActivity: new Date(),
              };
            });

            return;
          }

          if (
            effectiveProvider === 'claude' &&
            event.type === 'stream_event' &&
            event.event &&
            typeof event.event === 'object'
          ) {
            const innerEvent = event.event as Record<string, any>;
            const messageRole = innerEvent?.message?.role;

            if (innerEvent.type === 'message_start' && messageRole === 'assistant') {
              streamingAccumulator = '';
              claudeLastCompletedMessageIndex = null;
              setStreamingOutput('');

              setCurrentSession(prev => {
                if (!prev) return prev;

                const messages = prev.messages ? [...prev.messages] : [];
                claudeActiveMessageIndex = messages.length;
                messages.push({
                  role: 'assistant',
                  content: '',
                  timestamp: new Date(),
                });

                return {
                  ...prev,
                  messages,
                  lastActivity: new Date(),
                };
              });
              return;
            }

            if (innerEvent.type === 'message_stop') {
              claudeLastCompletedMessageIndex = claudeActiveMessageIndex;
              claudeActiveMessageIndex = null;
              return;
            }
          }

          if (event.type === 'output' || event.type === 'error_output') {
            const normalizedChunk =
              typeof event.data === 'string'
                ? event.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
                : '';

            if (!normalizedChunk) {
              setCurrentSession(prev => {
                if (!prev) return prev;
                return {
                  ...prev,
                  toolExecutions: dedupeToolExecutions(
                    prev.toolExecutions,
                    prev.metadata?.provider
                  ),
                  lastActivity: new Date(),
                };
              });
              return;
            }

            // JSON mode provides clean text - no filtering needed
            streamingAccumulator += normalizedChunk;
            setStreamingOutput(streamingAccumulator);

            setCurrentSession(prev => {
              if (!prev) return prev;
              const messages = prev.messages ? [...prev.messages] : [];

              if (
                effectiveProvider === 'claude' &&
                claudeActiveMessageIndex !== null &&
                claudeActiveMessageIndex >= 0 &&
                claudeActiveMessageIndex < messages.length &&
                messages[claudeActiveMessageIndex]?.role === 'assistant'
              ) {
                messages[claudeActiveMessageIndex] = {
                  ...messages[claudeActiveMessageIndex],
                  content: streamingAccumulator,
                  timestamp: new Date(),
                };
              } else {
                const lastMessageIndex = messages.length - 1;
                const lastMessage = messages[lastMessageIndex];

                if (lastMessage && lastMessage.role === 'assistant') {
                  messages[lastMessageIndex] = {
                    ...lastMessage,
                    content: streamingAccumulator,
                    timestamp: new Date(),
                  };
                } else {
                  messages.push({
                    role: 'assistant',
                    content: streamingAccumulator,
                    timestamp: new Date(),
                  });
                }
              }

              return {
                ...prev,
                messages,
                lastActivity: new Date(),
              };
            });

            codexStreamBufferRef.current += normalizedChunk;

            return;
          }

          if (event.type === 'message_added') {
            // Codex sends separate message events for each reasoning step
            console.log('💬 [AgentSessionDialog] New message added:', event.message);
            let resolvedTargetIndex: number | null = null;
            setCurrentSession(prev => {
              if (!prev) return prev;
              const messages = prev.messages ? [...prev.messages] : [];

              if (effectiveProvider === 'claude') {
                if (
                  claudeLastCompletedMessageIndex !== null &&
                  claudeLastCompletedMessageIndex >= 0 &&
                  claudeLastCompletedMessageIndex < messages.length &&
                  messages[claudeLastCompletedMessageIndex]?.role === 'assistant'
                ) {
                  resolvedTargetIndex = claudeLastCompletedMessageIndex;
                } else if (
                  claudeActiveMessageIndex !== null &&
                  claudeActiveMessageIndex >= 0 &&
                  claudeActiveMessageIndex < messages.length &&
                  messages[claudeActiveMessageIndex]?.role === 'assistant'
                ) {
                  resolvedTargetIndex = claudeActiveMessageIndex;
                } else {
                  const lastAssistantIndex = [...messages]
                    .reverse()
                    .findIndex(msg => msg?.role === 'assistant');
                  if (lastAssistantIndex !== -1) {
                    resolvedTargetIndex = messages.length - 1 - lastAssistantIndex;
                  }
                }

                if (
                  resolvedTargetIndex !== null &&
                  resolvedTargetIndex >= 0 &&
                  resolvedTargetIndex < messages.length &&
                  messages[resolvedTargetIndex]?.role === 'assistant'
                ) {
                  messages[resolvedTargetIndex] = {
                    ...messages[resolvedTargetIndex],
                    content: event.message.content,
                    timestamp: new Date(event.message.timestamp),
                  };

                  return {
                    ...prev,
                    messages,
                    lastActivity: new Date(),
                  };
                }
              }

              if (effectiveProvider === 'claude' && resolvedTargetIndex === null) {
                const lastIndex = messages.length - 1;
                if (lastIndex >= 0 && messages[lastIndex]?.role === 'assistant') {
                  resolvedTargetIndex = lastIndex;
                  messages[lastIndex] = {
                    ...messages[lastIndex],
                    content: event.message.content,
                    timestamp: new Date(event.message.timestamp),
                  };

                  return {
                    ...prev,
                    messages,
                    lastActivity: new Date(),
                  };
                }
              }

              // Add the new message to the list
              messages.push({
                role: event.message.role,
                content: event.message.content,
                timestamp: new Date(event.message.timestamp),
              });
              resolvedTargetIndex = messages.length - 1;

              return {
                ...prev,
                messages,
                lastActivity: new Date(),
              };
            });
            if (effectiveProvider === 'claude') {
              if (resolvedTargetIndex !== null && resolvedTargetIndex >= 0) {
                claudeLastCompletedMessageIndex = resolvedTargetIndex;
              }
              claudeActiveMessageIndex = null;
            }
            return;
          }

          if (event.type === 'paused_action_created') {
            console.log('⏸️ [AgentSessionDialog] Paused action created:', event.data);

            const actionPayload = event.data || {};
            const incomingSessionId =
              typeof actionPayload.sessionId === 'string' && actionPayload.sessionId.trim()
                ? actionPayload.sessionId.trim()
                : undefined;

            if (incomingSessionId && incomingSessionId !== sessionToUse) {
              console.warn('⚠️ [AgentSessionDialog] Paused action reported unexpected sessionId', {
                expected: sessionToUse,
                incoming: incomingSessionId,
              });
            }

            const normalizedIncomingId =
              incomingSessionId === sessionToUse ? incomingSessionId : undefined;

            const sessionKey = normalizedIncomingId || currentSession?.id || sessionId;
            const pausedAction: SessionPausedAction = {
              id: actionPayload.id || actionPayload.toolExecutionId || crypto.randomUUID(),
              type: 'tool',
              status: actionPayload.status || 'pending',
              createdAt: actionPayload.createdAt ? new Date(actionPayload.createdAt) : new Date(),
              updatedAt: actionPayload.updatedAt ? new Date(actionPayload.updatedAt) : undefined,
              agentId: actionPayload.agentId || agentId,
              sessionId: sessionKey || undefined,
              tool: {
                name: actionPayload.tool?.name || actionPayload.toolName || 'unknown_tool',
                resolvedId: actionPayload.tool?.resolvedId ?? actionPayload.resolvedToolId ?? null,
                arguments: actionPayload.tool?.arguments ?? actionPayload.arguments ?? {},
              },
              message:
                typeof actionPayload.message === 'string' ? actionPayload.message : undefined,
            };

            approvalPauseRef.current = true;
            awaitingApprovalRef.current = true;
            resolvedToolIdsRef.current.delete(pausedAction.id);
            setPendingToolApproval(pausedAction);

            const normalizedSessionKey = sessionKey || sessionToUse;

            if (normalizedSessionKey) {
              trackedSessionId = normalizedSessionKey;
              activeStreamingSessionIdRef.current = normalizedSessionKey;
              setSessionId(prev => (prev === normalizedSessionKey ? prev : normalizedSessionKey));
              markSessionActive(normalizedSessionKey, { hasPendingApproval: true, pausedAction });
            }

            setCurrentSession(prev => {
              const snapshot = prev ?? persistedSessionRef.current;
              if (!snapshot) return prev;

              const toolExecutions = snapshot.toolExecutions ? [...snapshot.toolExecutions] : [];
              const index = toolExecutions.findIndex(tool => tool.id === pausedAction.id);

              const pendingEntry = {
                id: pausedAction.id,
                toolName: pausedAction.tool.name,
                arguments: pausedAction.tool.arguments,
                result: null,
                isError: false,
                timestamp: pausedAction.createdAt,
                filePath: '',
                duration: undefined,
                metadata: {
                  ...(toolExecutions[index]?.metadata || {}),
                  resolvedToolId: pausedAction.tool.resolvedId,
                  message: pausedAction.message,
                },
                requiresApproval: true,
                approvalStatus: 'pending',
              } as any;

              if (index === -1) {
                toolExecutions.push(pendingEntry);
              } else {
                toolExecutions[index] = {
                  ...toolExecutions[index],
                  ...pendingEntry,
                };
              }

              const dedupedExecutions = dedupeToolExecutions(
                toolExecutions,
                snapshot.metadata?.provider
              );
              const nextSession = {
                ...snapshot,
                id: pausedAction.sessionId || snapshot.id,
                toolExecutions: dedupedExecutions,
                lastActivity: new Date(),
                pausedAction,
              };
              persistedSessionRef.current = nextSession;
              return nextSession;
            });

            return;
          }

          if (event.type === 'paused_action_resolved') {
            const data = event.data || {};
            const resolvedActionPayload = data.action || {
              toolExecutionId: data.toolExecutionId,
              status: data.status,
              toolName: data.toolName,
              arguments: data.arguments,
              resolvedToolId: data.resolvedToolId,
              agentId: data.agentId,
              sessionId: data.sessionId,
            };
            const resolvedAction: SessionPausedAction | null = resolvedActionPayload
              ? {
                  id:
                    resolvedActionPayload.id ||
                    resolvedActionPayload.toolExecutionId ||
                    data.toolExecutionId,
                  type: 'tool',
                  status: resolvedActionPayload.status || data.status || 'approved',
                  createdAt: resolvedActionPayload.createdAt
                    ? new Date(resolvedActionPayload.createdAt)
                    : data.createdAt
                      ? new Date(data.createdAt)
                      : new Date(),
                  updatedAt: resolvedActionPayload.updatedAt
                    ? new Date(resolvedActionPayload.updatedAt)
                    : data.updatedAt
                      ? new Date(data.updatedAt)
                      : new Date(),
                  agentId: resolvedActionPayload.agentId || data.agentId || agentId,
                  sessionId:
                    resolvedActionPayload.sessionId ||
                    data.sessionId ||
                    currentSession?.id ||
                    sessionId ||
                    trackedSessionId,
                  tool: {
                    name:
                      resolvedActionPayload.tool?.name ||
                      resolvedActionPayload.toolName ||
                      data.toolName ||
                      'unknown_tool',
                    resolvedId:
                      resolvedActionPayload.tool?.resolvedId ??
                      resolvedActionPayload.resolvedToolId ??
                      data.resolvedToolId ??
                      null,
                    arguments:
                      resolvedActionPayload.tool?.arguments ??
                      resolvedActionPayload.arguments ??
                      data.arguments ??
                      {},
                  },
                  message:
                    typeof resolvedActionPayload.message === 'string'
                      ? resolvedActionPayload.message
                      : typeof data.message === 'string'
                        ? data.message
                        : undefined,
                }
              : null;

            approvalPauseRef.current = false;
            awaitingApprovalRef.current = false;
            setPendingToolApproval(null);
            if (resolvedAction?.id) {
              resolvedToolIdsRef.current.add(resolvedAction.id);
              approvedToolIdsRef.current.delete(resolvedAction.id);
            }

            const incomingResolvedId =
              resolvedAction?.sessionId && resolvedAction.sessionId.trim()
                ? resolvedAction.sessionId.trim()
                : undefined;

            if (incomingResolvedId && incomingResolvedId !== sessionToUse) {
              console.warn(
                '⚠️ [AgentSessionDialog] Paused action resolved with unexpected sessionId',
                {
                  expected: sessionToUse,
                  incoming: incomingResolvedId,
                }
              );
            }

            const normalizedIncomingResolvedId =
              incomingResolvedId === sessionToUse ? incomingResolvedId : undefined;

            const sessionKey =
              normalizedIncomingResolvedId || currentSession?.id || sessionId || sessionToUse;

            const normalizedResolvedSessionKey = sessionKey;

            if (normalizedResolvedSessionKey) {
              const isStillStreaming =
                activeStreamingSessionIdRef.current === normalizedResolvedSessionKey;
              markSessionActive(normalizedResolvedSessionKey, {
                hasPendingApproval: false,
                pausedAction: null,
                streamId: isStillStreaming ? (activeStreamId ?? null) : null,
                lastActivity: Date.now(),
              });
              trackedSessionId = normalizedResolvedSessionKey;
              if (!isStillStreaming) {
                activeStreamingSessionIdRef.current = null;
              }
              setSessionId(prev =>
                prev === normalizedResolvedSessionKey ? prev : normalizedResolvedSessionKey
              );
            }

            if (resolvedAction) {
              setCurrentSession(prev => {
                const snapshot = prev ?? persistedSessionRef.current;
                if (!snapshot) return prev;
                const toolExecutions = snapshot.toolExecutions ? [...snapshot.toolExecutions] : [];
                const index = toolExecutions.findIndex(tool => tool.id === resolvedAction.id);

                if (index !== -1) {
                  // Check if result contains an error
                  const hasError =
                    data.result &&
                    (data.result.isError === true ||
                      typeof data.result.error === 'string' ||
                      (Array.isArray(data.result.content) &&
                        data.result.content.some(
                          (c: any) => c.type === 'text' && c.text?.startsWith('Error:')
                        )));

                  toolExecutions[index] = {
                    ...toolExecutions[index],
                    approvalStatus: resolvedAction.status,
                    isError: resolvedAction.status === 'rejected' || hasError,
                    result:
                      resolvedAction.status === 'approved' && data.result !== undefined
                        ? data.result
                        : toolExecutions[index].result,
                    requiresApproval: false,
                    metadata: {
                      ...(toolExecutions[index].metadata || {}),
                      resolvedToolId: resolvedAction.tool.resolvedId,
                      message: resolvedAction.message,
                      isExecuting: false, // Clear executing flag now that tool has completed
                    },
                  };
                }

                const dedupedExecutions = dedupeToolExecutions(
                  toolExecutions,
                  snapshot.metadata?.provider
                );
                const nextSession = {
                  ...snapshot,
                  id: resolvedAction.sessionId || snapshot.id,
                  toolExecutions: dedupedExecutions,
                  lastActivity: new Date(),
                  pausedAction: resolvedAction.status === 'pending' ? resolvedAction : null,
                };
                persistedSessionRef.current = nextSession;
                return nextSession;
              });

              const sessionToReload = resolvedAction.sessionId || currentSession?.id || sessionId;
              if (sessionToReload) {
                void (async () => {
                  try {
                    await new Promise(resolve => setTimeout(resolve, 250));
                    const result = await api.call<{
                      success: boolean;
                      conversation: SessionConversation;
                    }>({
                      method: 'GET',
                      path: `/sessions/${sessionToReload}?agentId=${agentId}`,
                    });

                    if (result.success && result.conversation) {
                      const hasMessages = (result.conversation.messages?.length ?? 0) > 0;
                      const hasTools = (result.conversation.toolExecutions?.length ?? 0) > 0;

                      if (hasMessages || hasTools) {
                        const normalizedConversation: SessionConversation = (() => {
                          if (
                            resolvedToolIdsRef.current.size === 0 &&
                            approvedToolIdsRef.current.size === 0
                          ) {
                            return result.conversation;
                          }

                          const resolvedIds = resolvedToolIdsRef.current;
                          const adjustedExecutions = (result.conversation.toolExecutions || []).map(
                            execution => {
                              if (!execution) {
                                return execution;
                              }

                              const previousExecution =
                                persistedSessionRef.current?.toolExecutions?.find(
                                  tool => tool.id === execution.id
                                );
                              const previousResult = previousExecution?.result;
                              const previousStatus = previousExecution?.approvalStatus;

                              const normalizedResult = (() => {
                                if (
                                  typeof execution.result === 'string' &&
                                  execution.result.trim().toUpperCase() === 'PENDING_APPROVAL'
                                ) {
                                  return previousResult ?? undefined;
                                }
                                if (
                                  (execution.result == null ||
                                    (typeof execution.result === 'object' &&
                                      Object.keys(execution.result as Record<string, unknown>)
                                        .length === 0)) &&
                                  previousResult
                                ) {
                                  return previousResult;
                                }
                                return execution.result;
                              })();

                              if (resolvedIds.has(execution.id)) {
                                return {
                                  ...execution,
                                  approvalStatus:
                                    execution.approvalStatus &&
                                    execution.approvalStatus !== 'pending'
                                      ? execution.approvalStatus
                                      : 'approved',
                                  requiresApproval: false,
                                  result: normalizedResult,
                                  metadata: {
                                    ...(execution.metadata || {}),
                                    isExecuting: false,
                                  },
                                } as ToolExecutionRecord;
                              }

                              if (approvedToolIdsRef.current.has(execution.id)) {
                                return {
                                  ...execution,
                                  approvalStatus: 'approved',
                                  requiresApproval: false,
                                  result: normalizedResult ?? previousResult,
                                  metadata: {
                                    ...(execution.metadata || {}),
                                    isExecuting: true,
                                  },
                                } as ToolExecutionRecord;
                              }

                              if (
                                previousStatus === 'approved' &&
                                execution.approvalStatus === 'pending'
                              ) {
                                return {
                                  ...execution,
                                  approvalStatus: 'approved',
                                  requiresApproval: false,
                                  result: previousResult ?? execution.result,
                                  metadata: {
                                    ...(execution.metadata || {}),
                                    isExecuting: Boolean((execution.metadata as any)?.isExecuting),
                                  },
                                } as ToolExecutionRecord;
                              }

                              return execution;
                            }
                          );

                          const adjustedPausedAction =
                            result.conversation.pausedAction &&
                            resolvedIds.has(result.conversation.pausedAction.id)
                              ? null
                              : result.conversation.pausedAction;

                          return {
                            ...result.conversation,
                            toolExecutions: adjustedExecutions,
                            pausedAction: adjustedPausedAction,
                          };
                        })();

                        setCurrentSession(normalizedConversation);
                        persistedSessionRef.current = normalizedConversation;
                      }
                    }

                    // Auto-continue after tool result is available (for both successful and failed executions)
                    if (resolvedAction.status === 'approved') {
                      const hasError =
                        data.result &&
                        (data.result.isError === true ||
                          typeof data.result.error === 'string' ||
                          (Array.isArray(data.result.content) &&
                            data.result.content.some(
                              (c: any) => c.type === 'text' && c.text?.startsWith('Error:')
                            )));

                      if (hasError) {
                        console.log(
                          '⚠️ [AgentSessionDialog] Tool execution failed, auto-continuing with error...'
                        );
                        info('Tool execution failed. Resuming agent with error details...');
                      } else {
                        console.log(
                          '✅ [AgentSessionDialog] Tool execution completed, auto-continuing session...'
                        );
                        info('Tool executed successfully. Resuming the agent...');
                      }

                      try {
                        await executeMessage('Continue.', {
                          bypassApprovalGuard: true,
                          suppressUserEcho: true,
                        });
                      } catch (continueError) {
                        console.error(
                          '⚠️ [AgentSessionDialog] Failed to auto-continue after tool execution:',
                          continueError
                        );
                        info('Tool executed. You can continue with a follow-up message.');
                      }
                    }
                  } catch (reloadError) {
                    console.warn(
                      '⚠️ [AgentSessionDialog] Failed to reload session after approval:',
                      reloadError
                    );
                  }
                })();
              }
            }

            if (resolvedAction && resolvedAction.status === 'rejected' && data.reason) {
              console.log('🚫 [AgentSessionDialog] Tool action rejected:', data.reason);
            }

            return;
          }

          if (event.type === 'tool_start') {
            console.log('🔧 [AgentSessionDialog] Tool execution started:', event.data);

            // Check if tool requires approval
            let toolId: ToolName | null = null;
            if (typeof event.data?.toolName === 'string') {
              toolId = event.data.toolName as ToolName;
            }
            let requiresApproval = false;

            let resolvedToolId: string | null = null;

            if (agent && toolId) {
              const agentOverride = agent.toolIdToAgentSpecificToolContext?.[toolId];
              if (typeof agentOverride?.autoExecute === 'boolean') {
                requiresApproval = agentOverride.autoExecute === false;
                console.log(
                  `🔍 [AgentSessionDialog] Tool ${toolId} has agent override autoExecute:`,
                  agentOverride.autoExecute,
                  '→ requiresApproval:',
                  requiresApproval
                );
              } else {
                const toolMetadata = await resolveAutoExecute(toolId);
                const autoExecute = toolMetadata?.autoExecute ?? null;
                resolvedToolId = toolMetadata?.canonicalId ?? null;
                requiresApproval = autoExecute === false;
                console.log(
                  `🔍 [AgentSessionDialog] Tool ${toolId} base autoExecute:`,
                  autoExecute,
                  '→ requiresApproval:',
                  requiresApproval,
                  'canonicalId:',
                  resolvedToolId
                );
              }
            }

            if (requiresApproval) {
              console.log(
                '⚠️ [AgentSessionDialog] Tool requires approval:',
                toolId ?? event.data?.toolName
              );
            }

            if (event.data?.toolName === 'delegate' || event.data?.toolName === 'delegate_task') {
              const targetAgentName =
                event.data?.arguments?.targetAgentName ||
                event.data?.arguments?.targetAgentId ||
                'Delegated Agent';
              const targetAgentId = event.data?.arguments?.targetAgentId;
              const parentSessionKey =
                trackedSessionId ||
                streamedSessionId ||
                sessionToUse ||
                currentSession?.id ||
                persistedSessionRef.current?.id ||
                sessionId ||
                null;

              if (parentSessionKey) {
                registerDelegation({
                  parentSessionId: parentSessionKey,
                  parentAgentId: agentId,
                  parentAgentName: agentName,
                  targetAgentId,
                  targetAgentName,
                });
              }
              setDelegateSessionState({
                status: 'running',
                targetAgentName,
                targetAgentId,
                delegatedChatId: undefined,
                startedAt: new Date(),
              });
              setStreamingOutput(targetAgentName);
            }

            const toolStreamSessionId = resolveStreamSessionId(
              event.data,
              trackedSessionId || streamedSessionId || sessionToUse
            );
            if (toolStreamSessionId) {
              appendToolStreamUpdate({
                sessionId: toolStreamSessionId,
                payload: event.data,
                phase: 'start',
                updateLiveStream,
                markSessionActive,
                allowTerminalStreaming: streamPreferences.terminal,
              });
            }
            setCurrentSession(prev => {
              if (!prev) return prev;

              const toolExecutions = prev.toolExecutions ? [...prev.toolExecutions] : [];
              const alreadyTracked = toolExecutions.some(tool => tool.id === event.data.id);

              if (!alreadyTracked) {
                toolExecutions.push({
                  id: event.data.id,
                  toolName: event.data.toolName,
                  arguments: event.data.arguments,
                  result: null,
                  isError: false,
                  timestamp: new Date(event.data.timestamp),
                  filePath: '',
                  duration: undefined,
                  metadata: requiresApproval
                    ? {
                        ...(event.data.metadata || {}),
                        resolvedToolId: resolvedToolId || event.data.toolName,
                        isExecuting: true,
                      }
                    : {
                        ...(event.data.metadata || {}),
                        isExecuting: true,
                      },
                  requiresApproval,
                  approvalStatus: requiresApproval ? 'pending' : undefined,
                });
              } else {
                toolExecutions.forEach(tool => {
                  if (tool.id === event.data.id) {
                    tool.metadata = {
                      ...(tool.metadata || {}),
                      ...(event.data.metadata || {}),
                      isExecuting: true,
                    };
                    tool.toolName = event.data.toolName;
                    tool.arguments = event.data.arguments;
                    tool.result = null;
                    tool.isError = false;
                    tool.timestamp = new Date(event.data.timestamp);
                  }
                });
              }

              return {
                ...prev,
                toolExecutions: dedupeToolExecutions(toolExecutions, prev.metadata?.provider),
                lastActivity: new Date(),
              };
            });
            return;
          }

          if (event.type === 'tool_complete') {
            console.log('✅ [AgentSessionDialog] Tool execution completed:', event.data);

            if (event.data?.toolName === 'delegate' || event.data?.toolName === 'delegate_task') {
              const delegatedChatId =
                event.data?.result?.data?.delegatedChatId ||
                event.data?.result?.delegatedChatId ||
                event.data?.fullToolData?.response?.data?.delegatedChatId;
              const childAgentId =
                event.data?.result?.data?.delegatedAgentId ||
                event.data?.result?.delegatedAgentId ||
                event.data?.arguments?.targetAgentId ||
                null;
              const childAgentName =
                event.data?.result?.data?.delegatedAgentName ||
                event.data?.result?.delegatedAgentName ||
                event.data?.arguments?.targetAgentName ||
                undefined;
              const parentSessionKey =
                trackedSessionId ||
                streamedSessionId ||
                sessionToUse ||
                currentSession?.id ||
                persistedSessionRef.current?.id ||
                sessionId ||
                null;

              if (parentSessionKey) {
                attachDelegationChild({
                  parentSessionId: parentSessionKey,
                  childSessionId: delegatedChatId ?? null,
                  childAgentId,
                  childAgentName,
                });
                completeDelegation({
                  parentSessionId: parentSessionKey,
                  childSessionId: delegatedChatId ?? null,
                });
              }

              setDelegateSessionState(prev =>
                prev
                  ? {
                      ...prev,
                      status: 'completed',
                      delegatedChatId: delegatedChatId || prev.delegatedChatId,
                    }
                  : prev
              );

              setStreamingOutput('');
            }
            setCurrentSession(prev => {
              if (!prev) return prev;
              const toolExecutions = prev.toolExecutions ? [...prev.toolExecutions] : [];
              const index = toolExecutions.findIndex(tool => tool.id === event.data.id);

              if (index !== -1) {
                toolExecutions[index] = {
                  ...toolExecutions[index],
                  result: event.data.result,
                  isError: event.data.isError,
                  fullToolData: event.data.fullToolData,
                  metadata: {
                    ...(event.data.metadata || {}),
                    isExecuting: false,
                  },
                } as any;
              } else {
                toolExecutions.push({
                  id: event.data.id,
                  toolName: event.data.toolName,
                  arguments: event.data.arguments,
                  result: event.data.result,
                  isError: event.data.isError,
                  timestamp: new Date(event.data.timestamp),
                  filePath: '',
                  duration: undefined,
                  fullToolData: event.data.fullToolData,
                  metadata: {
                    ...(event.data.metadata || {}),
                    isExecuting: false,
                  },
                } as any);
              }

              return {
                ...prev,
                toolExecutions: dedupeToolExecutions(toolExecutions, prev.metadata?.provider),
                lastActivity: new Date(),
              };
            });

            // Check if this is a builder action (create_tool/update_tool/create_agent/update_agent)
            const toolName = event.data?.toolName;
            const isCreateTool = toolName?.includes('create_tool');
            const isUpdateTool = toolName?.includes('update_tool');
            const isCreateAgent = toolName?.includes('create_agent');
            const isUpdateAgent = toolName?.includes('update_agent');

            if (builderType === 'tool' && (isCreateTool || isUpdateTool)) {
              const createdToolName =
                event.data?.arguments?.name || event.data?.arguments?.toolName;

              if (createdToolName) {
                console.log(
                  `🔧 [AgentSessionDialog] Tool builder action detected: ${toolName} - ${createdToolName}`
                );

                // Mark this tool as session-created
                sessionCreatedItemsRef.current.add(createdToolName);

                // Refresh catalog to get the updated tool
                // The captureBuilderHighlights will automatically mark it as sessionCreated
                scheduleBuilderCatalogRefresh();
              }
            } else if (builderType === 'agent' && (isCreateAgent || isUpdateAgent)) {
              const createdAgentName =
                event.data?.arguments?.name || event.data?.arguments?.agentName;

              if (createdAgentName) {
                console.log(
                  `🤖 [AgentSessionDialog] Agent builder action detected: ${toolName} - ${createdAgentName}`
                );

                // Mark this agent as session-created
                sessionCreatedItemsRef.current.add(createdAgentName);

                // Refresh catalog to get the updated agent
                scheduleBuilderCatalogRefresh();
              }
            }

            const toolStreamSessionId = resolveStreamSessionId(
              event.data,
              trackedSessionId || streamedSessionId || sessionToUse
            );
            if (toolStreamSessionId) {
              const streamUpdate = appendToolStreamUpdate({
                sessionId: toolStreamSessionId,
                payload: event.data,
                phase: 'complete',
                result: event.data.result ?? event.data.fullToolData ?? event.data,
                updateLiveStream,
                markSessionActive,
                allowTerminalStreaming: streamPreferences.terminal,
              });
              if (streamUpdate && streamUpdate.isTerminalStream) {
                const snapshot = buildSnapshotFromMedia(
                  streamUpdate.entry.media as StoreLiveStreamMedia,
                  streamUpdate.entry.updatedAt ?? Date.now(),
                  streamUpdate.entry.format,
                  {
                    streamId: streamUpdate.entry.streamId,
                    sessionId: toolStreamSessionId,
                  }
                );
                if (snapshot) {
                  persistChatSnapshots({
                    terminalSnapshots: {
                      [streamUpdate.entry.streamId]: snapshot,
                    },
                  });
                }
              }
            }

            if (enhancementTarget) {
              scheduleTargetRefresh(400);
            }
            return;
          }

          if (event.type === 'tool_error') {
            const payload = event.data || {};
            if (!isBrowserToolEvent(payload)) {
              const sessionKey = resolveStreamSessionId(
                payload,
                trackedSessionId || streamedSessionId || sessionToUse
              );
              if (sessionKey) {
                const message =
                  (typeof payload?.error === 'string' && payload.error) ||
                  (typeof event.error === 'string' && event.error) ||
                  'Tool execution failed.';
                const streamUpdate = appendToolStreamUpdate({
                  sessionId: sessionKey,
                  payload,
                  phase: 'error',
                  errorText: message,
                  updateLiveStream,
                  markSessionActive,
                  allowTerminalStreaming: streamPreferences.terminal,
                });
                if (streamUpdate && streamUpdate.isTerminalStream) {
                  const snapshot = buildSnapshotFromMedia(
                    streamUpdate.entry.media as StoreLiveStreamMedia,
                    streamUpdate.entry.updatedAt ?? Date.now(),
                    streamUpdate.entry.format,
                    {
                      streamId: streamUpdate.entry.streamId,
                      sessionId: sessionKey,
                    }
                  );
                  if (snapshot) {
                    persistChatSnapshots({
                      terminalSnapshots: {
                        [streamUpdate.entry.streamId]: snapshot,
                      },
                    });
                  }
                }
              }
            }
            return;
          }

          if (event.type === 'complete') {
            if (approvalPauseRef.current) {
              console.log('⏸️ [AgentSessionDialog] Ignoring complete event during approval pause');
              return;
            }
            console.log('✅ [AgentSessionDialog] Received complete event', event);
            streamedSessionId = event.sessionId;
            if (event.sessionId && event.sessionId !== sessionToUse) {
              console.warn('⚠️ [AgentSessionDialog] Complete event reported unexpected sessionId', {
                expected: sessionToUse,
                incoming: event.sessionId,
              });
            }

            const completedSessionId = event.sessionId || sessionToUse || trackedSessionId || null;
            if (event.sessionId) {
              trackedSessionId = event.sessionId;
              setSessionId(prev => (prev === event.sessionId ? prev : event.sessionId));
            }
            console.log('✅ [AgentSessionDialog] Session completed', event);

            // Ensure final assistant message is persisted before clearing accumulator
            if (streamingAccumulator.trim()) {
              setCurrentSession(prev => {
                if (!prev) return prev;
                const messages = prev.messages ? [...prev.messages] : [];

                const lastMessageIndex = messages.length - 1;
                const lastMessage = messages[lastMessageIndex];

                // Update or add final assistant message
                if (lastMessage && lastMessage.role === 'assistant') {
                  messages[lastMessageIndex] = {
                    ...lastMessage,
                    content: streamingAccumulator,
                    timestamp: new Date(),
                  };
                } else {
                  messages.push({
                    role: 'assistant',
                    content: streamingAccumulator,
                    timestamp: new Date(),
                  });
                }

                return {
                  ...prev,
                  messages,
                  lastActivity: new Date(),
                };
              });

              // Persist to ref for page refreshes
              if (persistedSessionRef.current) {
                const messages = persistedSessionRef.current.messages
                  ? [...persistedSessionRef.current.messages]
                  : [];
                const lastMessageIndex = messages.length - 1;
                const lastMessage = messages[lastMessageIndex];

                if (lastMessage && lastMessage.role === 'assistant') {
                  messages[lastMessageIndex] = {
                    ...lastMessage,
                    content: streamingAccumulator,
                    timestamp: new Date(),
                  };
                } else {
                  messages.push({
                    role: 'assistant',
                    content: streamingAccumulator,
                    timestamp: new Date(),
                  });
                }

                persistedSessionRef.current = {
                  ...persistedSessionRef.current,
                  messages,
                  lastActivity: new Date(),
                };
              }
            }

            streamingAccumulator = '';
            codexStreamBufferRef.current = '';
            setStreamingOutput('');
            awaitingApprovalRef.current = false;

            if (event.success === false) {
              const exitCode =
                typeof event.exitCode === 'number' ? event.exitCode : (event.exitCode ?? 'unknown');
              const failureText =
                exitCode !== 'unknown'
                  ? `Execution ended unsuccessfully (exit code ${exitCode}).`
                  : 'Execution ended unsuccessfully.';
              showError(failureText);
              setCurrentSession(prev => {
                if (!prev) return prev;
                const messages = prev.messages ? [...prev.messages] : [];
                messages.push({
                  role: 'system',
                  content: failureText,
                  timestamp: new Date(),
                });
                return {
                  ...prev,
                  messages,
                  lastActivity: new Date(),
                };
              });
            }

            if (completedSessionId) {
              markSessionComplete(completedSessionId);
            }
            activeStreamingSessionIdRef.current = null;
            setActiveStreamId(null);
            setDelegateSessionState(null);
            if (activeStreamStorageKeyRef.current) {
              sessionStorage.removeItem(activeStreamStorageKeyRef.current);
              activeStreamStorageKeyRef.current = null;
            }
            if (enhancementTarget) {
              scheduleTargetRefresh(250);
            }
            return;
          }

          if (event.type === 'error') {
            const errorMessage = typeof event.error === 'string' ? event.error : 'Unknown error';
            const errorObject = new Error(errorMessage);
            streamError = errorObject;
            if (throwOnError) {
              throw errorObject;
            }
          }
        };

        const controller = new AbortController();
        setAbortController(controller);
        activeStreamingSessionIdRef.current = sessionToUse;

        await streamProviderInvocation({
          agentId,
          body: {
            provider: effectiveProvider,
            query: messageContent,
            sessionId: sessionToUse,
            ...(effectiveModel ? { model: effectiveModel } : {}),
            suppressUserMessageLog: !shouldRecordUser,
            enableBrowserStream: browserStreamingEnabled,
            enableDesktopStream: desktopStreamingEnabled,
          },
          signal: controller.signal,
          onStart: streamId => {
            const effectiveStreamId = streamId || `sse:${sessionToUse}:${Date.now()}`;
            setActiveStreamId(effectiveStreamId);
            markSessionActive(sessionToUse, { streamId: effectiveStreamId });
            streamCleanupRef.current = () => {
              if (!controller.signal.aborted) {
                controller.abort();
              }
              markSessionActive(sessionToUse, { streamId: null });
            };
          },
          onEvent: payload => {
            try {
              const event = typeof payload === 'string' ? JSON.parse(payload) : payload;
              processEvent(event, { throwOnError: false });
            } catch (eventError) {
              console.warn('⚠️ [AgentSessionDialog] Provider invocation event error:', eventError);
            }
          },
        });

        if (streamCleanupRef.current) {
          streamCleanupRef.current = null;
        }

        activeStreamingSessionIdRef.current = null;
        markSessionActive(sessionToUse, { streamId: null, lastActivity: Date.now() });
        setActiveStreamId(null);

        if (streamError) {
          throw streamError;
        }

        if (cancelRequestedRef.current) {
          console.log('🛑 [AgentSessionDialog] Stream cancelled by user');
          return;
        }

        finalSessionId = streamedSessionId || trackedSessionId || sessionToUse;
        setSessionId(finalSessionId);

        if (!approvalPauseRef.current) {
          try {
            await new Promise(resolve => setTimeout(resolve, 500));
            if (finalSessionId) {
              await refreshSessionFromServer(finalSessionId);
            }
            initRequestedRef.current = true;
            const providerFromSession = persistedSessionRef.current?.metadata?.provider;
            if (providerFromSession === 'claude' || providerFromSession === 'codex') {
              setSelectedProvider(providerFromSession);
            }
            if (enhancementTarget) {
              scheduleTargetRefresh(250);
            }
          } catch (loadError) {
            console.error('❌ [AgentSessionDialog] Error loading session transcript:', loadError);
          }
        } else {
          console.log('⏸️ [AgentSessionDialog] Skipping session refresh while awaiting approval');
        }
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          console.log('🛑 [AgentSessionDialog] Request aborted by user');
          return;
        }

        console.error('❌ [AgentSessionDialog] Failed to execute message:', error);
        alert(`Error: ${error instanceof Error ? error.message : 'Unknown error occurred'}`);
      } finally {
        const awaitingApproval = awaitingApprovalRef.current;

        setLoading(false);
        setAbortController(null);
        setActiveStreamId(null);
        if (!awaitingApproval) {
          setStreamingOutput('');
          setMessage('');
        }
        codexStreamBufferRef.current = '';
        if (streamCleanupRef.current) {
          streamCleanupRef.current();
          streamCleanupRef.current = null;
        }
        cancelRequestedRef.current = false;
        if (!activeStreamStorageKeyRef.current && finalSessionId) {
          // Always update the storage key for the final session so a reload can recover the transcript
          activeStreamStorageKeyRef.current = `agent-session-stream-${finalSessionId}`;
        }

        if (!awaitingApproval && activeStreamStorageKeyRef.current) {
          sessionStorage.removeItem(activeStreamStorageKeyRef.current);
          activeStreamStorageKeyRef.current = null;
        }
        const previousActiveSessionId = activeStreamingSessionIdRef.current;
        if (!awaitingApproval) {
          activeStreamingSessionIdRef.current = null;
        }

        const streamStillActive = Boolean(
          awaitingApproval &&
            previousActiveSessionId &&
            previousActiveSessionId === trackedSessionId
        );

        if (!awaitingApproval && !streamStillActive) {
          if (trackedSessionId) {
            console.log('📡 [AgentSessionDialog] markSessionComplete tracked', {
              sessionId: trackedSessionId,
            });
            markSessionComplete(trackedSessionId);
          }
          if (previousActiveSessionId && previousActiveSessionId !== trackedSessionId) {
            console.log('📡 [AgentSessionDialog] markSessionComplete active', {
              sessionId: previousActiveSessionId,
            });
            markSessionComplete(previousActiveSessionId);
          }
          activeStreamingSessionIdRef.current = null;
          setActiveStreamId(null);
        } else if (streamStillActive) {
          console.log('📡 [AgentSessionDialog] Session still streaming; keeping active', {
            trackedSessionId,
            activeStreamSession: activeStreamingSessionIdRef.current,
          });
        } else {
          console.log('⏸️ [AgentSessionDialog] Leaving session active while awaiting approval');
        }
        setDelegateSessionState(null);
        if (enhancementTarget) {
          scheduleTargetRefresh(300);
        }
        if (builderType) {
          void refreshBuilderCatalog(true);
        }
      }
    },
    [
      agentId,
      agentName,
      currentSession,
      enhancementTarget,
      message,
      markSessionActive,
      markSessionComplete,
      clearLiveStream,
      updateLiveStream,
      refreshSessionFromServer,
      refreshBuilderCatalog,
      scheduleTargetRefresh,
      selectedProvider,
      sessionId,
      shouldPrefillInitialMessage,
      handleCancel,
      pendingToolApproval,
      streamPreferences.browser,
      streamPreferences.desktop,
      streamPreferences.terminal,
    ]
  );

  const monitorBackgroundToolExecution = useCallback(
    async (toolExecutionId: string, sessionKey: string) => {
      if (!toolExecutionId || !sessionKey) {
        return;
      }

      if (!streamPreferences.browser) {
        return;
      }

      if (backgroundToolWatchersRef.current.has(toolExecutionId)) {
        return;
      }

      const controller = { cancelled: false };
      backgroundToolWatchersRef.current.set(toolExecutionId, controller);

      const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
      const maxAttempts = 60;

      try {
        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
          if (controller.cancelled) {
            return;
          }

          const delayMs = attempt < 5 ? 1000 : 2000;
          await wait(delayMs);

          if (controller.cancelled) {
            return;
          }

          let sessionResponse: { success: boolean; conversation: SessionConversation } | null =
            null;

          try {
            sessionResponse = await api.call<{
              success: boolean;
              conversation: SessionConversation;
            }>({
              method: 'GET',
              path: `/sessions/${sessionKey}?agentId=${agentId}`,
            });
          } catch (pollError) {
            console.warn(
              '⚠️ [AgentSessionDialog] Failed to poll session for background tool completion:',
              pollError
            );
            continue;
          }

          if (!sessionResponse?.success || !sessionResponse.conversation) {
            continue;
          }

          if (controller.cancelled) {
            return;
          }

          const execution = sessionResponse.conversation.toolExecutions?.find(
            (tool: ToolExecutionRecord) => tool.id === toolExecutionId
          );

          if (!execution || execution.approvalStatus === 'pending') {
            continue;
          }

          resolvedToolIdsRef.current.add(toolExecutionId);
          approvedToolIdsRef.current.delete(toolExecutionId);
          activeStreamingSessionIdRef.current = null;
          await refreshSessionFromServer(sessionKey, { streamId: null });
          const storeState = useSessionStreamingStore.getState();
          const existingStreams = storeState.liveStreams[sessionKey];
          if (existingStreams) {
            const now = Date.now();
            for (const existing of Object.values(existingStreams)) {
              updateLiveStream(sessionKey, {
                ...existing,
                updatedAt: now,
                status: 'ended',
              });
            }
          }

          markSessionComplete(sessionKey);

          const resultPayload = execution.result;
          const hasError = Boolean(
            execution.isError ||
              (typeof resultPayload === 'string' &&
                resultPayload.trim().toLowerCase().startsWith('error:')) ||
              (resultPayload && typeof resultPayload === 'object' && 'error' in resultPayload)
          );

          if (execution.approvalStatus === 'approved') {
            if (hasError) {
              console.log('⚠️ [AgentSessionDialog] Background tool completed with error');
              info('Tool execution failed. Resuming agent with error details...');
            } else {
              info('Tool executed successfully. Resuming the agent...');
            }

            try {
              await executeMessage('Continue.', {
                bypassApprovalGuard: true,
                suppressUserEcho: true,
              });
            } catch (continueError) {
              console.error(
                '⚠️ [AgentSessionDialog] Failed to auto-continue after background tool:',
                continueError
              );
              info('Tool executed. You can continue with a follow-up message.');
            }
          }

          return;
        }

        console.warn('⚠️ [AgentSessionDialog] Background tool monitoring timed out', {
          toolExecutionId,
          sessionKey,
        });
      } finally {
        backgroundToolWatchersRef.current.delete(toolExecutionId);
      }
    },
    [
      agentId,
      api,
      executeMessage,
      info,
      streamPreferences.browser,
      markSessionComplete,
      refreshSessionFromServer,
      updateLiveStream,
    ]
  );

  useEffect(() => {
    if (!isOpen || !autoLaunch || autoLaunchTriggeredRef.current || pendingToolApproval) {
      return;
    }

    const starter = (initialMessageRef.current || initialMessage || '').trim();
    if (!starter) {
      return;
    }

    const activeSessionId = currentSession?.id || sessionId;
    if (!activeSessionId && !currentSession) {
      return;
    }

    autoLaunchTriggeredRef.current = true;
    void (async () => {
      try {
        await executeMessage(starter, { clearDraft: true });
      } finally {
        onAutoLaunchComplete?.();
      }
    })();
  }, [
    autoLaunch,
    currentSession,
    executeMessage,
    initialMessage,
    isOpen,
    onAutoLaunchComplete,
    sessionId,
    pendingToolApproval,
  ]);

  useEffect(() => {
    if (!isOpen) {
      autoLaunchTriggeredRef.current = false;
      awaitingApprovalRef.current = false;
    }
  }, [isOpen]);

  const handleClose = useCallback(() => {
    if (loading) {
      handleCancel({ silent: true });
    }

    resetAndClose();
  }, [handleCancel, loading, resetAndClose]);

  useEffect(() => {
    if (!builderType) {
      if (!isOpen) {
        builderCatalogRef.current.clear();
        builderHistoryRef.current.clear();
        builderInitializedRef.current = false;
        sessionCreatedItemsRef.current.clear();
        if (builderHighlights.length > 0) {
          setBuilderHighlights([]);
        }
        setBuilderSyncing(false);
        if (builderRefreshTimeoutRef.current) {
          clearTimeout(builderRefreshTimeoutRef.current);
          builderRefreshTimeoutRef.current = null;
        }
        resolvedToolIdsRef.current.clear();
        approvedToolIdsRef.current.clear();
      }
      return;
    }

    if (!isOpen) {
      builderCatalogRef.current.clear();
      builderHistoryRef.current.clear();
      builderInitializedRef.current = false;
      sessionCreatedItemsRef.current.clear();
      if (builderHighlights.length > 0) {
        setBuilderHighlights([]);
      }
      setBuilderSyncing(false);
      if (builderRefreshTimeoutRef.current) {
        clearTimeout(builderRefreshTimeoutRef.current);
        builderRefreshTimeoutRef.current = null;
      }
      resolvedToolIdsRef.current.clear();
      approvedToolIdsRef.current.clear();
      return;
    }

    builderCatalogRef.current.clear();
    builderHistoryRef.current.clear();
    builderInitializedRef.current = false;
    sessionCreatedItemsRef.current.clear();
    setBuilderHighlights([]);
    setBuilderSyncing(true);

    let cancelled = false;

    (async () => {
      try {
        const entries = await fetchBuilderEntries();
        if (!cancelled) {
          captureBuilderHighlights(entries);
        }
      } catch (error) {
        console.error('❌ [AgentSessionDialog] Failed to initialize builder catalog:', error);
      } finally {
        if (!cancelled) {
          setBuilderSyncing(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    builderType,
    isOpen,
    fetchBuilderEntries,
    captureBuilderHighlights,
    builderHighlights.length,
  ]);

  useEffect(() => {
    if (!recentTargetUpdate) return;
    const timeout = setTimeout(() => {
      setRecentTargetUpdate(null);
    }, 15000);
    return () => clearTimeout(timeout);
  }, [recentTargetUpdate]);

  useEffect(() => {
    return () => {
      if (targetRefreshTimeoutRef.current) {
        clearTimeout(targetRefreshTimeoutRef.current);
        targetRefreshTimeoutRef.current = null;
      }
      if (builderRefreshTimeoutRef.current) {
        clearTimeout(builderRefreshTimeoutRef.current);
        builderRefreshTimeoutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      backgroundToolWatchersRef.current.forEach(controller => {
        controller.cancelled = true;
      });
      backgroundToolWatchersRef.current.clear();
      resolvedToolIdsRef.current.clear();
      approvedToolIdsRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      activeStreamStorageKeyRef.current = null;
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleClose();
      }
    };

    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen, handleClose]);

  useEffect(() => {
    if (!isOpen) {
      setAgentImprovementSession(null);
    }
  }, [isOpen]);

  const displayedSession = currentSession ?? persistedSessionRef.current;
  const displayedSessionId = displayedSession?.id || null;

  useEffect(() => {
    if (!isOpen) {
      setEvaluationTriggered(false);
      return;
    }
    if (!displayedSessionId) {
      setEvaluationTriggered(false);
      return;
    }
    setEvaluationTriggered(evaluationHistoryRef.current.has(displayedSessionId));
  }, [displayedSessionId, isOpen]);

  if (!isOpen) return null;
  const canPublishSession = Boolean(displayedSession?.agentId);
  const canEvaluateSession = Boolean(displayedSession?.agentId && !evaluationTriggered);
  void canEvaluateSession;

  const delegationConnections = displayedSessionId
    ? (() => {
        const childRecordIds = delegationLinksByParent[displayedSessionId] || [];
        const children = childRecordIds
          .map(recordId => delegationRecords[recordId])
          .filter((record): record is DelegationRecord => Boolean(record));

        const parentRecordId = delegationLinksByChild[displayedSessionId];
        const parent = parentRecordId ? delegationRecords[parentRecordId] || null : null;

        return { parent, children };
      })()
    : { parent: null, children: [] as DelegationRecord[] };

  const enhancementSummaryData = targetInfo
    ? {
        title: enhancementSummaryTitle,
        name: targetInfo.name,
        version: targetInfo.version ?? null,
        description: targetInfo.description ?? null,
        updatedAt: targetInfo.updatedAt ?? null,
        recentVersion: recentTargetUpdate?.version ?? null,
        recentUpdateAt: recentTargetUpdate?.timestamp ?? null,
      }
    : null;
  // Always render SessionViewerDialog when dialog is open
  if (displayedSession) {
    const isPublicChatMode =
      typeof inlineModeOverride === 'boolean'
        ? inlineModeOverride
        : typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__;
    const actionsAllowed =
      typeof allowSessionActions === 'boolean' ? allowSessionActions : !isPublicChatMode;
    const enableSessionActions =
      actionsAllowed && agentId !== 'agent-builder' && agentId !== 'agent-evaluator';
    const headerVariantValue = isPublicChatMode
      ? (headerVariant ?? 'compact')
      : (headerVariant ?? 'default');

    return (
      <SessionViewerDialog
        isOpen={isOpen}
        onClose={resetAndClose}
        session={displayedSession}
        inlineMode={isPublicChatMode}
        hideToolEvents={hideToolEvents}
        isStreaming={loading && !pendingToolApproval}
        streamingOutput={streamingOutput}
        onAbort={loading ? handleCancel : undefined}
        followUpMessage={message}
        onFollowUpMessageChange={value => {
          setMessage(value);
          setShowUnsafeMessageWarning(false);
        }}
        onSendFollowUp={() => {
          setShowUnsafeMessageWarning(false);
          executeMessage();
        }}
        isSendingFollowUp={loading}
        followUpProvider={selectedProvider}
        showUnsafeMessageWarning={showUnsafeMessageWarning}
        examplePhrases={examplePhraseList}
        examplePhraseEntries={examplePhraseEntries}
        agentSummary={{
          name:
            (typeof agent?.name === 'string' && agent.name.trim()) ||
            (typeof globalInjectedAgent?.name === 'string' && globalInjectedAgent.name.trim()) ||
            agentId,
          shortDescription:
            (typeof agent?.shortDescription === 'string' && agent.shortDescription.trim()) ||
            (typeof agent?.description === 'string' && agent.description.trim()) ||
            (typeof globalInjectedAgent?.shortDescription === 'string' &&
              globalInjectedAgent.shortDescription.trim()) ||
            (typeof globalInjectedAgent?.description === 'string' &&
              globalInjectedAgent.description.trim()) ||
            null,
        }}
        enhancementSummary={enhancementSummaryData}
        delegationState={delegateSessionState}
        delegationConnections={delegationConnections}
        builderType={builderType}
        builderHighlights={builderHighlights}
        builderSyncing={builderSyncing}
        onTestTool={handleOpenToolTest}
        onTestAgent={handleOpenAgentTest}
        pendingToolApproval={pendingToolApproval}
        onNavigateToSession={handleNavigateToSession}
        currentSessionId={displayedSessionId || undefined}
        isDefaultAgent={agent?.isDefault ?? false}
        hideActionButtons={!actionsAllowed}
        onPublishSession={enableSessionActions ? handleOpenPublishDialog : undefined}
        publishLoading={publishLoading}
        disablePublish={!canPublishSession || publishLoading}
        onCloseStream={handleCloseStoredStream}
        headerVariant={headerVariantValue}
        onApproveTool={async (toolExecutionId: string) => {
          if (!pendingToolApproval) return;

          const pendingApproval = pendingToolApproval;

          try {
            setPendingToolApproval(prev =>
              prev && prev.id === toolExecutionId
                ? { ...prev, status: 'approved', updatedAt: new Date() }
                : prev
            );

            console.log('✅ [AgentSessionDialog] Approving tool:', pendingApproval.tool.name);

            const response = await api.call<{ success: boolean; result: any }>({
              method: 'POST',
              path: `/agents/${agentId}/tools/approval/${toolExecutionId}/approve`,
            });

            console.log('✅ [AgentSessionDialog] Tool executed successfully:', response);

            setCurrentSession(prev => {
              const snapshot = prev ?? persistedSessionRef.current;
              if (!snapshot) return prev;

              const toolExecutions = snapshot.toolExecutions ? [...snapshot.toolExecutions] : [];
              const index = toolExecutions.findIndex(tool => tool.id === toolExecutionId);

              if (index !== -1) {
                toolExecutions[index] = {
                  ...toolExecutions[index],
                  result: undefined, // Don't show placeholder result, wait for real result
                  isError: false,
                  approvalStatus: 'approved',
                  requiresApproval: false,
                  metadata: {
                    ...(toolExecutions[index].metadata || {}),
                    resolvedToolId: pendingApproval.tool.resolvedId ?? pendingApproval.tool.name,
                    isExecuting: true, // Mark as executing to show loading indicator
                  },
                };
              }

              const dedupedExecutions = dedupeToolExecutions(
                toolExecutions,
                snapshot.metadata?.provider
              );
              const nextSession = {
                ...snapshot,
                toolExecutions: dedupedExecutions,
                lastActivity: new Date(),
                pausedAction: null,
              };
              persistedSessionRef.current = nextSession;
              return nextSession;
            });

            // Clear pending approval - continuation will happen when tool result arrives
            setPendingToolApproval(null);
            approvalPauseRef.current = false;
            awaitingApprovalRef.current = false;
            approvedToolIdsRef.current.add(toolExecutionId);
            const sessionKey =
              pendingApproval.sessionId ||
              currentSession?.id ||
              sessionId ||
              activeStreamingSessionIdRef.current ||
              null;
            if (sessionKey) {
              markSessionActive(sessionKey, {
                hasPendingApproval: false,
                pausedAction: null,
                streamId: `tool:${toolExecutionId}`,
                lastActivity: Date.now(),
              });
              void monitorBackgroundToolExecution(toolExecutionId, sessionKey);
            }
          } catch (error) {
            console.error('❌ [AgentSessionDialog] Failed to execute approved tool:', error);
            setPendingToolApproval(prev =>
              prev && prev.id === toolExecutionId
                ? { ...prev, status: 'pending', updatedAt: new Date() }
                : prev
            );
            alert(
              `Failed to execute tool: ${error instanceof Error ? error.message : 'Unknown error'}`
            );
          }
        }}
        onRejectTool={async (toolExecutionId: string) => {
          if (!pendingToolApproval) return;

          console.log('🚫 [AgentSessionDialog] Rejecting tool:', pendingToolApproval.tool.name);

          setCurrentSession(prev => {
            const snapshot = prev ?? persistedSessionRef.current;
            if (!snapshot) return prev;

            const toolExecutions = snapshot.toolExecutions ? [...snapshot.toolExecutions] : [];
            const index = toolExecutions.findIndex(tool => tool.id === toolExecutionId);

            if (index !== -1) {
              toolExecutions[index] = {
                ...toolExecutions[index],
                result: { error: 'Tool execution rejected by user' },
                isError: true,
                approvalStatus: 'rejected',
                metadata: {
                  ...(toolExecutions[index].metadata || {}),
                  resolvedToolId:
                    pendingToolApproval.tool.resolvedId ?? pendingToolApproval.tool.name,
                },
              };
            }

            const dedupedExecutions = dedupeToolExecutions(
              toolExecutions,
              snapshot.metadata?.provider
            );
            const nextSession = {
              ...snapshot,
              toolExecutions: dedupedExecutions,
              lastActivity: new Date(),
              pausedAction: null,
            };
            persistedSessionRef.current = nextSession;
            return nextSession;
          });
          resolvedToolIdsRef.current.add(toolExecutionId);

          setPendingToolApproval(null);
          approvalPauseRef.current = false;
          const sessionKey = currentSession?.id || sessionId || activeStreamingSessionIdRef.current;
          if (sessionKey) {
            markSessionActive(sessionKey, {
              hasPendingApproval: false,
              pausedAction: null,
              streamId: null,
              lastActivity: Date.now(),
            });
          }
          approvedToolIdsRef.current.delete(toolExecutionId);

          try {
            await api.call({
              method: 'POST',
              path: `/agents/${agentId}/tools/approval/${toolExecutionId}/reject`,
              body: {
                reason: 'User rejected the request.',
              },
            });
            info('Tool rejected. You can continue with a follow-up message.');
          } catch (error) {
            console.warn('⚠️ [AgentSessionDialog] Failed to notify rejection:', error);
          }
        }}
      />
    );
  }

  // Test modals for builder types
  return (
    <>
      {builderType === 'tool' ? (
        <ToolTestModal
          tool={showToolTestModal && toolTestCandidate ? toolTestCandidate : null}
          isOpen={showToolTestModal}
          onClose={() => {
            setShowToolTestModal(false);
            setToolTestCandidate(null);
          }}
          onExecuteTool={handleExecuteToolFromModal}
        />
      ) : null}

      {builderType === 'agent' && agentTestCandidate ? (
        <AgentQuickTestModal
          agent={agentTestCandidate}
          isOpen={showAgentTestModal}
          provider={selectedProvider}
          initialMessage={agentTestInitialMessage}
          streamPreferences={streamPreferences}
          onClose={() => {
            setShowAgentTestModal(false);
            setAgentTestCandidate(null);
            setAgentTestInitialMessage('');
          }}
        />
      ) : null}
      <SessionPublishDialog
        isOpen={publishDialogOpen}
        agent={publishAgentConfig}
        onClose={handleClosePublishDialog}
      />
      {agentEvaluationSession?.isOpen ? (
        <AgentSessionDialog
          key={agentEvaluationSession.key}
          isOpen={agentEvaluationSession.isOpen}
          onClose={() => {
            setAgentEvaluationSession(null);
            setEvaluationTriggered(
              evaluationHistoryRef.current.has(displayedSessionId || '') &&
                Boolean(displayedSessionId)
            );
          }}
          agentId="agent-evaluator"
          provider={agentEvaluationSession.provider}
          initialMessage={agentEvaluationSession.initialMessage}
          autoLaunch={agentEvaluationSession.autoLaunch}
          shouldPrefillInitialMessage={true}
          messagePlaceholder="How could we have improved this session?"
          headerVariant="default"
        />
      ) : null}
      {agentImprovementSession?.isOpen ? (
        <AgentSessionDialog
          isOpen={agentImprovementSession.isOpen}
          onClose={() => setAgentImprovementSession(null)}
          agentId="agent-builder"
          provider={agentImprovementSession.provider}
          initialMessage={agentImprovementSession.initialMessage}
          shouldPrefillInitialMessage={true}
          messagePlaceholder="Describe what should change about this agent."
          enhancementTarget={agentImprovementSession.enhancementTarget}
          headerVariant="default"
        />
      ) : null}
    </>
  );
}
