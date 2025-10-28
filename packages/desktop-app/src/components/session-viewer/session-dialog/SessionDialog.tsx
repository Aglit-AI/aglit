import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

import type { AgentConfig, SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';
import { Bot, Monitor, Terminal as TerminalIcon } from 'lucide-react';

import api from '../../../hooks/api';
import { useAudioRecorder } from '../../../hooks/useAudioRecorder';
import { useIntervalRotation } from '../../../hooks/useIntervalRotation';
import { useToast } from '../../../hooks/useToast';
import { usePageStore } from '../../../stores/pageStore';
import { dedupeToolExecutions } from '../../../utils/toolExecutionUtils';
import { Dialog } from '../../Dialog';
import type { SessionScreenCard } from '../../ToolActivityPanel';
import { SessionFollowUpPanel } from '../SessionFollowUpPanel';
import { SessionPublishDialog } from '../SessionPublishDialog';
import { SessionViewerExportDialog } from '../SessionViewerExportDialog';
import { type SessionTimelineItem, SessionViewerTimeline } from '../SessionViewerTimeline';
import { LiveStreamDock } from '../live-stream/LiveStreamDock';
import { SessionViewerLiveStreamWindow } from '../live-stream/SessionViewerLiveStreamWindow';
import { SessionDialogHeader } from './SessionDialogHeader';
import { mapLiveStreamEntryToScreenCard } from './streamUtils';
import type { SessionDialogProps } from './types';
import { useSessionDialogController } from './useSessionDialogController';

const PROVIDER_LABELS: Record<string, string> = {
  claude: 'Claude',
  anthropic: 'Claude',
  codex: 'OpenAI',
  openai: 'OpenAI',
};

const DEFAULT_FORMAT_TIMESTAMP = (value: Date | string): string => {
  try {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      return String(value);
    }
    return date.toLocaleString();
  } catch {
    return String(value);
  }
};

const isUserInitiatedTool = (execution: ToolExecutionRecord | undefined | null): boolean => {
  if (!execution) {
    return false;
  }
  const directSource = (execution.metadata as Record<string, unknown> | undefined)?.source;
  if (typeof directSource === 'string' && directSource.toLowerCase() === 'user') {
    return true;
  }
  const resultMeta = (execution.result as any)?._meta;
  const resultSource =
    resultMeta && typeof resultMeta.source === 'string' ? resultMeta.source : undefined;
  if (resultSource && resultSource.toLowerCase() === 'user') {
    return true;
  }
  const fullToolData = (execution as any).fullToolData;
  const responseMeta =
    fullToolData && typeof fullToolData === 'object'
      ? (fullToolData.response?._meta as Record<string, unknown> | undefined)
      : undefined;
  const nestedSource =
    responseMeta && typeof responseMeta.source === 'string' ? responseMeta.source : undefined;
  return typeof nestedSource === 'string' && nestedSource.toLowerCase() === 'user';
};

const ThinkingStatusBanner = ({ agentName }: { agentName?: string | null }) => {
  const displayName = agentName && agentName.trim().length > 0 ? agentName.trim() : 'Agent';
  return (
    <div className="px-1 sm:px-3">
      <div className="rounded-3xl border border-slate-800/70 bg-slate-900/80 px-4 py-4 shadow-[0_12px_32px_rgba(15,23,42,0.45)]">
        <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-slate-200/85">
          <Bot size={14} className="text-emerald-400" />
          <span className="text-xs font-semibold uppercase text-emerald-300">{displayName}</span>
          <span className="text-xs text-emerald-200/80">thinking…</span>
          <span className="ml-auto flex gap-1">
            <span
              className="h-2 w-2 rounded-full bg-emerald-400 animate-bounce"
              style={{ animationDelay: '0ms' }}
            />
            <span
              className="h-2 w-2 rounded-full bg-emerald-400 animate-bounce"
              style={{ animationDelay: '150ms' }}
            />
            <span
              className="h-2 w-2 rounded-full bg-emerald-400 animate-bounce"
              style={{ animationDelay: '300ms' }}
            />
          </span>
        </div>
      </div>
    </div>
  );
};

const MAX_FOLLOW_UP_SUGGESTIONS = 6;
const SUGGEST_FOLLOW_UP_TOOL_IDS = new Set(['1p_system_suggest_follow_up']);

const normalizeToolIdentifier = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) {
    return '';
  }
  const segments = trimmed.split('__').filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : trimmed;
};

const toTimestamp = (value: unknown): number | null => {
  if (!value) {
    return null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const candidate = new Date(value);
    const ms = candidate.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
};

const sanitizeSuggestionList = (input: unknown): string[] => {
  if (!Array.isArray(input)) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  input.forEach(entry => {
    if (typeof entry !== 'string') {
      return;
    }
    const trimmed = entry.trim();
    if (!trimmed) {
      return;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    normalized.push(trimmed);
  });
  return normalized.slice(0, MAX_FOLLOW_UP_SUGGESTIONS);
};

const extractSuggestionsFromValue = (
  value: unknown,
  visited: Set<unknown> = new Set()
): string[] | null => {
  if (value === null || typeof value === 'undefined') {
    return null;
  }

  if (Array.isArray(value)) {
    for (const entry of value) {
      const nested = extractSuggestionsFromValue(entry, visited);
      if (nested && nested.length > 0) {
        return nested;
      }
    }
    return null;
  }

  if (typeof value !== 'object') {
    return null;
  }

  if (visited.has(value)) {
    return null;
  }
  visited.add(value);

  const record = value as Record<string, unknown>;

  if (Array.isArray(record.followUpSuggestions)) {
    const direct = sanitizeSuggestionList(record.followUpSuggestions);
    if (direct.length > 0) {
      return direct;
    }
  }

  const nestedSources: unknown[] = [
    record._meta,
    record.result,
    record.response,
    record.data,
    record.payload,
  ];

  if (Array.isArray(record.content)) {
    nestedSources.push(record.content);
  }

  for (const source of nestedSources) {
    if (!source) {
      continue;
    }
    const nested = extractSuggestionsFromValue(source, visited);
    if (nested && nested.length > 0) {
      return nested;
    }
  }

  return null;
};

const collectFollowUpSuggestions = (
  execution: ToolExecutionRecord
): { suggestions: string[]; timestamp: number | null } | null => {
  const rawResolvedId =
    typeof execution.metadata?.resolvedToolId === 'string'
      ? execution.metadata.resolvedToolId
      : execution.toolName;
  let normalizedId = normalizeToolIdentifier(rawResolvedId);
  if (!normalizedId) {
    normalizedId = normalizeToolIdentifier(execution.toolName);
  }
  if (!SUGGEST_FOLLOW_UP_TOOL_IDS.has(normalizedId)) {
    return null;
  }

  const candidateSources: unknown[] = [
    execution.result,
    (execution as any).fullToolData,
    execution.metadata,
  ];

  let suggestions: string[] | null = null;

  for (const source of candidateSources) {
    const extracted = extractSuggestionsFromValue(source);
    if (extracted && extracted.length > 0) {
      suggestions = sanitizeSuggestionList(extracted);
      if (suggestions.length > 0) {
        break;
      }
    }
  }

  if (!suggestions || suggestions.length === 0) {
    return null;
  }

  const timestamp =
    toTimestamp((execution as any).timestamp) ??
    toTimestamp((execution.metadata as any)?.timestamp) ??
    null;

  return {
    suggestions,
    timestamp,
  };
};

function stripPrependedSystemPrompt(content: string | undefined | null): {
  text: string;
  stripped: boolean;
} {
  const stripLeadingRoleLabel = (value: string): string => {
    const trimmed = value.trimStart();
    if (/^(user|assistant):/i.test(trimmed)) {
      return trimmed.slice(trimmed.indexOf(':') + 1).trimStart();
    }
    return trimmed;
  };

  if (typeof content !== 'string') {
    return { text: '', stripped: false };
  }

  const trimmed = content.trimStart();
  const hasSystemPrefix = trimmed.toLowerCase().startsWith('system:');
  if (!hasSystemPrefix) {
    const cleaned = stripLeadingRoleLabel(trimmed);
    const stripped = cleaned !== content;
    return { text: cleaned, stripped };
  }

  const normalized = trimmed.replace(/\r\n/g, '\n');
  const delimiterIndex = normalized.indexOf('\n\n');
  if (delimiterIndex === -1) {
    return {
      text: stripLeadingRoleLabel(normalized.slice(normalized.indexOf(':') + 1)),
      stripped: true,
    };
  }

  const remainder = normalized.slice(delimiterIndex + 2);
  if (!remainder.trim()) {
    return { text: '', stripped: true };
  }

  return { text: stripLeadingRoleLabel(remainder), stripped: true };
}

function buildTimelineItems(
  session: SessionConversation | null,
  hideToolEvents: boolean
): SessionTimelineItem[] {
  if (!session) return [];
  const items: SessionTimelineItem[] = [];

  if (session.messages) {
    session.messages.forEach(message => {
      if (message.role === 'system') {
        return;
      }
      let displayMessage = message;
      if (typeof message.content === 'string') {
        const { text, stripped } = stripPrependedSystemPrompt(message.content);
        if (stripped) {
          displayMessage = {
            ...message,
            content: text,
          };
        }
      }
      items.push({
        type: 'message',
        timestamp: new Date(message.timestamp),
        data: displayMessage,
      });
    });
  }

  if (!hideToolEvents && session.toolExecutions) {
    const dedupedExecutions = dedupeToolExecutions(
      session.toolExecutions,
      session.metadata?.provider
    );
    dedupedExecutions.forEach(execution => {
      // Skip user-initiated tools - they're now logged as user messages
      if (isUserInitiatedTool(execution)) {
        return;
      }
      items.push({ type: 'tool', timestamp: new Date(execution.timestamp), data: execution });
    });
  }

  items.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

  // Associate tools with their preceding assistant message based on timestamp proximity
  const timeline: SessionTimelineItem[] = [];
  const addedToolKeys = new Set<string>(); // Track which tools have been added to prevent duplicates
  const pendingTools: Array<{
    key: string;
    execution: ToolExecutionRecord;
    timestamp: number;
  }> = [];

  for (const item of items) {
    if (item.type === 'message') {
      const existingTools =
        item.data && Array.isArray((item.data as any).tools) ? [...(item.data as any).tools] : [];
      if (existingTools.length > 0) {
        existingTools.forEach(existingTool => {
          if (!existingTool) return;
          const toolName =
            typeof existingTool.toolName === 'string' ? existingTool.toolName : 'tool';
          const timestampMs =
            existingTool.timestamp instanceof Date
              ? existingTool.timestamp.getTime()
              : typeof existingTool.timestamp === 'string' ||
                  typeof existingTool.timestamp === 'number'
                ? new Date(existingTool.timestamp).getTime()
                : item.timestamp.getTime();
          const roundedTimestamp = Number.isFinite(timestampMs)
            ? Math.floor(timestampMs / 1000)
            : Math.floor(item.timestamp.getTime() / 1000);
          const argsKey =
            existingTool.arguments && typeof existingTool.arguments === 'object'
              ? JSON.stringify(existingTool.arguments)
              : '';
          addedToolKeys.add(`${toolName}-${roundedTimestamp}-${argsKey}`);
        });
      }
      const messageEntry: SessionTimelineItem = {
        ...item,
        data: {
          ...item.data,
          tools: existingTools,
        },
      };
      timeline.push(messageEntry);

      // Attach any pending tools waiting for the next assistant response
      if (messageEntry.data.role === 'assistant' && pendingTools.length > 0) {
        const messageTimestamp = messageEntry.timestamp.getTime();
        const attachable: typeof pendingTools = [];
        const remaining: typeof pendingTools = [];

        pendingTools.forEach(pending => {
          // Allow small negative skew (tool slightly after message timestamp due to clock drift)
          if (messageTimestamp + 15000 >= pending.timestamp) {
            attachable.push(pending);
          } else {
            remaining.push(pending);
          }
        });

        if (attachable.length > 0) {
          messageEntry.data.tools = messageEntry.data.tools || [];
          attachable.forEach(pending => {
            messageEntry.data.tools.push(pending.execution);
            addedToolKeys.add(pending.key);
          });
        }

        pendingTools.length = 0;
        pendingTools.push(...remaining);
      }
    } else if (item.type === 'tool') {
      const execution = item.data as ToolExecutionRecord;

      // Create a more robust deduplication key using toolName and approximate timestamp
      // Round timestamp to nearest second to catch near-duplicate executions
      const timestampMs = new Date(execution.timestamp).getTime();
      const roundedTimestamp = Math.floor(timestampMs / 1000);
      const argsKey = execution.arguments ? JSON.stringify(execution.arguments) : '';
      const toolKey = `${execution.toolName}-${roundedTimestamp}-${argsKey}`;

      // Skip if this tool has already been added to a message
      if (addedToolKeys.has(toolKey)) {
        continue;
      }

      // All tools are always shown as badges on messages, never as standalone cards
      // Find the closest preceding assistant message by timestamp
      let targetMessageIndex: number | null = null;
      const toolTimestamp = item.timestamp.getTime();

      for (let i = timeline.length - 1; i >= 0; i--) {
        const timelineItem = timeline[i];
        if (timelineItem.type === 'message') {
          const messageTimestamp = timelineItem.timestamp.getTime();

          // Found an assistant message that precedes this tool
          // Don't stop at user messages - tools can belong to earlier assistant messages
          if (timelineItem.data.role === 'assistant' && messageTimestamp <= toolTimestamp) {
            targetMessageIndex = i;
            break;
          }
        }
      }

      if (targetMessageIndex !== null) {
        // Attach tool to the target assistant message
        const messageItem = timeline[targetMessageIndex];
        if (!messageItem.data.tools) {
          messageItem.data.tools = [];
        }
        messageItem.data.tools.push(execution);
        addedToolKeys.add(toolKey); // Mark this tool as added
      } else {
        pendingTools.push({
          key: toolKey,
          execution,
          timestamp: toolTimestamp,
        });
      }
    }
  }

  if (pendingTools.length > 0) {
    pendingTools.forEach(pending => {
      let candidateIndex = -1;
      let candidateDiff = Number.POSITIVE_INFINITY;
      for (let i = 0; i < timeline.length; i += 1) {
        const timelineItem = timeline[i];
        if (timelineItem.type !== 'message' || timelineItem.data.role !== 'assistant') {
          continue;
        }
        const diff = Math.abs(timelineItem.timestamp.getTime() - pending.timestamp);
        if (diff < candidateDiff) {
          candidateDiff = diff;
          candidateIndex = i;
        }
      }

      if (candidateIndex >= 0) {
        const messageItem = timeline[candidateIndex];
        const targetTools = messageItem.data.tools ?? [];
        targetTools.push(pending.execution);
        messageItem.data.tools = targetTools;
        addedToolKeys.add(pending.key);
      }
    });

    pendingTools.length = 0;
  }

  return timeline;
}

function getLatestAssistantMessage(
  timeline: SessionTimelineItem[]
): SessionConversation['messages'][number] | null {
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const entry = timeline[index];
    if (entry.type === 'message' && entry.data?.role === 'assistant') {
      return entry.data;
    }
  }
  return null;
}

function collectToolNames(executions: ToolExecutionRecord[] | undefined): string[] {
  if (!executions) return [];
  const names = new Set<string>();
  executions.forEach(execution => {
    if (execution.toolName) {
      names.add(execution.toolName);
    }
  });
  return Array.from(names).sort();
}

function createPlaceholderSession({
  agentId,
  agentName,
  provider,
}: {
  agentId: string;
  agentName: string;
  provider: string;
}): SessionConversation {
  const timestamp = new Date();
  return {
    id: `pending-session-${agentId}`,
    agentId,
    agentName,
    sessionPath: '',
    startTime: timestamp,
    lastActivity: timestamp,
    title: '',
    messages: [],
    toolExecutions: [],
    metadata: {
      provider,
    },
    pausedAction: null,
  };
}

export function SessionDialog(props: SessionDialogProps) {
  const {
    allowSessionActions = true,
    messagePlaceholder,
    isOpen,
    agentId,
    provider,
    useOverlayChrome = false,
    layout = 'desktop',
    allowAgentNavigation = true,
    headerVariant = 'default',
    showInlineLiveStreamDock = true,
  } = props;

  const {
    message,
    setMessage,
    loading,
    agent,
    currentSession,
    examplePhrases,
    streamingOutput,
    errorBanner,
    clearErrorBanner,
    pendingToolApproval,
    approvingToolId,
    liveStreams,
    canSend,
    handleApproveTool,
    handleRejectTool,
    handleSendMessage,
    handleExamplePhraseClick,
    resetAndClose,
    abortStreaming,
    reconnectSession,
  } = useSessionDialogController(props);

  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publishAgentConfig, setPublishAgentConfig] = useState<AgentConfig | null>(null);
  const [publishLoading, setPublishLoading] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const { error: showError } = useToast();
  const setCurrentView = usePageStore(state => state.setCurrentView);

  const { recordingState, startRecording, stopRecording, setProcessing, setIdle } =
    useAudioRecorder();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const isPublicLayout = layout === 'public';
  const isDesktopLayout = layout === 'desktop';
  const inlineMode = isPublicLayout || Boolean(props.inlineModeOverride);
  const [exampleCarouselVariant, setExampleCarouselVariant] = useState<'default' | 'compact'>(
    'default'
  );
  const [isPublicCompactViewport, setIsPublicCompactViewport] = useState(false);

  const timelineItems = useMemo(
    () => buildTimelineItems(currentSession, Boolean(props.hideToolEvents)),
    [currentSession, props.hideToolEvents]
  );

  const latestAssistantMessage = useMemo(
    () => getLatestAssistantMessage(timelineItems),
    [timelineItems]
  );

  const exampleChipsVisible = useMemo(() => {
    if (loading) {
      return false;
    }
    if (streamingOutput && streamingOutput.length > 0) {
      return false;
    }
    return timelineItems.length === 0;
  }, [loading, streamingOutput, timelineItems.length]);

  const [collapsedMessages, setCollapsedMessages] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Set<number>>(new Set());
  const [expandedArgs, setExpandedArgs] = useState<Set<number>>(new Set());
  const [activeStreamCard, setActiveStreamCard] = useState<SessionScreenCard | null>(null);
  const [minimizedStreamIds, setMinimizedStreamIds] = useState<Set<string>>(new Set());
  const [isToolDialogOpen, setIsToolDialogOpen] = useState(false);

  useEffect(() => {
    if (!currentSession?.messages) {
      setCollapsedMessages({});
      return;
    }
    setCollapsedMessages(prev => {
      const next: Record<string, boolean> = {};
      currentSession.messages.forEach((message, idx) => {
        if (message.role === 'system') {
          return;
        }
        const timestamp =
          message.timestamp instanceof Date
            ? message.timestamp.toISOString()
            : String(message.timestamp);
        const key = `${timestamp}-${idx}`;
        const isAssistant = message.role === 'assistant';
        const { text: displayContent } =
          typeof message.content === 'string'
            ? stripPrependedSystemPrompt(message.content)
            : { text: '' };
        let shouldCollapse = isAssistant && displayContent.length > 400;
        if (latestAssistantMessage && message === latestAssistantMessage) {
          shouldCollapse = false;
        }
        if (!shouldCollapse) {
          next[key] = false;
        } else if (Object.prototype.hasOwnProperty.call(prev, key)) {
          next[key] = prev[key];
        } else {
          next[key] = true;
        }
      });
      return next;
    });
  }, [currentSession?.messages, latestAssistantMessage]);

  useEffect(() => {
    const isPublic = layout === 'public';
    if (!isPublic || typeof window === 'undefined') {
      setExampleCarouselVariant('default');
      setIsPublicCompactViewport(false);
      return;
    }

    const updateVariant = () => {
      const compact = window.innerHeight <= 780 || window.innerWidth <= 720;
      setExampleCarouselVariant(compact ? 'compact' : 'default');
      setIsPublicCompactViewport(window.innerWidth <= 1024);
    };

    updateVariant();
    window.addEventListener('resize', updateVariant);
    return () => window.removeEventListener('resize', updateVariant);
  }, [layout]);

  const formatTimestamp = useCallback((date: Date | string) => DEFAULT_FORMAT_TIMESTAMP(date), []);

  // Rotate through example phrases every 3 seconds
  const validExamplePhrases = useMemo(
    () => examplePhrases.filter(item => item && item.trim().length > 0),
    [examplePhrases]
  );
  const currentExamplePhrase = useIntervalRotation(validExamplePhrases, 3000);

  const placeholder = useMemo(() => {
    if (messagePlaceholder) {
      return messagePlaceholder;
    }
    if (currentExamplePhrase) {
      return `Try asking "${currentExamplePhrase.trim()}"`;
    }
    return 'Ask a follow-up question…';
  }, [currentExamplePhrase, messagePlaceholder]);

  const providerLabel = useMemo(() => {
    const raw = currentSession?.metadata?.provider || provider;
    if (!raw) return null;
    const normalized = raw.toLowerCase();
    return PROVIDER_LABELS[normalized] ?? raw;
  }, [currentSession?.metadata?.provider, provider]);

  const modelLabel = useMemo(() => {
    const raw = currentSession?.metadata?.model;
    if (!raw) return null;
    return raw;
  }, [currentSession?.metadata?.model]);

  const toolNames = useMemo(
    () => collectToolNames(currentSession?.toolExecutions),
    [currentSession?.toolExecutions]
  );

  const resolvedAgentName = useMemo(
    () => agent?.name ?? currentSession?.agentName ?? agentId,
    [agent?.name, currentSession?.agentName, agentId]
  );

  const resolvedAgentDescription = useMemo(() => {
    const first =
      typeof agent?.shortDescription === 'string' && agent.shortDescription.trim()
        ? agent.shortDescription.trim()
        : null;
    if (first) return first;
    const fallback =
      typeof agent?.description === 'string' && agent.description.trim()
        ? agent.description.trim()
        : null;
    return fallback;
  }, [agent?.description, agent?.shortDescription]);

  const sessionForTimeline = useMemo(
    () =>
      currentSession ??
      createPlaceholderSession({
        agentId,
        agentName: resolvedAgentName,
        provider,
      }),
    [agentId, currentSession, provider, resolvedAgentName]
  );

  const agentVersion = useMemo(() => {
    if (agent?.version != null) return agent.version;
    if (typeof currentSession?.metadata?.agentVersion === 'number') {
      return currentSession.metadata.agentVersion;
    }
    return null;
  }, [agent?.version, currentSession?.metadata?.agentVersion]);

  const metadataTooltip = useMemo(() => {
    const segments: string[] = [];
    if (providerLabel) {
      segments.push(`Provider: ${providerLabel}`);
    }
    if (modelLabel) {
      segments.push(`Model: ${modelLabel}`);
    }
    if (typeof agentVersion === 'number') {
      segments.push(`Version: v${agentVersion}`);
    }
    if (toolNames.length > 0) {
      segments.push(`Tools:\n${toolNames.map(name => `• ${name}`).join('\n')}`);
    }
    return segments.length > 0 ? segments.join('\n\n') : null;
  }, [agentVersion, modelLabel, providerLabel, toolNames]);

  const latestFollowUp = useMemo(() => {
    let latest: { suggestions: string[]; timestamp: number } | null = null;

    for (const item of timelineItems) {
      if (item.type !== 'message') {
        continue;
      }
      if (!item.data || item.data.role !== 'assistant') {
        continue;
      }
      const tools = Array.isArray(item.data.tools)
        ? (item.data.tools as ToolExecutionRecord[])
        : [];
      for (const tool of tools) {
        if (!tool) {
          continue;
        }
        const collected = collectFollowUpSuggestions(tool);
        if (!collected) {
          continue;
        }
        const baseTimestamp =
          collected.timestamp ??
          toTimestamp(tool.timestamp) ??
          toTimestamp(item.timestamp) ??
          0;
        if (!latest || baseTimestamp > latest.timestamp) {
          latest = {
            suggestions: collected.suggestions,
            timestamp: baseTimestamp,
          };
        }
      }
    }

    if (!latest) {
      return null;
    }

    const latestTimestamp = latest.timestamp;
    const userMessages = sessionForTimeline?.messages ?? [];
    const userResponded = userMessages.some(message => {
      if (message.role !== 'user') {
        return false;
      }
      const messageTimestamp = toTimestamp(message.timestamp);
      return messageTimestamp !== null && messageTimestamp > latestTimestamp;
    });

    if (userResponded) {
      return null;
    }

    return latest;
  }, [sessionForTimeline, timelineItems]);

  const followUpSuggestions = latestFollowUp?.suggestions ?? [];

  const handleFollowUpSuggestionClick = useCallback(
    (suggestion: string) => {
      if (typeof suggestion !== 'string') {
        return;
      }
      setMessage(suggestion);
    },
    [setMessage]
  );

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

  const exportPayload = useMemo(() => {
    if (!currentSession) {
      return null;
    }

    const sanitizedMessages =
      currentSession.messages?.filter(message => message.role !== 'system') ?? [];

    const exportSession: SessionConversation = {
      ...currentSession,
      messages: sanitizedMessages,
    };

    return {
      exportedAt: new Date().toISOString(),
      provider: providerLabel ?? provider,
      model: modelLabel ?? currentSession.metadata?.model ?? 'default',
      session: exportSession,
    };
  }, [currentSession, providerLabel, provider, modelLabel]);

  const exportJson = useMemo(
    () => (exportPayload ? JSON.stringify(exportPayload, null, 2) : null),
    [exportPayload]
  );

  const handleDownloadExport = useCallback(() => {
    if (!exportJson || !currentSession) {
      return;
    }
    try {
      const blob = new Blob([exportJson], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `session-${currentSession.id}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('❌ Failed to download session export:', error);
      setCopyStatus('error');
      setTimeout(() => setCopyStatus('idle'), 2000);
    }
  }, [exportJson, currentSession]);

  const handleCopyExport = useCallback(async () => {
    if (!exportJson) {
      return;
    }
    try {
      await navigator.clipboard.writeText(exportJson);
      setCopyStatus('copied');
      setTimeout(() => setCopyStatus('idle'), 2000);
    } catch (error) {
      console.error('❌ Failed to copy export JSON:', error);
      setCopyStatus('error');
      setTimeout(() => setCopyStatus('idle'), 2000);
    }
  }, [exportJson]);

  const handleToggleMessageCollapsed = useCallback((key: string) => {
    setCollapsedMessages(prev => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleToggleToolExpanded = useCallback((index: number) => {
    setExpandedTools(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  }, []);

  const handleToggleArgsExpanded = useCallback((index: number) => {
    setExpandedArgs(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  }, []);

  const handleSend = useCallback(async () => {
    if (!canSend) {
      return;
    }
    await handleSendMessage();
  }, [canSend, handleSendMessage]);

  const handleAttachmentClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileSelect = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) {
      return;
    }
    const file = files[0];
    console.log('📎 Selected file (attachment stub):', file.name, file.type, file.size);
    event.target.value = '';
  }, []);

  const handleMicrophoneClick = useCallback(async () => {
    if (recordingState === 'idle') {
      try {
        await startRecording();
      } catch (error) {
        console.error('❌ Failed to start recording:', error);
        alert(`Failed to start recording: ${error}`);
      }
      return;
    }

    if (recordingState === 'recording') {
      try {
        const audioBlob = await stopRecording();
        if (!audioBlob) {
          alert('No audio recorded');
          setIdle();
          return;
        }
        setProcessing();
        const formData = new FormData();
        formData.append('audio', audioBlob, 'recording.webm');
        const result = await api.call<{
          success: boolean;
          transcription?: { text: string };
          error?: string;
        }>({
          method: 'POST',
          path: '/sessions/speech-to-text',
          body: formData,
          isFormData: true,
        });
        if (result.success && result.transcription) {
          const transcribedText = result.transcription.text;
          setMessage(prev => {
            const trimmed = prev.trim();
            return trimmed ? `${trimmed} ${transcribedText}` : transcribedText;
          });
        } else {
          alert(`Transcription failed: ${result.error || 'Unknown error'}`);
        }
      } catch (error) {
        console.error('❌ Failed to process recording:', error);
        alert(`Failed to process recording: ${error}`);
      } finally {
        setIdle();
      }
    }
  }, [recordingState, startRecording, stopRecording, setProcessing, setIdle, setMessage]);

  useEffect(() => {
    if (!isOpen) {
      setExportDialogOpen(false);
      setCopyStatus('idle');
    }
  }, [isOpen]);

  const streamCards = useMemo(() => {
    const focusKeys = [
      'focus',
      'shouldFocus',
      'forceFocus',
      'focusBrowser',
      'browserFocus',
      'focused',
      'force',
    ];

    const hasFocusFlag = (card: SessionScreenCard): boolean => {
      const candidates = [card.media?.metadata, card.thumbnail?.metadata];
      for (const meta of candidates) {
        if (!meta || typeof meta !== 'object') {
          continue;
        }
        const record = meta as Record<string, unknown>;
        for (const key of focusKeys) {
          const value = record[key];
          if (value === true) {
            return true;
          }
          if (typeof value === 'string' && value.toLowerCase() === 'true') {
            return true;
          }
        }
      }
      return false;
    };

    const toPriority = (card: SessionScreenCard): number => {
      if (card.kind === 'browser') {
        return hasFocusFlag(card) ? -1 : 2;
      }
      if (card.kind === 'terminal') {
        return 0;
      }
      if (card.kind === 'desktop') {
        return 1;
      }
      return 3;
    };

    return liveStreams
      .map(mapLiveStreamEntryToScreenCard)
      .filter((card): card is SessionScreenCard => Boolean(card))
      .map(card => ({
        card,
        priority: toPriority(card),
        lastUpdated:
          typeof card.lastUpdatedAt === 'number'
            ? card.lastUpdatedAt
            : card.timestamp instanceof Date
              ? card.timestamp.getTime()
              : Date.now(),
      }))
      .sort((a, b) => {
        if (a.priority !== b.priority) {
          return a.priority - b.priority;
        }
        return b.lastUpdated - a.lastUpdated;
      })
      .map(item => item.card);
  }, [liveStreams]);
  const expandedStreamId = useMemo(() => {
    if (!activeStreamCard) {
      return null;
    }
    return activeStreamCard.streamId ?? activeStreamCard.id;
  }, [activeStreamCard]);

  const visibleStreamCards = useMemo(
    () =>
      streamCards.filter(card => {
        const streamId = card.streamId || card.id;
        if (expandedStreamId && streamId === expandedStreamId) {
          return false;
        }
        return !minimizedStreamIds.has(streamId);
      }),
    [streamCards, minimizedStreamIds, expandedStreamId]
  );

  const minimizedStreamCards = useMemo(
    () =>
      streamCards.filter(card => {
        const streamId = card.streamId || card.id;
        return minimizedStreamIds.has(streamId);
      }),
    [streamCards, minimizedStreamIds]
  );

  const dockStreamsAvailable = visibleStreamCards.length > 0;
  const hasLiveStreams = streamCards.length > 0;
  const hasMinimizedStreams = minimizedStreamCards.length > 0;

  const showTopLiveStreamDock = isPublicLayout && dockStreamsAvailable;
  const showDesktopFloatingDock = isDesktopLayout && dockStreamsAvailable;

  const sendDisabled = !canSend;

  const handleOpenLiveStream = useCallback((card: SessionScreenCard) => {
    const streamId = card.streamId || card.id;
    setActiveStreamCard(card);
    setMinimizedStreamIds(prev => {
      if (!prev.has(streamId)) {
        return prev;
      }
      const next = new Set(prev);
      next.delete(streamId);
      return next;
    });
  }, []);

  const handleCloseLiveStream = useCallback(() => {
    setActiveStreamCard(null);
  }, []);

  const handleMinimizeStream = useCallback((streamId: string) => {
    setActiveStreamCard(prev => {
      if (!prev) {
        return prev;
      }
      const prevStreamId = prev.streamId ?? prev.id;
      return prevStreamId === streamId ? null : prev;
    });
    setMinimizedStreamIds(prev => {
      if (!prev.has(streamId)) {
        return prev;
      }
      const next = new Set(prev);
      next.delete(streamId);
      return next;
    });
  }, []);

  const handleCloseStream = useCallback((streamId: string) => {
    setActiveStreamCard(prev => {
      if (!prev) {
        return prev;
      }
      const prevStreamId = prev.streamId ?? prev.id;
      return prevStreamId === streamId ? null : prev;
    });
    setMinimizedStreamIds(prev => {
      if (prev.has(streamId)) {
        return prev;
      }
      const next = new Set(prev);
      next.add(streamId);
      return next;
    });
  }, []);

  const handleRestoreStream = useCallback((streamId: string) => {
    setMinimizedStreamIds(prev => {
      const next = new Set(prev);
      next.delete(streamId);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!activeStreamCard) {
      return;
    }
    const updated = liveStreams.find(stream => stream.streamId === activeStreamCard.streamId);
    if (!updated) {
      // Keep the activeStreamCard even when stream ends - shows final state
      // Don't clear it automatically - let user close it manually
      return;
    }
    const updatedCard = mapLiveStreamEntryToScreenCard(updated);
    if (!updatedCard) {
      // Keep the activeStreamCard even if mapping fails
      return;
    }
    if (activeStreamCard.lastUpdatedAt !== updatedCard.lastUpdatedAt) {
      setActiveStreamCard(updatedCard);
    }
  }, [activeStreamCard, liveStreams]);

  const formatRelativeStreamTime = useCallback((value: number | Date) => {
    const date = typeof value === 'number' ? new Date(value) : value;
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    const diffMs = Date.now() - date.getTime();
    if (diffMs < 45_000) {
      return 'just now';
    }
    if (diffMs < 3_600_000) {
      const minutes = Math.round(diffMs / 60_000);
      return `${minutes}m ago`;
    }
    if (diffMs < 86_400_000) {
      const hours = Math.round(diffMs / 3_600_000);
      return `${hours}h ago`;
    }
    const days = Math.round(diffMs / 86_400_000);
    return `${days}d ago`;
  }, []);

  const onExamplePhraseSelect = useCallback(
    (phrase: string) => {
      handleExamplePhraseClick(phrase);
    },
    [handleExamplePhraseClick]
  );

  const handleAgentClick = useCallback(() => {
    setCurrentView('agents');
    if (agent?.id) {
      window.dispatchEvent(
        new CustomEvent('session-dialog:navigate-agent', { detail: { agentId: agent.id } })
      );
    }
  }, [agent?.id]); // setCurrentView is stable from Zustand and doesn't need to be in deps

  const mainPanelBaseClasses = 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden';
  const mainPanelDecoratedClasses =
    useOverlayChrome || isPublicLayout
      ? 'border border-slate-700/60 bg-slate-950/90 shadow-[0_35px_120px_rgba(14,84,143,0.45)]'
      : 'bg-slate-950/90 shadow-[0_40px_120px_rgba(15,23,42,0.45)]';
  const mainPanelClassName = `${mainPanelBaseClasses} ${mainPanelDecoratedClasses}`.trim();
  const mainPanelStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!isDesktopLayout) {
      return undefined;
    }
    return {
      height: 'calc(100vh - 110px)',
      maxHeight: 'calc(100vh - 110px)',
      minHeight: '740px',
    };
  }, [isDesktopLayout]);

  const isPublicChatMode = typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__;

  const shouldReserveSideSpace = showDesktopFloatingDock;
  const liveStreamWindowMode = useMemo<'modal' | 'floating'>(() => {
    if (activeStreamCard) {
      return 'modal';
    }
    if (isDesktopLayout) {
      return 'floating';
    }
    if (isPublicLayout) {
      return isPublicCompactViewport ? 'modal' : 'floating';
    }
    return 'modal';
  }, [activeStreamCard, isDesktopLayout, isPublicLayout, isPublicCompactViewport]);

  const publicTopDock =
    showInlineLiveStreamDock && showTopLiveStreamDock && !isToolDialogOpen ? (
      <div className="px-1 pt-3 sm:px-3 sm:pt-4">
        <LiveStreamDock
          streams={visibleStreamCards}
          placement="top"
          onOpenStream={handleOpenLiveStream}
          onMinimizeStream={handleMinimizeStream}
          onCloseStream={handleCloseStream}
          className="w-full"
        />
      </div>
    ) : null;

  const mainPanel = (
    <div className={`${mainPanelClassName} relative`} style={mainPanelStyle}>
      {isPublicLayout ? publicTopDock : null}
      <SessionDialogHeader
        agent={agent}
        agentId={agentId}
        allowSessionActions={allowSessionActions}
        publishLoading={publishLoading}
        onPublish={handlePublish}
        onAgentClick={allowAgentNavigation ? handleAgentClick : undefined}
        onDownload={exportJson && !isPublicChatMode ? () => setExportDialogOpen(true) : undefined}
        canDownload={Boolean(exportJson)}
        metadataTooltip={metadataTooltip}
        variant={headerVariant}
      />

      {isPublicLayout && errorBanner ? (
        <div className="px-3 pt-3 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100 shadow-sm">
            <div className="flex-1 text-left">{errorBanner}</div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void reconnectSession()}
                className="inline-flex items-center gap-2 rounded-lg border border-amber-300/60 bg-transparent px-3 py-1.5 text-xs font-semibold text-amber-50 transition hover:bg-amber-400/20"
              >
                Reconnect
              </button>
              <button
                type="button"
                onClick={() => clearErrorBanner()}
                className="inline-flex items-center justify-center rounded-full border border-transparent bg-transparent px-2 py-1 text-xs text-amber-100/70 hover:text-amber-50"
                aria-label="Dismiss reconnect banner"
              >
                ✕
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="flex flex-1 flex-col">
        <div className="flex flex-1 min-w-0">
          <div className="flex flex-1 min-w-0 flex-col">
            <div className="flex-1 min-h-[360px] px-1 pb-5 pt-3 sm:px-3 sm:pb-6">
              <div className="flex h-full min-h-0 flex-col gap-3">
                <div className="flex-1 overflow-y-auto">
                  <SessionViewerTimeline
                    items={timelineItems}
                    session={sessionForTimeline}
                    latestAssistantMessage={latestAssistantMessage}
                    collapsedMessages={collapsedMessages}
                    onToggleMessageCollapsed={handleToggleMessageCollapsed}
                    expandedTools={expandedTools}
                    expandedArgs={expandedArgs}
                    onToggleToolExpanded={handleToggleToolExpanded}
                    onToggleArgsExpanded={handleToggleArgsExpanded}
                    pendingToolApproval={pendingToolApproval}
                    onApproveTool={toolId => handleApproveTool(toolId)}
                    onRejectTool={toolId => handleRejectTool(toolId)}
                    approvingToolId={approvingToolId}
                    formatTimestamp={formatTimestamp}
                    isStreaming={loading}
                    agentName={resolvedAgentName}
                    agentShortDescription={resolvedAgentDescription}
                    examplePhrases={examplePhrases}
                    onExamplePhraseSelect={onExamplePhraseSelect}
                    showExampleChipsInEmptyState={exampleChipsVisible}
                    onToolDialogToggle={setIsToolDialogOpen}
                    exampleCarouselVariant={exampleCarouselVariant}
                  />
                </div>

                {loading && !pendingToolApproval ? (
                  <ThinkingStatusBanner
                    agentName={resolvedAgentName ?? sessionForTimeline.agentName}
                  />
                ) : null}

                {followUpSuggestions.length > 0 ? (
                  <div className="-mt-1 flex flex-shrink-0 overflow-x-auto px-1 pb-1 sm:px-3">
                    <div className="flex flex-nowrap items-center gap-2 py-1">
                      <span className="shrink-0 text-[0.7rem] font-semibold uppercase tracking-wide text-sky-200/80">
                        Suggested Next Steps
                      </span>
                      {followUpSuggestions.map((suggestion, index) => (
                        <button
                          key={`${suggestion}-${index}`}
                          type="button"
                          onClick={() => handleFollowUpSuggestionClick(suggestion)}
                          className="shrink-0 rounded-full border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-100 transition-colors hover:border-sky-400/70 hover:bg-sky-500/20"
                        >
                          {suggestion}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {hasMinimizedStreams && !isToolDialogOpen ? (
                  <div className="-mt-1 flex flex-shrink-0 overflow-x-auto px-1 pb-1 sm:px-3">
                    <div className="flex flex-nowrap items-center gap-2 flex-shrink-0">
                      {minimizedStreamCards.map(card => {
                        const streamId = card.streamId || card.id;
                        const isTerminal =
                          card.kind === 'terminal' || card.id.includes(':terminal');
                        const streamLabel = isTerminal ? 'Terminal' : 'Browser';
                        const StreamIcon = isTerminal ? TerminalIcon : Monitor;
                        return (
                          <button
                            key={streamId}
                            type="button"
                            onClick={() => handleRestoreStream(streamId)}
                            className="inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-sky-500/60 hover:bg-slate-700/80 hover:text-sky-200"
                          >
                            <StreamIcon className="h-3 w-3" />
                            View {streamLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>

            <SessionFollowUpPanel
              providerOptions={[]}
              currentProvider={undefined}
              onProviderChange={undefined}
              isSending={loading}
              isStreaming={loading}
              showUnsafeWarning={false}
              followUpMessage={message}
              placeholder={placeholder}
              onMessageChange={setMessage}
              fileInputRef={fileInputRef}
              onFileSelect={handleFileSelect}
              onAttachmentClick={handleAttachmentClick}
              onAbort={loading ? abortStreaming : undefined}
              onMicrophoneClick={handleMicrophoneClick}
              recordingState={recordingState}
              onSendClick={() => void handleSend()}
              followUpDisabled={sendDisabled}
              layout={inlineMode ? 'inline' : 'default'}
            />
          </div>
        </div>
      </div>
    </div>
  );

  const dialogContentClassName = shouldReserveSideSpace
    ? 'relative w-full min-h-0 min-w-0 overflow-visible lg:pr-[420px]'
    : 'relative w-full min-h-0 min-w-0 overflow-visible';

  const dialogContent = <div className={dialogContentClassName}>{mainPanel}</div>;

  if (!isOpen) {
    return null;
  }

  const publishDialog = (
    <SessionPublishDialog
      isOpen={publishDialogOpen}
      agent={publishAgentConfig}
      onClose={() => setPublishDialogOpen(false)}
    />
  );

  const exportDialog = (
    <SessionViewerExportDialog
      isOpen={exportDialogOpen}
      onClose={() => {
        setExportDialogOpen(false);
        setCopyStatus('idle');
      }}
      exportJson={exportJson}
      copyStatus={copyStatus}
      onDownload={handleDownloadExport}
      onCopy={handleCopyExport}
    />
  );

  if (isPublicLayout) {
    return (
      <>
        {dialogContent}
        {publishDialog}
        {exportDialog}
      </>
    );
  }

  return (
    <>
      <Dialog
        isOpen={isOpen}
        onClose={resetAndClose}
        maxWidth="6xl"
        showCloseButton
        headerContent={null}
        zIndex={99999}
        variant="default"
        contentClassName="p-0"
        overlayPaddingClassName="px-2 sm:px-4 py-4"
        className={showDesktopFloatingDock ? 'lg:mr-[420px]' : ''}
      >
        {mainPanel}
      </Dialog>

      {showDesktopFloatingDock &&
        !isToolDialogOpen &&
        ReactDOM.createPortal(
          <>
            <div className="pointer-events-none fixed bottom-4 left-0 right-0 z-[100000] flex justify-center px-4 lg:hidden">
              <div className="pointer-events-auto w-full max-w-5xl">
                <LiveStreamDock
                  streams={visibleStreamCards}
                  placement="bottom"
                  onOpenStream={handleOpenLiveStream}
                  onMinimizeStream={handleMinimizeStream}
                  onCloseStream={handleCloseStream}
                  className="w-full"
                  forceVisible
                />
              </div>
            </div>

            <div className="pointer-events-none fixed right-6 top-[96px] bottom-[14px] z-[100000] hidden lg:flex">
              <div className="pointer-events-auto flex h-full">
                <LiveStreamDock
                  streams={visibleStreamCards}
                  placement="side"
                  onOpenStream={handleOpenLiveStream}
                  onMinimizeStream={handleMinimizeStream}
                  onCloseStream={handleCloseStream}
                  className="w-[360px]"
                  stickyClassName="top-0 max-h-full pr-0"
                  forceVisible
                />
              </div>
            </div>
          </>,
          document.body
        )}

      {publishDialog}
      {exportDialog}
      {activeStreamCard && !isToolDialogOpen ? (
        <SessionViewerLiveStreamWindow
          stream={activeStreamCard}
          onDismiss={handleCloseLiveStream}
          onMinimize={handleMinimizeStream}
          onClose={handleCloseStream}
          formatRelativeTime={formatRelativeStreamTime}
          mode={liveStreamWindowMode}
        />
      ) : null}
    </>
  );
}

export default SessionDialog;
export type { SessionDialogProps } from './types';
