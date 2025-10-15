import {
  ActiveSessionMetadata,
  LiveStreamEntry,
  useSessionStreamingStore,
} from '../../../stores/sessionStreamingStore';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { ParsedFrameMedia, SessionStreamType, StreamMedia } from '../../../types/sessionStreamTypes';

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

export const BROWSER_STREAM_DEFAULT_LABEL = 'Browser';
export const TERMINAL_STREAM_DEFAULT_LABEL = 'Terminal';

export const getBrowserStreamId = (sessionId: string): string => `${sessionId}:browser-live`;
export const getTerminalStreamId = (sessionId: string): string => `${sessionId}:terminal-live`;

const sanitizeOutputText = (value: string): string =>
  value
    .replace(/[^\x09\x0a\x0d\x20-\x7e]/g, '')
    .replace(/\u001b\[[0-9;]*[JKmsu]/g, '')
    .trimEnd();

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
      if (line.endsWith('/')) {
        return `${ANSI_DIR}${line}${ANSI_RESET}`;
      }
      if (line.startsWith('.')) {
        return `${ANSI_DOTFILE}${line}${ANSI_RESET}`;
      }
      if (/[*@]$/.test(line)) {
        return `${ANSI_EXEC}${line}${ANSI_RESET}`;
      }
      return `${ANSI_DIM}${line}${ANSI_RESET}`;
    })
    .join('\n');
};

const limitTextLength = (value: string, maxLength = 6000): string => {
  if (value.length <= maxLength) {
    return value;
  }
  return value.slice(value.length - maxLength);
};

export const formatToolDisplayName = (toolName?: string | null): string => {
  if (!toolName) {
    return 'Tool';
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

export const shouldStreamToolEvent = (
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

  return Boolean(metadata?.isTerminalStream === true);
};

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

export const summarizeArguments = (args: any): string | null => {
  if (!args) {
    return null;
  }

  if (typeof args === 'string') {
    return sanitizeOutputText(args);
  }

  if (Array.isArray(args)) {
    const segments = args
      .map(entry => {
        if (!entry) {
          return null;
        }
        if (typeof entry === 'string') {
          return entry;
        }
        if (typeof entry === 'object') {
          try {
            return JSON.stringify(entry, null, 2);
          } catch {
            return null;
          }
        }
        return null;
      })
      .filter((entry): entry is string => Boolean(entry));
    if (segments.length > 0) {
      return sanitizeOutputText(segments.join('\n'));
    }
    return null;
  }

  if (typeof args === 'object') {
    try {
      return sanitizeOutputText(JSON.stringify(args, null, 2));
    } catch {
      return null;
    }
  }

  return null;
};

export const extractToolOutputText = (result: any): string | null => {
  if (!result) {
    return null;
  }

  if (typeof result === 'string') {
    return sanitizeOutputText(result);
  }

  if (Array.isArray(result)) {
    const segments = result
      .map(entry => {
        if (!entry) {
          return null;
        }
        if (typeof entry === 'string') {
          return entry;
        }
        if (typeof entry === 'object' && typeof entry.text === 'string') {
          return entry.text;
        }
        if (typeof entry === 'object') {
          try {
            return JSON.stringify(entry, null, 2);
          } catch {
            return null;
          }
        }
        return null;
      })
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

export interface ToolStreamUpdateParams {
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

export interface ToolStreamUpdateResult {
  streamId: string;
  entry: LiveStreamEntry;
  isTerminalStream: boolean;
}

export const appendToolStreamUpdate = ({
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

  const normalizedToolName = typeof toolName === 'string' ? toolName.toLowerCase() : '';
  const isDelegateTool =
    normalizedToolName.includes('delegate') || normalizedToolName.includes('delegation');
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
    if (!isDelegateTool) {
      return null;
    }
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
  const streamType: SessionStreamType = isDelegateTool
    ? 'delegate'
    : canStream
      ? 'terminal'
      : 'tool';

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
    streamType,
    updatedAt,
    toolName: toolName || friendlyName,
    status,
  };

  updateLiveStream(sessionId, mergedEntry);
  ensurePanelVisible(true);

  markSessionActive(sessionId, {
    streamId: canStream ? streamId : activeEntry?.streamId ?? null,
    lastActivity: Date.now(),
  });

  return { streamId, entry: mergedEntry, isTerminalStream };
};

export const extractSessionIdFromSegments = (segments: string[]): string | null => {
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

export const extractSessionIdFromCandidate = (candidate?: unknown): string | null => {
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

export const resolveStreamSessionId = (payload: any, fallback?: string | null): string | null => {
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

export const resolveToolIdentifier = (
  toolName?: string | null,
  metadata?: Record<string, unknown> | null
): string => {
  const raw =
    (typeof metadata?.resolvedToolId === 'string' && metadata.resolvedToolId) || toolName || '';
  return String(raw).trim().toLowerCase();
};

export const isBrowserToolEvent = (eventData: any): boolean => {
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

export const getToolResultContentItemsForPreview = (result: any): any[] => {
  if (!result) {
    return [];
  }

  if (typeof result === 'string') {
    return [{ type: 'text', text: result }];
  }

  if (Array.isArray(result)) {
    return result;
  }

  if (typeof result === 'object') {
    if (Array.isArray(result.content)) {
      return result.content;
    }

    if (typeof result.output === 'string') {
      return [{ type: 'text', text: result.output }];
    }

    if (Array.isArray(result.output)) {
      return result.output;
    }
  }

  return [];
};

export const extractStreamMediaFromToolEvent = (toolEventData: any): StreamMedia | null => {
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
          label: toolEventData.toolName || null,
          metadata: item._meta || null,
        };
      }

      if (typeof mimeType === 'string' && mimeType.startsWith('image/') && typeof blob === 'string') {
        return {
          kind: 'image',
          src: `data:${mimeType};base64,${blob}`,
          mimeType,
          label: toolEventData.toolName || null,
          metadata: item._meta || null,
        };
      }

      if (typeof uri === 'string' && uri.trim().length > 0) {
        const resolvedUri = resolveSessionAssetSrc([uri]);
        if (resolvedUri) {
          if (typeof mimeType === 'string' && mimeType.startsWith('video/')) {
            return {
              kind: 'video',
              src: resolvedUri,
              mimeType: mimeType || 'video/mp4',
              label: toolEventData.toolName || null,
              metadata: item._meta || null,
            };
          }
          if (typeof mimeType === 'string' && mimeType.startsWith('image/')) {
            return {
              kind: 'image',
              src: resolvedUri,
              mimeType: mimeType || 'image/png',
              label: toolEventData.toolName || null,
              metadata: item._meta || null,
            };
          }
        }
      }
    }

    if (item.type === 'text' && typeof item.text === 'string') {
      return {
        kind: 'text',
        text: item.text,
        label: toolEventData.toolName || null,
        metadata: item._meta || null,
        format: item.format === 'ansi' || item.format === 'markdown' ? item.format : undefined,
      };
    }
  }

  return null;
};

export const extractTextFromToolEvent = (payload: any): string | null => {
  if (!payload) {
    return null;
  }

  const media = extractStreamMediaFromToolEvent(payload);
  if (media?.kind === 'text') {
    return media.text;
  }

  const result = payload.result ?? payload.fullToolData ?? null;
  if (typeof result === 'string') {
    return sanitizeOutputText(result);
  }

  if (Array.isArray(result)) {
    const texts = result
      .map(entry => {
        if (!entry) {
          return null;
        }
        if (typeof entry === 'string') {
          return entry;
        }
        if (typeof entry === 'object' && typeof entry.text === 'string') {
          return entry.text;
        }
        return null;
      })
      .filter((entry): entry is string => Boolean(entry));
    if (texts.length > 0) {
      return sanitizeOutputText(texts.join('\n'));
    }
  }

  return null;
};

export const parseBrowserStreamFrame = (payload: any): ParsedFrameMedia | null => {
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
