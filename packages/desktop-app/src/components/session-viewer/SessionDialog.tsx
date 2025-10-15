import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  AgentConfig,
  AgentExamplePhrase,
  SessionConversation,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { Bot, CirclePause, CirclePlay, RefreshCcw, Send, Video, X } from 'lucide-react';

import api from '../../hooks/api';
import { streamProviderInvocation } from '../../hooks/useProviderInvocationStream';
import { useToast } from '../../hooks/useToast';
import { useAgentStore } from '../../stores/agentStore';
import {
  type ActiveSessionMetadata,
  type LiveStreamEntry,
  useSessionStreamingStore,
} from '../../stores/sessionStreamingStore';
import { MCPTool } from '../../types/toolTypes';
import { ensureAskPrefix } from '../../utils/messagePrefix';
import { resolveSessionAssetSrc } from '../../utils/sessionAssetUtils';
import { SessionPublishDialog } from './SessionPublishDialog';

type Provider = 'claude' | 'codex';

type StreamPreferences = {
  browser: boolean;
  desktop: boolean;
  terminal: boolean;
};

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
      format?: 'plain' | 'ansi' | 'markdown';
      metadata?: Record<string, any> | null;
    };

type SessionDialogProps = {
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
  allowSessionActions?: boolean;
  inlineModeOverride?: boolean;
  streamPreferencesOverride?: Partial<StreamPreferences>;
  agentConfigOverride?: AgentConfig | null;
  hideToolEvents?: boolean;
};

type StreamEvent = {
  type: string;
  [key: string]: any;
};

const BROWSER_STREAM_DEFAULT_LABEL = 'Browser';
const TERMINAL_STREAM_DEFAULT_LABEL = 'Terminal';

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

const sanitizeOutputText = (value: string): string =>
  value
    .replace(/[^\x09\x0a\x0d\x20-\x7e]/g, '')
    .replace(/\u001b\[[0-9;]*[JKmsu]/g, '')
    .trimEnd();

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

const buildStreamId = (sessionId: string, suffix: string) => `${sessionId}:${suffix}`;
const getBrowserStreamId = (sessionId: string) => buildStreamId(sessionId, 'browser');
const getTerminalStreamId = (sessionId: string) => buildStreamId(sessionId, 'terminal');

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

  const hasKeyword =
    normalized && COMMAND_KEYWORDS.some(keyword => normalized.includes(keyword));
  const sourceKeyword =
    sourceRaw && COMMAND_KEYWORDS.some(keyword => sourceRaw.includes(keyword));
  const includesTerminal =
    normalized.includes('terminal') ||
    normalized.includes('shell') ||
    normalized.includes('cli') ||
    hasKeyword;
  const includesBrowser =
    normalized.includes('browser') || sourceRaw.includes('browser');

  if (includesBrowser) {
    return false;
  }
  if (includesTerminal || hasKeyword || sourceKeyword) {
    return true;
  }
  return Boolean(metadata?.isTerminalStream === true);
};

const summarizeArguments = (args: any): string | null => {
  if (!args) {
    return null;
  }
  if (typeof args === 'string') {
    return sanitizeOutputText(args);
  }
  if (Array.isArray(args)) {
    const segments = args
      .map(entry => {
        if (!entry) return null;
        if (typeof entry === 'string') return entry;
        try {
          return JSON.stringify(entry, null, 2);
        } catch {
          return null;
        }
      })
      .filter((entry): entry is string => Boolean(entry));
    return segments.length > 0 ? sanitizeOutputText(segments.join('\n')) : null;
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

const extractToolOutputText = (result: any): string | null => {
  if (!result) return null;
  if (typeof result === 'string') return sanitizeOutputText(result);
  if (Array.isArray(result)) {
    const textSegments = result
      .map(entry => {
        if (!entry) return null;
        if (typeof entry === 'string') return entry;
        if (typeof entry === 'object' && typeof entry.text === 'string') {
          return entry.text;
        }
        return null;
      })
      .filter((entry): entry is string => Boolean(entry));
    return textSegments.length > 0 ? sanitizeOutputText(textSegments.join('\n')) : null;
  }
  if (typeof result === 'object') {
    const terminalMeta = result._meta?.terminal ?? result.terminal ?? result.metadata?.terminal;
    if (terminalMeta) {
      if (typeof terminalMeta.rawOutput === 'string') {
        return sanitizeOutputText(terminalMeta.rawOutput);
      }
      if (typeof terminalMeta.output === 'string') {
        return sanitizeOutputText(terminalMeta.output);
      }
    }
    if (typeof result.output === 'string') {
      return sanitizeOutputText(result.output);
    }
    if (typeof result.stdout === 'string') {
      return sanitizeOutputText(result.stdout);
    }
  }
  return null;
};

const limitTextLength = (value: string, maxLength = 6000) =>
  value.length <= maxLength ? value : value.slice(value.length - maxLength);

const toStoreLiveStreamMedia = (
  media: StreamMedia | null | undefined
): LiveStreamEntry['media'] | null => {
  if (!media) return null;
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

const appendToolStreamUpdate = ({
  sessionId,
  payload,
  phase,
  result,
  errorText,
  updateLiveStream,
  markSessionActive,
  allowTerminalStreaming,
}: {
  sessionId: string;
  payload: any;
  phase: 'start' | 'complete' | 'error';
  result?: any;
  errorText?: string;
  updateLiveStream: (sessionId: string, entry: LiveStreamEntry | null) => void;
  markSessionActive: (sessionId: string, metadata?: ActiveSessionMetadata) => void;
  allowTerminalStreaming?: boolean;
}): { streamId: string; entry: LiveStreamEntry } | null => {
  if (!sessionId || !payload) return null;

  const toolName =
    (typeof payload.toolName === 'string' && payload.toolName) ||
    (typeof payload.name === 'string' && payload.name) ||
    '';

  const canStream = shouldStreamToolEvent(toolName, payload.metadata);
  if (canStream && allowTerminalStreaming === false) {
    return null;
  }

  const streamId = canStream
    ? getTerminalStreamId(sessionId)
    : buildToolStreamId(sessionId, payload);

  const storeState = useSessionStreamingStore.getState();
  const existing = storeState.liveStreams[sessionId]?.[streamId];
  if (!canStream && !existing) {
    return null;
  }

  const friendlyName = toolName || 'Tool Execution';

  const segments: string[] = [];
  if (phase === 'start') {
    const summary = summarizeArguments(payload.arguments);
    if (canStream) {
      segments.push(
        summary
          ? `${ANSI_PROMPT}❯ ${sanitizeOutputText(summary).trimEnd()}${ANSI_RESET}`
          : `${ANSI_PROMPT}❯ ${friendlyName}${ANSI_RESET}`
      );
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
        const commandText = payload?.arguments?.command || '';
        const normalized = stylizeFilesystemOutput(commandText, sanitizeOutputText(outputText).trimEnd());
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
  } else {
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

  const existingText = existing && existing.media?.kind === 'text' ? existing.media.text : '';
  const mergedText = limitTextLength(
    [existingText, segments.join('\n')].filter(Boolean).join(existingText ? '\n' : ''),
    6000
  );

  const entry: LiveStreamEntry = {
    streamId,
    title: canStream ? TERMINAL_STREAM_DEFAULT_LABEL : friendlyName,
    media: {
      kind: 'text',
      text: mergedText || `${friendlyName} activity`,
      label: canStream ? TERMINAL_STREAM_DEFAULT_LABEL : friendlyName,
      format: canStream ? 'ansi' : 'plain',
    },
    toolName: friendlyName,
    streamType: canStream ? 'terminal' : 'tool',
    updatedAt: Date.now(),
    status: phase === 'start' ? 'running' : phase === 'complete' ? 'ended' : 'error',
  };

  updateLiveStream(sessionId, entry);
  markSessionActive(sessionId, {
    streamId: canStream ? streamId : null,
    lastActivity: Date.now(),
  });

  return { streamId, entry };
};

const extractStreamSessionId = (payload: any, fallback?: string | null): string | null => {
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
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim();
      }
    }
  }
  if (fallback && fallback.trim()) {
    return fallback.trim();
  }
  return null;
};

const parseBrowserStreamFrame = (payload: any) => {
  const rawFrame =
    typeof payload?.frame === 'string'
      ? payload.frame
      : typeof payload?.data === 'string'
        ? payload.data
        : null;
  if (!rawFrame) return null;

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
  const label = typeof payload?.toolName === 'string' ? payload.toolName : null;

  return {
    kind: isVideo ? 'video' : 'image',
    src,
    mimeType,
    label,
    updatedAt: Date.now(),
  } as StreamMedia & { updatedAt: number };
};

export function SessionDialog({
  isOpen,
  onClose,
  agentId,
  provider,
  initialMessage = '',
  autoLaunch = false,
  onAutoLaunchComplete,
  initialSession = null,
  shouldPrefillInitialMessage = true,
  messagePlaceholder,
  allowSessionActions = true,
  streamPreferencesOverride,
  agentConfigOverride = null,
  hideToolEvents = false,
}: SessionDialogProps) {
  const [message, setMessage] = useState(() =>
    shouldPrefillInitialMessage ? initialMessage ?? '' : ''
  );
  const [loading, setLoading] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(initialSession?.id ?? null);
  const [currentSession, setCurrentSession] = useState<SessionConversation | null>(
    initialSession
  );
  const [streamingOutput, setStreamingOutput] = useState('');
  const [activeStreamId, setActiveStreamId] = useState<string | null>(null);
  const [pendingToolApproval, setPendingToolApproval] = useState<SessionPausedAction | null>(null);
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publishAgentConfig, setPublishAgentConfig] = useState<AgentConfig | null>(null);
  const [publishLoading, setPublishLoading] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const initialMessageRef = useRef(initialMessage || '');
  const autoLaunchTriggeredRef = useRef(false);
  const activeStreamSessionIdRef = useRef<string | null>(null);
  const streamCleanupRef = useRef<(() => void) | null>(null);

  const { info, error: showError } = useToast();
  const markSessionActive = useSessionStreamingStore(state => state.markActive);
  const markSessionComplete = useSessionStreamingStore(state => state.markComplete);
  const updateLiveStream = useSessionStreamingStore(state => state.updateLiveStream);
  const clearLiveStream = useSessionStreamingStore(state => state.clearLiveStream);

  const streamPreferences = useMemo<StreamPreferences>(() => {
    const defaults: StreamPreferences = { browser: true, desktop: false, terminal: true };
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

  const agents = useAgentStore(state => state.agents);
  const agentConfig = useMemo(() => {
    const fromStore = agents.find(a => a.id === agentId) ?? null;
    if (agentConfigOverride) {
      return agentConfigOverride;
    }
    return fromStore;
  }, [agents, agentId, agentConfigOverride]);

  const examplePhrases = useMemo(() => {
    const sources: Array<AgentExamplePhrase | string | null | undefined> =
      agentConfig?.examplePhrases ?? [];
    return sources
      .map(entry => {
        if (!entry) return null;
        if (typeof entry === 'string') return entry.trim();
        if (typeof entry.phrase === 'string') return entry.phrase.trim();
        return null;
      })
      .filter((entry): entry is string => Boolean(entry));
  }, [agentConfig?.examplePhrases]);

  useEffect(() => {
    if (!isOpen) {
      setCurrentSession(initialSession ?? null);
      setSessionId(initialSession?.id ?? null);
      setStreamingOutput('');
      setPendingToolApproval(null);
      setLoading(false);
      setActiveStreamId(null);
      if (streamCleanupRef.current) {
        streamCleanupRef.current();
        streamCleanupRef.current = null;
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    }
  }, [isOpen, initialSession]);

  const resetAndClose = useCallback(() => {
    if (loading && abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    if (streamCleanupRef.current) {
      streamCleanupRef.current();
      streamCleanupRef.current = null;
    }
    setMessage('');
    setLoading(false);
    setStreamingOutput('');
    setPendingToolApproval(null);
    setActiveStreamId(null);
    setErrorBanner(null);
    onClose();
  }, [loading, onClose]);

  const handlePublish = useCallback(async () => {
    if (!currentSession?.agentId && !agentId) {
      showError('Unable to load agent details for publishing.');
      return;
    }
    setPublishLoading(true);
    try {
      const config = await api.call<AgentConfig>({
        method: 'GET',
        path: `/agents/${currentSession?.agentId ?? agentId}`,
      });
      setPublishAgentConfig(config);
      setPublishDialogOpen(true);
    } catch (error) {
      console.error('❌ Failed to open publish dialog', error);
      showError('Unable to open publish dialog. Please try again.');
    } finally {
      setPublishLoading(false);
    }
  }, [agentId, currentSession?.agentId, showError]);

  const handleApproveTool = useCallback(
    async (toolExecutionId: string) => {
      if (!pendingToolApproval) return;
      try {
        setPendingToolApproval(prev =>
          prev && prev.id === toolExecutionId ? { ...prev, status: 'approved' } : prev
        );
        await api.call({
          method: 'POST',
          path: `/agents/${agentId}/tools/approval/${toolExecutionId}/approve`,
        });
        setPendingToolApproval(null);
        info('Tool approved. Waiting for results…');
      } catch (error) {
        console.error('❌ Failed to approve tool', error);
        showError('Unable to approve tool. Please try again.');
        setPendingToolApproval(prev =>
          prev && prev.id === toolExecutionId ? { ...prev, status: 'pending' } : prev
        );
      }
    },
    [agentId, info, pendingToolApproval, showError]
  );

  const handleRejectTool = useCallback(
    async (toolExecutionId: string) => {
      if (!pendingToolApproval) return;
      try {
        setPendingToolApproval(null);
        await api.call({
          method: 'POST',
          path: `/agents/${agentId}/tools/approval/${toolExecutionId}/reject`,
          body: { reason: 'User rejected the request.' },
        });
        info('Tool rejected. You can continue with a follow-up message.');
      } catch (error) {
        console.error('❌ Failed to reject tool', error);
        showError('Unable to reject tool. Please try again.');
      }
    },
    [agentId, info, pendingToolApproval, showError]
  );

  const updateSessionMessages = useCallback(
    (updater: (prev: SessionConversation | null) => SessionConversation | null) => {
      setCurrentSession(prev => {
        const next = updater(prev);
        return next;
      });
    },
    []
  );

  const processStreamEvent = useCallback(
    (event: StreamEvent, context: { sessionId: string; markAsActive?: boolean }) => {
      const trackedSessionId = context.sessionId;
      if (!trackedSessionId) {
        return;
      }

      if (event.type === 'browser_stream_begin') {
        const streamId = getBrowserStreamId(trackedSessionId);
        clearLiveStream(trackedSessionId);
        updateLiveStream(trackedSessionId, {
          streamId,
          title: BROWSER_STREAM_DEFAULT_LABEL,
          media: {
            kind: 'text',
            text: 'Connecting to browser stream…',
            label: BROWSER_STREAM_DEFAULT_LABEL,
            format: 'plain',
          },
          toolName: BROWSER_STREAM_DEFAULT_LABEL,
          streamType: 'browser',
          updatedAt: Date.now(),
          status: 'running',
        });
        markSessionActive(trackedSessionId, {
          streamId,
          lastActivity: Date.now(),
        });
        return;
      }

      if (event.type === 'browser_stream_frame') {
        const parsedMedia = parseBrowserStreamFrame(event.data || event);
        if (parsedMedia) {
          const streamId = getBrowserStreamId(trackedSessionId);
          updateLiveStream(trackedSessionId, {
            streamId,
            title: parsedMedia.label || BROWSER_STREAM_DEFAULT_LABEL,
            media: parsedMedia,
            toolName: parsedMedia.label || BROWSER_STREAM_DEFAULT_LABEL,
            streamType: 'browser',
            updatedAt: parsedMedia.updatedAt,
            status: 'running',
          });
          markSessionActive(trackedSessionId, {
            streamId,
            lastActivity: parsedMedia.updatedAt,
          });
        }
        return;
      }

      if (event.type === 'browser_stream_end') {
        const streamId = getBrowserStreamId(trackedSessionId);
        const storeState = useSessionStreamingStore.getState();
        const existing = storeState.liveStreams[trackedSessionId]?.[streamId];
        if (existing) {
          updateLiveStream(trackedSessionId, {
            ...existing,
            updatedAt: Date.now(),
            status: 'ended',
          });
        }
        markSessionActive(trackedSessionId, { streamId: null, lastActivity: Date.now() });
        return;
      }

      if (event.type === 'tool_start') {
        appendToolStreamUpdate({
          sessionId: trackedSessionId,
          payload: event.data,
          phase: 'start',
          updateLiveStream,
          markSessionActive,
          allowTerminalStreaming: streamPreferences.terminal,
        });
        updateSessionMessages(prev => {
          if (!prev) return prev;
          const toolExecutions = prev.toolExecutions ? [...prev.toolExecutions] : [];
          toolExecutions.push({
            id: event.data.id,
            toolName: event.data.toolName,
            arguments: event.data.arguments,
            result: null,
            isError: false,
            timestamp: new Date(event.data.timestamp ?? Date.now()),
            metadata: event.data.metadata ?? {},
            approvalStatus: event.data.requiresApproval ? 'pending' : undefined,
            requiresApproval: event.data.requiresApproval ?? false,
          } as ToolExecutionRecord);
          return {
            ...prev,
            toolExecutions,
            lastActivity: new Date(),
          };
        });
        return;
      }

      if (event.type === 'tool_complete' || event.type === 'tool_error') {
        const phase = event.type === 'tool_complete' ? 'complete' : 'error';
        appendToolStreamUpdate({
          sessionId: trackedSessionId,
          payload: event.data,
          phase,
          result: event.data.result,
          errorText: event.data.error,
          updateLiveStream,
          markSessionActive,
          allowTerminalStreaming: streamPreferences.terminal,
        });
        updateSessionMessages(prev => {
          if (!prev) return prev;
          const toolExecutions = prev.toolExecutions ? [...prev.toolExecutions] : [];
          const index = toolExecutions.findIndex(tool => tool.id === event.data.id);
          if (index >= 0) {
            toolExecutions[index] = {
              ...toolExecutions[index],
              result: event.data.result,
              isError: phase === 'error',
              metadata: {
                ...(toolExecutions[index].metadata ?? {}),
                ...(event.data.metadata ?? {}),
              },
              approvalStatus:
                phase === 'error'
                  ? 'rejected'
                  : toolExecutions[index].approvalStatus === 'pending'
                    ? 'approved'
                    : toolExecutions[index].approvalStatus,
            };
          }
          return {
            ...prev,
            toolExecutions,
            lastActivity: new Date(),
          };
        });
        return;
      }

      if (event.type === 'paused_action_created') {
        setPendingToolApproval(event.data);
        markSessionActive(trackedSessionId, {
          hasPendingApproval: true,
          pausedAction: event.data,
          lastActivity: Date.now(),
        });
        return;
      }

      if (event.type === 'paused_action_resolved') {
        setPendingToolApproval(null);
        markSessionActive(trackedSessionId, {
          hasPendingApproval: false,
          pausedAction: null,
          lastActivity: Date.now(),
        });
        return;
      }

      if (event.type === 'output' || event.type === 'error_output') {
        const chunk =
          typeof event.data === 'string'
            ? event.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
            : '';
        if (chunk) {
          setStreamingOutput(prev => (prev ? `${prev}${chunk}` : chunk));
        }
        return;
      }

      if (event.type === 'message_added') {
        const message = event.message ?? event.data;
        if (!message) return;
        updateSessionMessages(prev => {
          if (!prev) return prev;
          const messages = prev.messages ? [...prev.messages] : [];
          messages.push({
            role: message.role,
            content: message.content,
            timestamp: new Date(message.timestamp ?? Date.now()),
          });
          return {
            ...prev,
            messages,
            lastActivity: new Date(),
          };
        });
      }
    },
    [clearLiveStream, markSessionActive, streamPreferences.terminal, updateLiveStream, updateSessionMessages]
  );

  const handleStream = useCallback(
    async (payload: { message: string }) => {
      const { message: userMessage } = payload;
      const trimmed = userMessage.trim();
      if (!trimmed) {
        return;
      }

      const shouldRecordUser = true;
      setLoading(true);
      setErrorBanner(null);

      const existingSessionId = sessionId || currentSession?.id || null;
      let resolvedSessionId: string | null = existingSessionId;
      let sourceSession = currentSession;

      if (!resolvedSessionId) {
        try {
          const init = await api.call<{
            success: boolean;
            sessionId?: string;
            provider?: string;
            model?: string | null;
          }>({
            method: 'POST',
            path: `/agents/${agentId}/sessions/init`,
            body: { provider },
          });

          if (!(init?.success && typeof init.sessionId === 'string' && init.sessionId.trim())) {
            throw new Error('Unable to create session');
          }

          resolvedSessionId = init.sessionId.trim();
          sourceSession = {
            id: resolvedSessionId,
            agentId,
            agentName: agentConfig?.name ?? agentId,
            sessionPath: '',
            startTime: new Date(),
            lastActivity: new Date(),
            title: trimmed.substring(0, 60),
            messages: [],
            toolExecutions: [],
            metadata: { provider },
            pausedAction: null,
          };
          setCurrentSession(sourceSession);
          setSessionId(resolvedSessionId);
        } catch (error) {
          console.error('❌ Failed to initialise session', error);
          setLoading(false);
          showError(
            error instanceof Error ? error.message : 'Unable to start session. Please try again.'
          );
          return;
        }
      }

      if (!resolvedSessionId) {
        setLoading(false);
        return;
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      activeStreamSessionIdRef.current = resolvedSessionId;

      const baseSession: SessionConversation = sourceSession!
        ? {
            ...sourceSession!,
            messages: shouldRecordUser
              ? [
                  ...(sourceSession?.messages ?? []),
                  {
                    role: 'user',
                    content: userMessage,
                    timestamp: new Date(),
                  },
                ]
              : sourceSession?.messages ?? [],
            lastActivity: new Date(),
          }
        : {
            id: resolvedSessionId,
            agentId,
            agentName: agentConfig?.name ?? agentId,
            sessionPath: '',
            startTime: new Date(),
            lastActivity: new Date(),
            title: trimmed.substring(0, 60),
            messages: shouldRecordUser
              ? [
                  {
                    role: 'user',
                    content: userMessage,
                    timestamp: new Date(),
                  },
                ]
              : [],
            toolExecutions: [],
            pausedAction: null,
            metadata: { provider },
          };

      setCurrentSession(baseSession);
      setStreamingOutput('');
      markSessionActive(resolvedSessionId, {
        agentId,
        agentName: agentConfig?.name ?? agentId,
        provider,
        lastActivity: Date.now(),
      });

      const handleError = (error: unknown) => {
        console.error('❌ Stream error', error);
        const message =
          error instanceof Error ? error.message : 'Agent reported an error while processing.';
        setErrorBanner(message);
        setStreamingOutput('');
      };

      const processEventWrapper = (event: StreamEvent) => {
        try {
          processStreamEvent(event, { sessionId: resolvedSessionId! });
        } catch (error) {
          handleError(error);
        }
      };

      try {
        await streamProviderInvocation({
          agentId,
          body: {
            provider,
            query: trimmed,
            sessionId: resolvedSessionId,
            enableBrowserStream: streamPreferences.browser,
            enableDesktopStream: streamPreferences.desktop,
          },
          signal: controller.signal,
          onStart: streamId => setActiveStreamId(streamId),
          onEvent: processEventWrapper,
        });
      } catch (error) {
        handleError(error);
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setActiveStreamId(null);
        setLoading(false);
        markSessionComplete(resolvedSessionId);
        activeStreamSessionIdRef.current = null;
        onAutoLaunchComplete?.();
      }
    },
    [
      agentConfig?.name,
      agentId,
      currentSession,
      markSessionActive,
      markSessionComplete,
      processStreamEvent,
      provider,
      sessionId,
      showError,
      streamPreferences.browser,
      streamPreferences.desktop,
      streamPreferences.terminal,
    ]
  );

  const handleSendMessage = useCallback(async () => {
    const trimmed = message.trim();
    if (!trimmed) return;
    await handleStream({ message: ensureAskPrefix(agentConfig?.name ?? agentId, trimmed) });
    setMessage('');
  }, [agentConfig?.name, agentId, handleStream, message]);

  useEffect(() => {
    if (!isOpen || !autoLaunch || autoLaunchTriggeredRef.current) {
      return;
    }
    const initial = initialMessageRef.current.trim();
    if (!initial) {
      return;
    }
    autoLaunchTriggeredRef.current = true;
    void handleStream({ message: initial });
  }, [autoLaunch, handleStream, isOpen]);

  const liveStreams = useSessionStreamingStore(
    useCallback(state => {
      if (!sessionId) return [];
      return Object.values(state.liveStreams[sessionId] ?? {});
    }, [sessionId])
  );

  const handleExamplePhraseClick = useCallback(
    (phrase: string) => {
      setMessage(phrase);
    },
    []
  );

  if (!isOpen) {
    return null;
  }

  const hasMessages = (currentSession?.messages?.length ?? 0) > 0;
  const canSend = Boolean(message.trim()) && !loading;

  const sessionMessages = currentSession?.messages ?? [];

  const approvalToolName =
    pendingToolApproval?.tool?.name ?? pendingToolApproval?.tool?.resolvedId ?? 'Tool Request';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur">
      <div className="relative flex h-[90vh] w-[min(1100px,95vw)] flex-col overflow-hidden rounded-3xl border border-slate-700/60 bg-slate-900 shadow-2xl">
        <header className="flex items-center justify-between gap-4 border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-3">
            {agentConfig?.avatarUrl ? (
              <img
                src={agentConfig.avatarUrl}
                alt={agentConfig.name}
                className="h-10 w-10 rounded-full border border-slate-500/40 object-cover"
              />
            ) : (
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-sky-500/20 text-sky-200">
                <Bot className="h-5 w-5" />
              </div>
            )}
            <div className="min-w-0">
              <h2 className="truncate text-lg font-semibold text-slate-100">
                {agentConfig?.name ?? agentId}
              </h2>
              <p className="truncate text-xs text-slate-400">
                {agentConfig?.shortDescription || agentConfig?.description || 'Interactive session'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {allowSessionActions ? (
              <button
                type="button"
                onClick={handlePublish}
                disabled={publishLoading}
                className="inline-flex items-center gap-2 rounded-full border border-sky-400/50 px-4 py-2 text-sm font-medium text-sky-100 transition hover:bg-sky-500/10 disabled:opacity-60"
              >
                <Video className="h-4 w-4" />
                Publish
              </button>
            ) : null}
            <button
              type="button"
              onClick={resetAndClose}
              className="rounded-full border border-slate-600/60 p-2 text-slate-200 transition hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="grid flex-1 grid-cols-1 gap-0 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <section className="flex flex-col border-b border-slate-800/70 md:border-b-0 md:border-r">
            <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
              {errorBanner ? (
                <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2 text-sm text-red-200">
                  {errorBanner}
                </div>
              ) : null}

              {pendingToolApproval ? (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-100">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="text-base font-semibold">{approvalToolName}</h3>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleRejectTool(pendingToolApproval.id)}
                        className="inline-flex items-center gap-1 rounded-full border border-amber-400/50 px-3 py-1 text-xs uppercase tracking-wide text-amber-200 transition hover:bg-amber-500/10"
                      >
                        <CirclePause className="h-3 w-3" />
                        Reject
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApproveTool(pendingToolApproval.id)}
                        className="inline-flex items-center gap-1 rounded-full border border-emerald-400/50 px-3 py-1 text-xs uppercase tracking-wide text-emerald-200 transition hover:bg-emerald-500/10"
                      >
                        <CirclePlay className="h-3 w-3" />
                        Approve
                      </button>
                    </div>
                  </div>
                  <p className="mt-2 text-xs text-amber-200/80">
                    {pendingToolApproval.tool?.name || 'Tool'} is awaiting your approval.
                  </p>
                </div>
              ) : null}

              {sessionMessages.map((msg, index) => (
                <div
                  key={`${msg.timestamp?.toString() ?? index}-${msg.role}-${index}`}
                  className={`rounded-2xl border border-slate-800/60 px-4 py-3 text-sm leading-6 shadow ${
                    msg.role === 'assistant'
                      ? 'bg-slate-800/40 text-slate-100'
                      : 'bg-slate-900/70 text-slate-300'
                  }`}
                >
                  <div className="mb-1 text-xs uppercase tracking-wide text-slate-500">
                    {msg.role === 'assistant' ? 'Assistant' : msg.role === 'system' ? 'System' : 'You'}
                  </div>
                  <div className="whitespace-pre-wrap break-words text-sm text-slate-100">
                    {typeof msg.content === 'string'
                      ? msg.content
                      : JSON.stringify(msg.content, null, 2)}
                  </div>
                </div>
              ))}

              {streamingOutput ? (
                <div className="rounded-2xl border border-slate-700/70 bg-slate-800/50 p-4 text-sm text-slate-100 shadow">
                  <div className="mb-1 flex items-center gap-2 text-xs uppercase tracking-wide text-slate-400">
                    <RefreshCcw className="h-3 w-3 animate-spin" />
                    Streaming
                  </div>
                  <pre className="whitespace-pre-wrap text-slate-100">{streamingOutput}</pre>
                </div>
              ) : null}

              {!hasMessages && !streamingOutput && examplePhrases.length > 0 ? (
                <div className="rounded-2xl border border-slate-700/60 bg-slate-900/60 p-4">
                  <h3 className="text-sm font-semibold text-slate-100">Try asking…</h3>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {examplePhrases.slice(0, 6).map(phrase => (
                      <button
                        key={phrase}
                        type="button"
                        onClick={() => handleExamplePhraseClick(phrase)}
                        className="rounded-full border border-slate-700 px-3 py-1 text-xs text-slate-200 transition hover:border-slate-500 hover:bg-slate-800/60"
                      >
                        {phrase}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>

            <footer className="border-t border-slate-800/70 px-6 py-4">
              <div className="flex items-end gap-3">
                <textarea
                  value={message}
                  onChange={event => setMessage(event.target.value)}
                  disabled={loading}
                  rows={message ? Math.min(message.split('\n').length + 1, 6) : 3}
                  placeholder={
                    messagePlaceholder ||
                    (examplePhrases.length > 0
                      ? `Try asking “${examplePhrases[0]}”`
                      : 'Ask a follow-up question…')
                  }
                  className="min-h-[60px] flex-1 resize-none rounded-2xl border border-slate-700/60 bg-slate-900/70 px-4 py-3 text-sm text-slate-100 shadow-inner focus:border-slate-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleSendMessage()}
                  disabled={!canSend}
                  className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-sky-500 text-white shadow transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:bg-slate-700"
                >
                  {loading ? (
                    <RefreshCcw className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                </button>
              </div>
            </footer>
          </section>

          <aside className="flex flex-col border-t border-slate-800/70 bg-slate-950/40 md:border-t-0">
            <div className="flex items-center justify-between border-b border-slate-800/70 px-4 py-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Live Streams
              </h3>
              <span className="text-xs text-slate-500">
                {liveStreams.length === 0 ? 'Idle' : `${liveStreams.length} active`}
              </span>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
              {liveStreams.length === 0 ? (
                <div className="rounded-xl border border-slate-800/60 bg-slate-900/70 p-4 text-sm text-slate-400">
                  Streams will appear here when the agent opens the browser or terminal.
                </div>
              ) : null}
              {liveStreams.map(stream => (
                <div
                  key={stream.streamId}
                  className="group rounded-xl border border-slate-800/70 bg-slate-900/70 p-4 transition hover:border-slate-600"
                >
                  <div className="mb-2 flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-slate-100">{stream.title}</h4>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] uppercase tracking-wide ${
                        stream.status === 'running'
                          ? 'bg-emerald-500/20 text-emerald-200'
                          : stream.status === 'error'
                            ? 'bg-red-500/20 text-red-200'
                            : 'bg-slate-700/40 text-slate-300'
                      }`}
                    >
                      {stream.status === 'running'
                        ? 'Live'
                        : stream.status === 'error'
                          ? 'Error'
                          : 'Ended'}
                    </span>
                  </div>
                  {stream.media?.kind === 'text' ? (
                    <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap text-xs text-slate-200">
                      {stream.media.text}
                    </pre>
                  ) : stream.media?.kind === 'image' ? (
                    <img
                      src={stream.media.src}
                      alt={stream.media.label ?? stream.title}
                      className="max-h-40 w-full rounded-lg border border-slate-800/50 object-contain"
                    />
                  ) : stream.media?.kind === 'video' ? (
                    <video
                      src={stream.media.src}
                      className="max-h-40 w-full rounded-lg border border-slate-800/50 object-contain"
                      controls
                      muted
                      loop
                    />
                  ) : null}
                </div>
              ))}
            </div>
          </aside>
        </div>
      </div>

      <SessionPublishDialog
        isOpen={publishDialogOpen}
        agent={publishAgentConfig}
        onClose={() => setPublishDialogOpen(false)}
      />
    </div>
  );
}

export function AgentSessionDialog(props: SessionDialogProps) {
  return <SessionDialog {...props} />;
}

export function SessionViewerDialog(props: SessionDialogProps) {
  return <SessionDialog {...props} />;
}
