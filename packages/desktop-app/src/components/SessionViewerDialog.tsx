import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import ReactDOM from 'react-dom';

import {
  AgentConfig,
  SessionConversation,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Maximize2,
  MessageCircle,
  Mic,
  Paperclip,
  Send,
  Sparkles,
  Square,
  Wrench,
  X,
} from 'lucide-react';

import api from '../hooks/api';
import { useAudioRecorder } from '../hooks/useAudioRecorder';
import { useAgentStore } from '../stores/agentStore';
import { DelegationRecord } from '../stores/delegationStore';
import { usePageStore } from '../stores/pageStore';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import { MCPTool } from '../types/toolTypes';
import { getAssetPath } from '../utils/assets';
import { dedupeToolExecutions } from '../utils/toolExecutionUtils';
import { Dialog } from './Dialog';
import { EnhancementSummaryCard } from './EnhancementSummaryCard';
import { GradientButton } from './GradientButton';
import { BuilderHighlight, LiveTestPanel } from './LiveTestPanel';
import MarkdownRenderer from './MarkdownRenderer';
import {
  SessionScreenCard,
  SessionScreenMedia,
  ToolActivityPanel,
  normalizeExecutionToScreen,
} from './ToolActivityPanel';

const BUILDER_ACTION_KEYWORDS = ['create_tool', 'update_tool', 'create_agent', 'update_agent'];

type LiveStreamKind = 'browser' | 'terminal' | 'builder-tool' | 'builder-agent' | 'other';
type LiveStreamStatus = 'running' | 'pending' | 'done' | 'error' | 'proposed';

interface LiveStreamDescriptor {
  id: string;
  title?: string | null;
  kind?: LiveStreamKind;
  status?: LiveStreamStatus;
  description?: string | null;
  media?: SessionScreenMedia | null;
  lastUpdated?: number;
}

const formatLiveRelativeTime = (value: number | Date): string => {
  const timestamp = value instanceof Date ? value.getTime() : value;
  if (!Number.isFinite(timestamp)) {
    return '';
  }
  const diffMs = Date.now() - timestamp;
  if (diffMs < 1000) {
    return 'just now';
  }
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
};

interface LiveStreamPreviewProps {
  stream: SessionScreenCard;
  onOpen?: (streamId?: string) => void;
  onClose?: (streamId?: string) => void;
}

function LiveStreamPreview({ stream, onOpen, onClose }: LiveStreamPreviewProps) {
  const isVideo = stream.media?.kind === 'video';
  const streamKey = stream.streamId ?? stream.id.replace(/^live:/, '');
  const mediaKey = stream.lastUpdatedAt ?? stream.timestamp.getTime();
  const isInteractive = typeof onOpen === 'function';
  const handleOpen = () => {
    if (!isInteractive) {
      return;
    }
    onOpen?.(streamKey);
  };
  const handleClose = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onClose?.(streamKey);
  };
  const label = stream.title || 'Browser';
  const lastUpdatedLabel =
    typeof stream.lastUpdatedAt === 'number'
      ? `Updated ${formatLiveRelativeTime(stream.lastUpdatedAt)}`
      : null;
  const isEnded = stream.status && stream.status !== 'running';
  const statusLabel = isEnded ? 'Ended' : 'Live';

  const statusClasses = isEnded
    ? 'bg-amber-500/25 text-amber-100'
    : 'bg-emerald-500/25 text-emerald-100';
  const openLabel = isEnded ? 'View Stream' : 'Open Stream';

  return (
    <div className="relative overflow-hidden rounded-2xl border border-slate-700 bg-slate-900/85 shadow-xl">
      {onClose ? (
        <button
          type="button"
          aria-label="Close live stream"
          onClick={handleClose}
          className="absolute top-3 right-3 z-30 rounded-full border border-slate-600/60 bg-slate-900/80 p-1 text-slate-300 transition hover:bg-slate-800"
        >
          <X size={14} />
        </button>
      ) : null}
      <button
        type="button"
        onClick={handleOpen}
        className={`block w-full focus:outline-none ${
          isInteractive ? 'cursor-pointer' : 'cursor-default'
        }`}
        disabled={!isInteractive}
        aria-label={`Open ${label} stream`}
      >
        <div className="relative">
          <div className="absolute top-3 left-3 z-20 flex items-center gap-2">
            <span className="rounded-full bg-slate-900/70 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-100 shadow-[0_0_12px_rgba(15,23,42,0.85)]">
              {label}
            </span>
            <span
              className={`flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-semibold uppercase tracking-wide shadow-[0_0_12px_rgba(15,23,42,0.85)] ${statusClasses}`}
            >
              {!isEnded ? <span className="h-2 w-2 rounded-full bg-emerald-200" /> : null}
              {statusLabel}
            </span>
          </div>
          {isVideo ? (
            <video
              key={mediaKey}
              className="w-full rounded-2xl border border-slate-800/70 bg-black object-contain"
              src={stream.media?.src}
              autoPlay
              muted
              loop
              playsInline
            >
              <source src={stream.media?.src} type={stream.media?.mimeType} />
              Your browser does not support live video playback.
            </video>
          ) : stream.media?.kind === 'image' ? (
            <img
              key={mediaKey}
              src={stream.media.src}
              alt={stream.media.label ?? label}
              className="w-full rounded-2xl border border-slate-800/70 bg-slate-950 object-contain"
            />
          ) : (
            <div className="flex h-48 w-full items-center justify-center rounded-2xl border border-dashed border-slate-700 bg-slate-950/80 text-sm text-slate-400">
              Live preview unavailable.
            </div>
          )}
          {isInteractive ? (
            <div className="absolute bottom-3 right-3 z-20 rounded-full bg-slate-900/70 px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-200 shadow-[0_0_12px_rgba(15,23,42,0.75)]">
              <span className="inline-flex items-center gap-1">
                <Maximize2 size={11} className="text-slate-300" />
                {openLabel}
              </span>
            </div>
          ) : null}
          {lastUpdatedLabel ? (
            <span className="absolute bottom-3 left-3 z-20 rounded-full bg-slate-900/70 px-2 py-1 text-[10px] font-medium text-slate-400 shadow-[0_0_12px_rgba(15,23,42,0.65)]">
              {lastUpdatedLabel}
            </span>
          ) : null}
        </div>
      </button>
    </div>
  );
}

interface SessionViewerDialogProps {
  isOpen: boolean;
  onClose: () => void;
  session: SessionConversation | null;
  isStreaming?: boolean;
  streamingOutput?: string;
  onAbort?: () => void;
  followUpMessage?: string;
  onFollowUpMessageChange?: (value: string) => void;
  onSendFollowUp?: () => void;
  isSendingFollowUp?: boolean;
  followUpProvider?: 'claude' | 'codex';
  onFollowUpProviderChange?: (provider: 'claude' | 'codex') => void;
  providerOptions?: Array<{ value: 'claude' | 'codex'; label: string }>;
  followUpHelperText?: string;
  viewMode?: 'full' | 'latest';
  examplePhrases?: string[];
  enhancementSummary?: {
    title?: string;
    name: string;
    version?: number | null;
    description?: string | null;
    updatedAt?: string | null;
    recentVersion?: number | null;
    recentUpdateAt?: number | null;
  } | null;
  delegationState?: {
    status: 'running' | 'completed';
    targetAgentName: string;
    targetAgentId?: string;
    delegatedChatId?: string;
    startedAt: Date;
  } | null;
  delegationConnections?: {
    parent: DelegationRecord | null;
    children: DelegationRecord[];
  };
  builderType?: 'agent' | 'tool' | null;
  builderHighlights?: BuilderHighlight[];
  builderSyncing?: boolean;
  onTestTool?: (tool: MCPTool) => void;
  onTestAgent?: (agent: AgentConfig, initialMessage?: string) => void;
  pendingToolApproval?: SessionPausedAction | null;
  onApproveTool?: (toolExecutionId: string) => Promise<void>;
  onRejectTool?: (toolExecutionId: string) => Promise<void>;
  currentSessionId?: string;
  onNavigateToSession?: (sessionId: string, agentId?: string) => void;
  onRequestAgentImprovement?: (options: {
    additionalNotes: string;
    startDirectory: string | null;
  }) => Promise<void> | void;
  defaultImproveStartDirectory?: string | null;
  showImproveAgentButton?: boolean;
  isDefaultAgent?: boolean;
  hideActionButtons?: boolean;
  showUnsafeMessageWarning?: boolean;
  liveStreams?: LiveStreamDescriptor[];
  onOpenStream?: (streamId: string) => void;
  onCloseStream?: (streamId: string) => void;
}

export function SessionViewerDialog({
  isOpen,
  onClose,
  session,
  isStreaming = false,
  streamingOutput = '',
  onAbort,
  followUpMessage = '',
  onFollowUpMessageChange,
  onSendFollowUp,
  isSendingFollowUp = false,
  followUpProvider,
  onFollowUpProviderChange,
  providerOptions,
  followUpHelperText,
  viewMode = 'full',
  examplePhrases = [],
  enhancementSummary = null,
  delegationState = null,
  builderType = null,
  builderHighlights = [],
  builderSyncing = false,
  onTestTool,
  onTestAgent,
  pendingToolApproval = null,
  onApproveTool,
  onRejectTool,
  delegationConnections = { parent: null, children: [] },
  currentSessionId,
  onNavigateToSession,
  onRequestAgentImprovement,
  defaultImproveStartDirectory,
  showImproveAgentButton = true,
  isDefaultAgent = false,
  hideActionButtons = false,
  showUnsafeMessageWarning = false,
  liveStreams = [],
  onOpenStream,
  onCloseStream,
}: SessionViewerDialogProps) {
  const [expandedTools, setExpandedTools] = useState<Set<number>>(new Set());
  const [expandedArgs, setExpandedArgs] = useState<Set<number>>(new Set());
  const [showRawJson, setShowRawJson] = useState<Set<number>>(new Set());
  const [collapsedMessages, setCollapsedMessages] = useState<Record<string, boolean>>({});
  const [isExportDialogOpen, setIsExportDialogOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const [activeScreenId, setActiveScreenId] = useState<string | null>(null);

  // Audio recording
  const { recordingState, startRecording, stopRecording, cancelRecording, setProcessing, setIdle } =
    useAudioRecorder();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const wasAtBottomRef = useRef(true);

  const latestAssistantMessage = useMemo(() => {
    if (!session?.messages) {
      return null;
    }
    for (let i = session.messages.length - 1; i >= 0; i -= 1) {
      if (session.messages[i].role === 'assistant') {
        return session.messages[i];
      }
    }
    return null;
  }, [session?.messages]);

  // Extract system prompt from messages to display at top
  const systemPrompt = useMemo(() => {
    if (!session?.messages) {
      return null;
    }
    const systemMessage = session.messages.find(msg => msg.role === 'system');
    return systemMessage?.content || null;
  }, [session?.messages]);

  const timelineItems = useMemo(() => {
    if (!isOpen || !session) {
      return [] as Array<{ type: 'message' | 'tool'; timestamp: Date; data: any }>;
    }

    const items: Array<{ type: 'message' | 'tool'; timestamp: Date; data: any }> = [];

    if (session.messages) {
      session.messages.forEach(message => {
        // Skip system messages - they're displayed separately at the top
        if (message.role !== 'system') {
          items.push({ type: 'message', timestamp: new Date(message.timestamp), data: message });
        }
      });
    }

    if (session.toolExecutions) {
      const dedupedExecutions = dedupeToolExecutions(
        session.toolExecutions,
        session.metadata?.provider
      );
      dedupedExecutions.forEach(execution => {
        items.push({ type: 'tool', timestamp: new Date(execution.timestamp), data: execution });
      });
    }

    items.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
    return items;
  }, [isOpen, session]);

  const filteredTimeline = timelineItems;

  const lastTimelineEntry =
    timelineItems.length > 0 ? timelineItems[timelineItems.length - 1] : null;

  const lastAssistantMessageIsBuilderProposal = useMemo(() => {
    if (!lastTimelineEntry || lastTimelineEntry.type !== 'message') {
      return false;
    }
    const message = lastTimelineEntry.data;
    if (!message || message.role !== 'assistant') {
      return false;
    }
    const rawContent = typeof message.content === 'string' ? message.content : '';
    const normalized = rawContent.toLowerCase();
    return BUILDER_ACTION_KEYWORDS.some(keyword => normalized.includes(keyword));
  }, [lastTimelineEntry]);

  const pendingBuilderProposal = useMemo(() => {
    if (!pendingToolApproval) {
      return false;
    }
    const toolName = (
      pendingToolApproval.tool.resolvedId ||
      pendingToolApproval.tool.name ||
      ''
    ).toLowerCase();
    return BUILDER_ACTION_KEYWORDS.some(keyword => toolName.includes(keyword));
  }, [pendingToolApproval]);

  const hasDelegationConnections = Boolean(
    delegationConnections &&
      (delegationConnections.parent ||
        (delegationConnections.children && delegationConnections.children.length > 0))
  );

  const hasBuilderHighlights = builderHighlights && builderHighlights.length > 0;

  const shouldShowLiveTestPanel = Boolean(
    (builderType &&
      (pendingBuilderProposal || lastAssistantMessageIsBuilderProposal || hasBuilderHighlights)) ||
      hasDelegationConnections
  );

  // Track whether the user is near the bottom so we can resume auto-scroll when new content arrives
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      wasAtBottomRef.current = true;
      return undefined;
    }

    const handleScroll = () => {
      const distanceFromBottom =
        container.scrollHeight - container.scrollTop - container.clientHeight;
      wasAtBottomRef.current = distanceFromBottom <= 48;
    };

    container.addEventListener('scroll', handleScroll);
    // Initialize tracking state when dialog opens
    handleScroll();

    return () => {
      container.removeEventListener('scroll', handleScroll);
      wasAtBottomRef.current = true;
    };
  }, [isOpen]);

  // Scroll to bottom once when the dialog opens
  useEffect(() => {
    if (!isOpen || !scrollContainerRef.current) {
      return;
    }

    const rafId = requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      if (!container) {
        return;
      }
      container.scrollTop = container.scrollHeight - container.clientHeight;
      wasAtBottomRef.current = true;
    });

    return () => cancelAnimationFrame(rafId);
  }, [isOpen]);

  // Auto-scroll when new content arrives and the user stays near the bottom
  useEffect(() => {
    if (!isOpen || !scrollContainerRef.current) {
      return undefined;
    }

    if (!wasAtBottomRef.current) {
      return undefined;
    }

    const rafId = requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      if (!container || !wasAtBottomRef.current) {
        return;
      }

      container.scrollTop = container.scrollHeight - container.clientHeight;
      wasAtBottomRef.current = true;
    });

    return () => cancelAnimationFrame(rafId);
  }, [isOpen, isStreaming, filteredTimeline.length, streamingOutput]);

  useEffect(() => {
    if (!session?.messages) {
      setCollapsedMessages({});
      return;
    }

    setCollapsedMessages(prev => {
      const next: Record<string, boolean> = {};
      session.messages.forEach((message, idx) => {
        const timestamp =
          message.timestamp instanceof Date
            ? message.timestamp.toISOString()
            : String(message.timestamp);
        const key = `${timestamp}-${idx}`;
        const isAssistant = message.role === 'assistant';
        const content = typeof message.content === 'string' ? message.content : '';
        let shouldCollapseAssistant = isAssistant && content.length > 400;

        if (isAssistant && message === latestAssistantMessage) {
          shouldCollapseAssistant = false;
        }

        const shouldCollapse = shouldCollapseAssistant;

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
  }, [session?.messages]);

  const toggleMessageCollapsed = useCallback((key: string) => {
    setCollapsedMessages(prev => ({
      ...prev,
      [key]: !prev[key],
    }));
  }, []);

  const formatTimestamp = (date: Date) => {
    return new Date(date).toLocaleString();
  };

  const followUpProviderOptions = providerOptions ?? [
    { value: 'claude' as const, label: 'Claude' },
    { value: 'codex' as const, label: 'Codex' },
  ];

  const sessionId = session?.id ?? null;
  const streamingEntry = useSessionStreamingStore(
    useCallback(state => (sessionId ? state.activeSessions[sessionId] : undefined), [sessionId])
  );
  const storeLiveStream = useSessionStreamingStore(
    useCallback(state => (sessionId ? state.liveStreams[sessionId] : undefined), [sessionId])
  );
  const clearLiveStream = useSessionStreamingStore(state => state.clearLiveStream);

  const storeHasStream = Boolean(streamingEntry?.streamId);
  const storePending = Boolean(
    streamingEntry?.hasPendingApproval || streamingEntry?.pausedAction?.status === 'pending'
  );

  const followUpDisabled = Boolean(
    isSendingFollowUp || isStreaming || storeHasStream || storePending || !followUpMessage.trim()
  );

  const [liveStreamModalId, setLiveStreamModalId] = useState<string | null>(null);
  const [isLiveStreamModalOpen, setIsLiveStreamModalOpen] = useState(false);

  const handleSendClick = useCallback(() => {
    if (followUpDisabled || !onSendFollowUp) {
      return;
    }
    onSendFollowUp();
  }, [followUpDisabled, onSendFollowUp]);

  // Handle microphone button click
  const handleMicrophoneClick = useCallback(async () => {
    console.log('🎤 Microphone clicked, current state:', recordingState);

    if (recordingState === 'idle') {
      // Start recording
      try {
        console.log('🎤 Starting recording...');
        await startRecording();
        console.log('🎤 Recording started successfully');
      } catch (error) {
        console.error('❌ Failed to start recording:', error);
        alert(`Failed to start recording: ${error}`);
      }
    } else if (recordingState === 'recording') {
      // Stop recording and transcribe
      try {
        console.log('🎤 Stopping recording...');
        const audioBlob = await stopRecording();
        console.log('🎤 Recording stopped, blob size:', audioBlob?.size);

        if (!audioBlob) {
          console.error('❌ No audio blob received');
          alert('No audio recorded');
          return;
        }

        console.log('🎤 Uploading to speech-to-text API...');
        setProcessing(); // Set processing state when starting transcription

        // Upload to speech-to-text API
        const formData = new FormData();
        formData.append('audio', audioBlob, 'recording.webm');

        const result = await api.call<{
          success: boolean;
          transcription?: { text: string; language?: string };
          error?: string;
        }>({
          method: 'POST',
          path: '/sessions/speech-to-text',
          body: formData,
          isFormData: true,
        });

        console.log('🎤 API response:', result);

        if (result.success && result.transcription) {
          // Insert transcribed text into textarea
          const transcribedText = result.transcription.text;
          console.log('✅ Transcription successful:', transcribedText);
          if (onFollowUpMessageChange) {
            const currentText = followUpMessage.trim();
            const newText = currentText ? `${currentText} ${transcribedText}` : transcribedText;
            onFollowUpMessageChange(newText);
          }
          setIdle(); // Set back to idle after successful transcription
        } else {
          console.error('❌ Transcription failed:', result.error || result);
          alert(`Transcription failed: ${result.error || 'Unknown error'}`);
          setIdle(); // Set back to idle even on error
        }
      } catch (error) {
        console.error('❌ Failed to process recording:', error);
        alert(`Failed to process recording: ${error}`);
        setIdle(); // Set back to idle on error
      }
    }
  }, [
    recordingState,
    startRecording,
    stopRecording,
    cancelRecording,
    setProcessing,
    setIdle,
    followUpMessage,
    onFollowUpMessageChange,
  ]);

  // Handle attachment button click
  const handleAttachmentClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileSelect = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    const file = files[0];
    console.log('📎 File selected:', file.name, file.type, file.size);

    // TODO: Implement file attachment handling
    // For now, just log the file info

    // Reset input
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, []);

  // Cycle through example phrases with slower transitions
  const [currentPhraseIndex, setCurrentPhraseIndex] = useState(0);
  const [phraseVisible, setPhraseVisible] = useState(true);

  useEffect(() => {
    if (!isOpen || !examplePhrases || examplePhrases.length <= 1) return;

    const interval = setInterval(() => {
      setPhraseVisible(false);
      setTimeout(() => {
        setCurrentPhraseIndex(prev => (prev + 1) % examplePhrases.length);
        setPhraseVisible(true);
      }, 600);
    }, 8000);

    return () => clearInterval(interval);
  }, [examplePhrases, isOpen]);

  const placeholderText = useMemo(() => {
    if (examplePhrases && examplePhrases.length > 0) {
      const phrase = examplePhrases[currentPhraseIndex];
      return `Try asking... "${phrase}"`;
    }
    return 'Send a follow-up without leaving this session.';
  }, [examplePhrases, currentPhraseIndex]);

  const toggleToolExpanded = (index: number) => {
    setExpandedTools(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  const toggleArgsExpanded = (index: number) => {
    setExpandedArgs(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  const toggleRawJson = (index: number) => {
    setShowRawJson(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  // Extract text content from tool result for markdown rendering
  // Extracts the first text item from MCP format response
  // Handles both streaming format (full response object) and loaded format (content array)
  const getToolResultText = (result: any): string | null => {
    if (!result) return null;
    if (typeof result === 'string') {
      const trimmed = result.trim();
      if (trimmed.toUpperCase() === 'PENDING_APPROVAL') {
        return null;
      }
      return result;
    }

    // Case 1: Full response object with content array (streaming)
    // Format: { content: [{ type: 'text', text: '...' }], ... }
    if (result.content && Array.isArray(result.content)) {
      const firstTextItem = result.content.find((item: any) => item.type === 'text' && item.text);
      return firstTextItem?.text || null;
    }

    // Case 2: Content array directly (loaded from session history)
    // Format: [{ type: 'text', text: '...' }]
    if (Array.isArray(result)) {
      const firstTextItem = result.find((item: any) => item.type === 'text' && item.text);
      return firstTextItem?.text || null;
    }

    if (
      typeof result === 'object' &&
      result._meta &&
      typeof result._meta.responseText === 'string'
    ) {
      return result._meta.responseText;
    }

    return null;
  };

  const getToolResultContentItems = (result: any): any[] => {
    if (!result) {
      return [];
    }

    if (Array.isArray(result)) {
      return result;
    }

    if (typeof result === 'object') {
      if (Array.isArray(result.content)) {
        return result.content;
      }
      if (Array.isArray(result.result?.content)) {
        return result.result.content;
      }
    }

    return [];
  };

  const resolveToolId = (execution: ToolExecutionRecord): string => {
    const resolvedId =
      (typeof execution.metadata?.resolvedToolId === 'string'
        ? execution.metadata.resolvedToolId
        : '') || (typeof execution.toolName === 'string' ? execution.toolName : '');
    return resolvedId.toLowerCase();
  };

  const isBrowserToolExecution = (execution: ToolExecutionRecord): boolean =>
    resolveToolId(execution).includes('1p_browser_');

  const isTerminalToolExecution = (execution: ToolExecutionRecord): boolean =>
    resolveToolId(execution).includes('1p_terminal_');

  const renderToolContentBlocks = (
    contentItems: any[],
    fallbackText: string | null
  ): JSX.Element | null => {
    if (!contentItems || contentItems.length === 0) {
      if (!fallbackText) {
        return null;
      }
      return (
        <MarkdownRenderer
          content={fallbackText}
          className="prose prose-invert prose-sm max-w-none"
          enableBreaks
        />
      );
    }

    const blocks: JSX.Element[] = [];

    contentItems.forEach((item: any, index: number) => {
      if (!item || typeof item !== 'object') {
        return;
      }

      if (item.type === 'text' && typeof item.text === 'string') {
        blocks.push(
          <MarkdownRenderer
            key={`tool-content-text-${index}`}
            content={item.text}
            className="prose prose-invert prose-sm max-w-none"
            enableBreaks
          />
        );
        return;
      }

      if (item.type === 'resource_link' && typeof item.uri === 'string') {
        const meta = (item as any)._meta ?? {};
        const subtype =
          typeof meta?.['x-type-subtype'] === 'string' ? meta['x-type-subtype'] : null;
        const displayLabel =
          typeof meta?.screenshotPath === 'string'
            ? meta.screenshotPath
            : typeof item.description === 'string'
              ? item.description
              : 'Screenshot';

        if (subtype === 'image') {
          blocks.push(
            <div
              key={`tool-content-image-link-${index}`}
              className="flex flex-col gap-2 rounded-lg border border-slate-700/60 bg-slate-950/40 p-3"
            >
              <img
                src={item.uri}
                alt={displayLabel}
                className="max-h-[360px] w-full rounded border border-slate-800 bg-slate-900 object-cover"
              />
              <a
                href={item.uri}
                className="text-[11px] text-slate-300 underline underline-offset-2"
              >
                {displayLabel}
              </a>
            </div>
          );
          return;
        }

        blocks.push(
          <div
            key={`tool-content-resource-link-${index}`}
            className="flex flex-col gap-1 rounded-lg border border-slate-700/40 bg-slate-950/30 p-3 text-xs text-slate-300"
          >
            <span className="font-semibold">{displayLabel}</span>
            <a href={item.uri} className="text-blue-300 underline underline-offset-2 break-all">
              {item.uri}
            </a>
          </div>
        );
        return;
      }

      if (
        item.type === 'image' &&
        typeof item.data === 'string' &&
        typeof item.mimeType === 'string'
      ) {
        const imageSrc = `data:${item.mimeType};base64,${item.data}`;
        blocks.push(
          <div key={`tool-content-image-${index}`} className="flex flex-col gap-2">
            <span className="text-xs uppercase tracking-wide text-slate-400">Screenshot</span>
            <img
              src={imageSrc}
              alt="Browser screenshot"
              className="max-h-[28rem] w-full rounded-lg border border-slate-700/60 bg-slate-950/40 object-contain"
              loading="lazy"
            />
            {item._meta?.screenshotPath ? (
              <span className="text-[11px] text-slate-500 break-all">
                {String(item._meta.screenshotPath)}
              </span>
            ) : null}
          </div>
        );
        return;
      }

      if (item.type === 'json') {
        const value = item.value ?? item.data ?? item.json ?? null;
        let jsonString: string;
        try {
          jsonString = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
        } catch {
          jsonString = String(value);
        }

        blocks.push(
          <div
            key={`tool-content-json-${index}`}
            className="rounded-md border border-slate-700/60 bg-slate-950/40 p-3 font-mono text-xs text-slate-200"
          >
            <pre className="whitespace-pre-wrap break-words">{jsonString}</pre>
          </div>
        );
        return;
      }

      if (item.type === 'resource' && item.resource && typeof item.resource === 'object') {
        const resource = item.resource as { mimeType?: string; blob?: string; uri?: string };
        if (
          typeof resource.mimeType === 'string' &&
          resource.mimeType.startsWith('video/') &&
          typeof resource.blob === 'string'
        ) {
          const videoSrc = `data:${resource.mimeType};base64,${resource.blob}`;
          blocks.push(
            <div key={`tool-content-video-${index}`} className="flex flex-col gap-2">
              <span className="text-xs uppercase tracking-wide text-slate-400">Recording</span>
              <video
                controls
                className="w-full rounded-lg border border-slate-700/60 bg-slate-950/40"
              >
                <source src={videoSrc} type={resource.mimeType} />
                Your browser does not support the video element.
              </video>
              {resource.uri ? (
                <span className="text-[11px] text-slate-500 break-all">
                  Saved to: {resource.uri}
                </span>
              ) : null}
            </div>
          );
          return;
        }
      }
    });

    if (blocks.length === 0) {
      if (!fallbackText) {
        return null;
      }
      return (
        <MarkdownRenderer
          content={fallbackText}
          className="prose prose-invert prose-sm max-w-none"
          enableBreaks
        />
      );
    }

    return <div className="flex flex-col gap-4">{blocks}</div>;
  };
  const toolActivityScreens = useMemo<SessionScreenCard[]>(() => {
    const screens: SessionScreenCard[] = [];

    timelineItems.forEach(item => {
      if (item.type !== 'tool') {
        return;
      }

      const execution = item.data as ToolExecutionRecord;
      const isBrowser = isBrowserToolExecution(execution);
      const isTerminal = isTerminalToolExecution(execution);
      if (!isBrowser && !isTerminal) {
        return;
      }

      const timestamp =
        item.timestamp instanceof Date ? item.timestamp : new Date(item.timestamp ?? Date.now());
      const rawResultData = (execution as any).fullToolData || execution.result;
      const description = isBrowser ? null : getToolResultText(rawResultData);
      const contentItems = getToolResultContentItems(rawResultData);
      const displayContentItems =
        isBrowser && contentItems.length > 0
          ? [contentItems[contentItems.length - 1]]
          : contentItems;

      let imageMedia: SessionScreenMedia | undefined;
      let videoMedia: SessionScreenMedia | undefined;

      displayContentItems.forEach((contentItem: any) => {
        if (
          !imageMedia &&
          contentItem?.type === 'image' &&
          typeof contentItem.data === 'string' &&
          typeof contentItem.mimeType === 'string'
        ) {
          imageMedia = {
            kind: 'image',
            src: `data:${contentItem.mimeType};base64,${contentItem.data}`,
            mimeType: contentItem.mimeType,
            label:
              (typeof contentItem._meta?.screenshotPath === 'string'
                ? contentItem._meta.screenshotPath
                : execution.toolName) ?? undefined,
          };
        }

        if (
          !videoMedia &&
          contentItem?.type === 'resource' &&
          contentItem.resource &&
          typeof contentItem.resource === 'object'
        ) {
          const resource = contentItem.resource as {
            mimeType?: string;
            blob?: string;
            uri?: string;
          };
          if (
            typeof resource.mimeType === 'string' &&
            resource.mimeType.startsWith('video/') &&
            typeof resource.blob === 'string'
          ) {
            videoMedia = {
              kind: 'video',
              src: `data:${resource.mimeType};base64,${resource.blob}`,
              mimeType: resource.mimeType,
              label: resource.uri || execution.toolName || undefined,
            };
          }
        }
      });

      const isExecuting = Boolean((execution as any).metadata?.isExecuting);
      const awaitingApproval = execution.approvalStatus === 'pending' || execution.requiresApproval;
      const status: 'running' | 'pending' | 'done' | 'error' = execution.isError
        ? 'error'
        : isExecuting
          ? 'running'
          : awaitingApproval
            ? 'pending'
            : 'done';

      screens.push(
        normalizeExecutionToScreen(execution, {
          status,
          kind: isBrowser ? 'browser' : 'terminal',
          timestamp,
          description,
          thumbnail: imageMedia ?? (videoMedia ? videoMedia : undefined),
          media: videoMedia ?? imageMedia ?? undefined,
        })
      );
    });

    if (builderHighlights && builderHighlights.length > 0) {
      builderHighlights.forEach(highlight => {
        const timestamp = new Date(highlight.timestamp || Date.now());
        const baseId =
          (highlight.kind === 'agent'
            ? highlight.agent?.id
            : (highlight.tool as { id?: string } | undefined)?.id) ||
          `highlight-${highlight.timestamp}`;
        screens.push({
          id: `builder-${highlight.kind}-${baseId}`,
          title:
            highlight.kind === 'agent'
              ? highlight.agent?.name || 'Agent Proposal'
              : highlight.tool?.name || 'Tool Proposal',
          subtitle: highlight.changeType === 'created' ? 'New proposal' : 'Updated proposal',
          kind: highlight.kind === 'agent' ? 'builder-agent' : 'builder-tool',
          status: 'proposed',
          timestamp,
          description:
            highlight.kind === 'agent'
              ? highlight.agent?.description || null
              : (highlight.tool?.description as string | undefined) || null,
          builderHighlight: highlight,
        });
      });
    }

    screens.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
    return screens;
  }, [timelineItems, builderHighlights]);

  const mergedLiveStreamDescriptors = useMemo<LiveStreamDescriptor[]>(() => {
    const descriptors: LiveStreamDescriptor[] = [];

    if (storeLiveStream) {
      descriptors.push({
        id: storeLiveStream.streamId,
        title: storeLiveStream.title || 'Browser',
        kind: 'browser',
        status: 'running',
        media: {
          kind: storeLiveStream.media.kind,
          src: storeLiveStream.media.src,
          mimeType: storeLiveStream.media.mimeType,
          label: storeLiveStream.media.label,
        },
        lastUpdated: storeLiveStream.updatedAt,
        description: storeLiveStream.toolName ? `Latest from ${storeLiveStream.toolName}` : null,
      });
    }

    if (liveStreams && liveStreams.length > 0) {
      descriptors.push(...liveStreams);
    }

    return descriptors;
  }, [storeLiveStream, liveStreams]);

  const liveStreamScreens = useMemo<SessionScreenCard[]>(() => {
    if (!mergedLiveStreamDescriptors || mergedLiveStreamDescriptors.length === 0) {
      return [];
    }

    return mergedLiveStreamDescriptors
      .filter(stream => stream && typeof stream.id === 'string')
      .map(stream => {
        const rawId = stream.id;
        const cardId = rawId.startsWith('live:') ? rawId : `live:${rawId}`;
        const timestampRaw =
          typeof stream.lastUpdated === 'number' ? stream.lastUpdated : Date.now();
        const timestamp = new Date(Number.isFinite(timestampRaw) ? timestampRaw : Date.now());
        const media = stream.media ?? undefined;
        return {
          id: cardId,
          title: stream.title || 'Browser',
          kind: (stream.kind ?? 'browser') as
            | 'browser'
            | 'terminal'
            | 'builder-tool'
            | 'builder-agent'
            | 'other',
          status: (stream.status ?? 'running') as
            | 'running'
            | 'pending'
            | 'done'
            | 'error'
            | 'proposed',
          timestamp,
          description: stream.description ?? null,
          thumbnail: media ?? undefined,
          media: media ?? undefined,
          streamId: rawId,
          isLive: true,
          lastUpdatedAt: stream.lastUpdated ?? timestamp.getTime(),
        } as SessionScreenCard;
      })
      .sort((a, b) => {
        const aTime = a.lastUpdatedAt ?? a.timestamp.getTime();
        const bTime = b.lastUpdatedAt ?? b.timestamp.getTime();
        return bTime - aTime;
      });
  }, [mergedLiveStreamDescriptors]);

  const modalStream = useMemo<SessionScreenCard | null>(() => {
    if (!liveStreamModalId) {
      return null;
    }
    return liveStreamScreens.find(screen => screen.id === liveStreamModalId) ?? null;
  }, [liveStreamModalId, liveStreamScreens]);

  useEffect(() => {
    if (liveStreamModalId && !modalStream) {
      setIsLiveStreamModalOpen(false);
      setLiveStreamModalId(null);
    }
  }, [liveStreamModalId, modalStream]);

  const filteredToolScreens = useMemo<SessionScreenCard[]>(
    () => toolActivityScreens.filter(screen => screen.kind !== 'browser'),
    [toolActivityScreens]
  );

  useEffect(() => {
    if (activeScreenId && !filteredToolScreens.some(screen => screen.id === activeScreenId)) {
      setActiveScreenId(null);
    }
  }, [activeScreenId, filteredToolScreens]);

  useEffect(() => {
    if (!activeScreenId && filteredToolScreens.length > 0) {
      setActiveScreenId(filteredToolScreens[0].id);
    }
  }, [activeScreenId, filteredToolScreens]);

  const handleSelectScreen = useCallback(
    (id: string) => {
      if (!filteredToolScreens.some(screen => screen.id === id)) {
        return;
      }
      setActiveScreenId(prev => (prev === id ? prev : id));
    },
    [filteredToolScreens]
  );

  const handleClearActiveScreen = useCallback(() => {
    setActiveScreenId(null);
  }, []);

  const handleOpenLiveStream = useCallback(
    (streamId?: string) => {
      const rawId = (streamId || '').trim();
      const baseId =
        rawId || liveStreamScreens[0]?.streamId || liveStreamScreens[0]?.id.replace(/^live:/, '');
      if (!baseId) {
        return;
      }

      if (onOpenStream) {
        onOpenStream(baseId);
      }

      const cardId = baseId.startsWith('live:') ? baseId : `live:${baseId}`;
      setLiveStreamModalId(cardId);
      setIsLiveStreamModalOpen(true);
    },
    [liveStreamScreens, onOpenStream]
  );

  const handleCloseLiveStream = useCallback(
    (streamId?: string) => {
      const rawId = (streamId || '').trim();
      const cardId = rawId
        ? rawId.startsWith('live:')
          ? rawId
          : `live:${rawId}`
        : liveStreamScreens[0]?.id;

      if (cardId) {
        setActiveScreenId(prev => (prev === cardId ? null : prev));
      }

      if (onCloseStream) {
        const streamKey = rawId || cardId?.replace(/^live:/, '') || '';
        if (streamKey) {
          onCloseStream(streamKey);
        }
      } else if (sessionId) {
        clearLiveStream(sessionId);
      }

      if (!streamId || (cardId && cardId === liveStreamModalId)) {
        setIsLiveStreamModalOpen(false);
        setLiveStreamModalId(null);
      }
    },
    [onCloseStream, sessionId, clearLiveStream, liveStreamScreens, liveStreamModalId]
  );

  const handleCloseLiveStreamModal = useCallback(() => {
    setIsLiveStreamModalOpen(false);
    setLiveStreamModalId(null);
  }, []);

  const primaryLiveStream = liveStreamScreens.length > 0 ? liveStreamScreens[0] : null;

  const setCurrentAgent = useAgentStore(state => state.setCurrentAgent);
  const setCurrentView = usePageStore(state => state.setCurrentView);

  const handleAgentClick = useCallback(() => {
    if (!session?.agentId) {
      return;
    }
    setCurrentAgent(session.agentId);
    setCurrentView('agents');
    onClose();
  }, [session?.agentId, setCurrentAgent, setCurrentView, onClose]);

  const getProviderIcon = useCallback((provider: string) => {
    const lowerProvider = provider.toLowerCase();
    if (lowerProvider.includes('claude') || lowerProvider === 'anthropic') {
      return <img src={getAssetPath('claude.png')} alt={provider} className="w-4 h-4 rounded" />;
    }
    if (lowerProvider === 'codex' || lowerProvider === 'openai' || lowerProvider === 'chatgpt') {
      return <img src={getAssetPath('chat-gpt.png')} alt={provider} className="w-4 h-4 rounded" />;
    }
    return null;
  }, []);

  if (!isOpen || !session) {
    return null;
  }

  const providerLabel = session.metadata.provider || 'unknown';
  const isCodexProvider = providerLabel.toLowerCase() === 'codex';
  const rawModelLabel = session.metadata.model ?? 'default';
  const modelLabel =
    rawModelLabel.toLowerCase() === 'default' ? `Model: ${rawModelLabel}` : rawModelLabel;

  const exportPayload = useMemo(() => {
    if (!session) {
      return null;
    }

    return {
      exportedAt: new Date().toISOString(),
      provider: providerLabel,
      model: modelLabel,
      session,
      streamingOutput:
        streamingOutput && streamingOutput.trim().length > 0 ? streamingOutput : undefined,
    };
  }, [session, providerLabel, modelLabel, streamingOutput]);

  const exportJson = useMemo(
    () => (exportPayload ? JSON.stringify(exportPayload, null, 2) : null),
    [exportPayload]
  );

  useEffect(() => {
    if (!isExportDialogOpen) {
      setCopyStatus('idle');
    }
  }, [isExportDialogOpen]);

  const computedDefaultImproveStartDirectory = useMemo(() => {
    if (defaultImproveStartDirectory && defaultImproveStartDirectory.trim().length > 0) {
      return defaultImproveStartDirectory.trim();
    }
    const projectPath = session.metadata?.project;
    if (projectPath && projectPath.trim().length > 0) {
      return projectPath.trim();
    }
    if (import.meta.env?.DEV) {
      return '/Users/allen/Projects/aglit-ai';
    }
    return '';
  }, [defaultImproveStartDirectory, session.metadata?.project]);

  const handleCopyExport = useCallback(async () => {
    if (!exportJson) {
      return;
    }

    try {
      await navigator.clipboard.writeText(exportJson);
      setCopyStatus('copied');
      setTimeout(() => setCopyStatus('idle'), 2000);
    } catch (error) {
      console.error('❌ [SessionViewerDialog] Failed to copy export JSON:', error);
      setCopyStatus('error');
      setTimeout(() => setCopyStatus('idle'), 2500);
    }
  }, [exportJson]);

  const handleDownloadExport = useCallback(() => {
    if (!exportJson || !session) {
      return;
    }

    try {
      const blob = new Blob([exportJson], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `session-${session.id}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('❌ [SessionViewerDialog] Failed to download session export:', error);
      setCopyStatus('error');
      setTimeout(() => setCopyStatus('idle'), 2500);
    }
  }, [exportJson, session]);

  const renderTimelineItem = (
    item: { type: 'message' | 'tool'; timestamp: Date; data: any },
    index: number
  ) => {
    if (item.type === 'message') {
      const message = item.data;
      const isUserMessage = message.role === 'user';
      const isAssistantMessage = message.role === 'assistant';
      const isSystemMessage = message.role === 'system';
      const timestamp =
        message.timestamp instanceof Date
          ? message.timestamp.toISOString()
          : String(message.timestamp);
      const messageKey = `${timestamp}-${index}`;
      const messageText = typeof message.content === 'string' ? message.content : '';
      const userLines =
        isUserMessage && typeof messageText === 'string' ? messageText.split(/\r?\n/) : [];
      const totalUserLines = userLines.length;
      const shouldCollapseAssistant =
        isAssistantMessage &&
        typeof messageText === 'string' &&
        messageText.length > 400 &&
        message !== latestAssistantMessage;
      const shouldScrollUser = isUserMessage && totalUserLines > 5;
      const shouldAllowCollapse = shouldCollapseAssistant;
      const isCollapsed = shouldAllowCollapse && collapsedMessages[messageKey];
      const renderedContent = typeof message.content === 'string' ? messageText : message.content;
      const hiddenUserLineCount = shouldScrollUser ? Math.max(totalUserLines - 5, 0) : 0;
      const collapseButtonLabel = isCollapsed ? 'Expand' : 'Collapse';
      const showGradientOverlay = isCollapsed && shouldCollapseAssistant;

      return (
        <div
          className={
            isUserMessage || isSystemMessage ? 'flex justify-end mb-4' : 'flex justify-start mb-4'
          }
        >
          <div
            className={`w-2/3 p-4 rounded-lg ${
              isUserMessage
                ? 'bg-blue-500/10 border border-blue-500/20'
                : isAssistantMessage
                  ? 'bg-emerald-500/10 border border-emerald-500/20'
                  : 'bg-slate-800/30 border border-slate-700/30'
            }`}
          >
            <div className="flex items-center gap-2 mb-2">
              {isAssistantMessage ? (
                <Bot size={14} className="text-emerald-400" />
              ) : (
                <MessageCircle
                  size={14}
                  className={isUserMessage ? 'text-blue-400' : 'text-slate-400'}
                />
              )}
              <span
                className={`text-xs font-semibold uppercase ${
                  isUserMessage
                    ? 'text-blue-300'
                    : isAssistantMessage
                      ? 'text-emerald-300'
                      : 'text-slate-300'
                }`}
              >
                {isAssistantMessage ? session.agentName : message.role}
              </span>
              <span className="text-xs text-slate-500">{formatTimestamp(message.timestamp)}</span>
            </div>

            <div
              className={`relative ${isCollapsed ? 'max-h-40 overflow-hidden' : shouldScrollUser ? 'max-h-40 overflow-y-auto scrollbar-thin scrollbar-thumb-slate-700/40 scrollbar-track-transparent' : ''}`}
              ref={node => {
                if (shouldScrollUser && node) {
                  requestAnimationFrame(() => {
                    node.scrollTop = node.scrollHeight;
                  });
                }
              }}
            >
              <MarkdownRenderer
                content={renderedContent}
                className="text-sm text-slate-200 prose prose-invert prose-sm max-w-none"
                enableBreaks
              />
              {showGradientOverlay && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-slate-900/25 via-slate-900/12 to-transparent" />
              )}
              {shouldScrollUser && hiddenUserLineCount > 0 && (
                <div className="pointer-events-none absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-slate-950/80 via-slate-950/45 to-transparent" />
              )}
            </div>
            {shouldAllowCollapse && !shouldScrollUser && (
              <div className="flex justify-end mt-2">
                <button
                  type="button"
                  onClick={() => toggleMessageCollapsed(messageKey)}
                  className="text-xs text-blue-300 hover:text-blue-200 transition-colors inline-flex items-center gap-1"
                >
                  {isCollapsed ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
                  {collapseButtonLabel}
                </button>
              </div>
            )}
          </div>
        </div>
      );
    }

    const execution = item.data;
    const isToolExpanded = expandedTools.has(index);
    const isRawJson = showRawJson.has(index);
    const isBrowserExecution = isBrowserToolExecution(execution);
    const rawToolName = execution.toolName || 'Unnamed tool';
    const displayToolName = rawToolName.length > 36 ? `…${rawToolName.slice(-36)}` : rawToolName;
    const fullArgsJson = JSON.stringify(execution.arguments ?? {}, null, 2);
    const hasDetailedArgs = fullArgsJson && fullArgsJson !== '{}' && fullArgsJson !== 'null';
    const isArgsExpanded = expandedArgs.has(index);
    const shouldShowArgsExpand = hasDetailedArgs && fullArgsJson.length > 240;
    const argsPreview = hasDetailedArgs
      ? `${fullArgsJson.slice(0, 240)}${fullArgsJson.length > 240 ? '…' : ''}`
      : '';
    const rawResultData = (execution as any).fullToolData || execution.result;
    const previewText = getToolResultText(rawResultData);
    const toolContentItems = getToolResultContentItems(rawResultData);
    const displayContentItems = toolContentItems;
    const resultPreview = previewText;
    const browserContentBlock =
      isBrowserExecution && displayContentItems.length > 0
        ? renderToolContentBlocks(displayContentItems, resultPreview)
        : null;
    const renderedContentBlocks = renderToolContentBlocks(displayContentItems, resultPreview);
    const isRejected = execution.approvalStatus === 'rejected';
    const rejectionMessage = (() => {
      const result = execution.result as Record<string, unknown> | undefined;
      if (result && typeof result === 'object') {
        const errorValue = 'error' in result ? result.error : undefined;
        if (typeof errorValue === 'string' && errorValue.trim().length > 0) {
          return errorValue;
        }
      }
      const metadataMessage = (execution as any).metadata?.errorMessage;
      if (typeof metadataMessage === 'string' && metadataMessage.trim().length > 0) {
        return metadataMessage;
      }
      return undefined;
    })();
    const shouldShowResultExpand = Boolean(
      rawResultData &&
        ((typeof rawResultData === 'string' && rawResultData.length > 360) ||
          typeof rawResultData !== 'string')
    );

    const pendingMatches =
      pendingToolApproval?.id === execution.id && pendingToolApproval?.status === 'pending';
    const isExecuting = Boolean((execution as any).metadata?.isExecuting);
    const awaitingApproval = Boolean(
      pendingMatches || (execution.requiresApproval && execution.approvalStatus === 'pending')
    );
    const showPendingState = awaitingApproval && !isExecuting;
    const showApprovalControls = Boolean(pendingMatches && onApproveTool && onRejectTool);

    const hasResult = (() => {
      if (displayContentItems.length > 0) {
        return true;
      }
      if (isRejected) {
        return Boolean(resultPreview || rejectionMessage);
      }
      if (resultPreview) {
        return true;
      }
      const { result } = execution;
      if (typeof result === 'string') {
        const trimmed = result.trim();
        if (toolContentItems.length > 0) {
          return true;
        }
        return trimmed.length > 0 && trimmed.toUpperCase() !== 'PENDING_APPROVAL';
      }
      if (Array.isArray(result)) {
        return result.length > 0;
      }
      if (result && typeof result === 'object') {
        if (Array.isArray((result as any).content)) {
          return (result as any).content.length > 0;
        }
        return Object.keys(result as Record<string, unknown>).length > 0;
      }
      return false;
    })();

    return (
      <div className="mb-4 flex justify-start">
        <div className="w-2/3 rounded-xl border border-slate-700/60 bg-slate-800/60 p-4 shadow-lg">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
            <Wrench size={12} className="text-slate-200" />
            <span className="font-semibold text-slate-200" title={rawToolName}>
              {displayToolName}
            </span>
            <span className="text-xs text-slate-500">{formatTimestamp(execution.timestamp)}</span>
            {execution.duration != null && (
              <>
                <span className="opacity-60">•</span>
                <span>{Math.round(execution.duration)}ms</span>
              </>
            )}
            {isRejected ? (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-rose-200">
                Rejected
              </span>
            ) : execution.isError ? (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-red-200">
                Error
              </span>
            ) : showPendingState ? (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-200">
                Pending
              </span>
            ) : isExecuting ? (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-blue-500/40 bg-blue-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-blue-200">
                <svg
                  className="animate-spin h-3 w-3"
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  ></circle>
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  ></path>
                </svg>
                Executing
              </span>
            ) : hasResult || execution.approvalStatus === 'approved' ? (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-200">
                Done
              </span>
            ) : (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-slate-500/40 bg-slate-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-200">
                Pending
              </span>
            )}
          </div>

          <div className="mt-3 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
            <div className="flex items-center justify-between gap-2 text-[11px] uppercase tracking-wide text-slate-400">
              <span>Arguments</span>
              {hasDetailedArgs ? (
                <button
                  type="button"
                  className="text-[11px] uppercase tracking-wide text-slate-400 hover:text-slate-200"
                  onClick={() => toggleArgsExpanded(index)}
                >
                  {isArgsExpanded ? 'Collapse' : 'Expand'}
                </button>
              ) : null}
            </div>
            {hasDetailedArgs ? (
              isArgsExpanded ? (
                <pre className="mt-2 max-h-60 overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/40 p-3 text-[11px] font-mono text-slate-200/80">
                  {fullArgsJson}
                </pre>
              ) : (
                <pre className="mt-2 whitespace-pre-wrap bg-slate-950/30 p-3 text-[11px] font-mono text-slate-200/80 overflow-x-auto">
                  {argsPreview || 'No arguments provided.'}
                </pre>
              )
            ) : (
              <span className="mt-2 block text-[11px] text-slate-500">
                No structured arguments captured.
              </span>
            )}
          </div>

          {isExecuting ? (
            <div className="mt-3 rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3">
              <div className="flex items-center gap-2 text-sm text-blue-200">
                <svg
                  className="animate-spin h-4 w-4"
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  ></circle>
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  ></path>
                </svg>
                <span>Executing tool in background...</span>
              </div>
            </div>
          ) : (
            hasResult &&
            !showPendingState && (
              <div className="mt-3 rounded-lg border border-slate-700/40 bg-slate-900/40">
                <div className="flex items-center justify-between gap-2 border-b border-slate-700/40 px-3 py-2">
                  <span className="text-[11px] uppercase tracking-wide text-slate-400">Result</span>
                  <button
                    type="button"
                    className="text-[11px] uppercase tracking-wide text-slate-400 hover:text-slate-200"
                    onClick={() => toggleToolExpanded(index)}
                  >
                    {isToolExpanded ? 'Collapse' : 'Expand'}
                  </button>
                </div>
                <div className="px-4 py-3 text-sm text-slate-200">
                  {isToolExpanded ? (
                    isRawJson ? (
                      <pre className="max-h-60 overflow-x-auto overflow-y-auto whitespace-pre bg-slate-950/40 p-3 text-xs text-slate-200/80">
                        {JSON.stringify(rawResultData, null, 2)}
                      </pre>
                    ) : isRejected ? (
                      <span className="text-xs text-rose-300">
                        {rejectionMessage ?? 'Tool execution was rejected by the user.'}
                      </span>
                    ) : renderedContentBlocks ? (
                      renderedContentBlocks
                    ) : resultPreview ? (
                      <MarkdownRenderer
                        content={resultPreview}
                        className="prose prose-invert prose-sm max-w-none"
                        enableBreaks
                      />
                    ) : (
                      <span className="text-xs text-slate-500 italic">
                        No formatted content available. Switch to raw JSON to inspect the full
                        payload.
                      </span>
                    )
                  ) : (
                    <>
                      {resultPreview ? (
                        <MarkdownRenderer
                          content={
                            resultPreview.length > 360
                              ? `${resultPreview.slice(0, 360)}…`
                              : resultPreview
                          }
                          className="prose prose-invert prose-sm max-w-none"
                          enableBreaks
                        />
                      ) : isRejected ? (
                        <span className="text-rose-300 font-semibold">
                          {rejectionMessage
                            ? rejectionMessage.length > 360
                              ? `${rejectionMessage.slice(0, 360)}…`
                              : rejectionMessage
                            : 'Rejected'}
                        </span>
                      ) : displayContentItems.length > 0 ? (
                        browserContentBlock
                      ) : (
                        <span className="text-slate-400 italic">No text result returned.</span>
                      )}
                      {resultPreview && browserContentBlock ? (
                        <div className="mt-3">{browserContentBlock}</div>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            )
          )}

          {isToolExpanded && execution.result && !showPendingState && !isExecuting && (
            <div className="mt-3 flex justify-end">
              <button
                type="button"
                onClick={() => toggleRawJson(index)}
                className="text-[11px] uppercase tracking-wide text-purple-300 hover:text-purple-200"
              >
                {isRawJson ? 'Show Formatted' : 'Show Raw JSON'}
              </button>
            </div>
          )}

          {showApprovalControls && !isExecuting && (
            <div className="mt-3 flex gap-2">
              <button
                onClick={() => onApproveTool?.(execution.id)}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-500/80 px-3 py-2 text-xs font-semibold text-emerald-950 shadow hover:bg-emerald-400"
              >
                Approve
              </button>
              <button
                onClick={() => onRejectTool?.(execution.id)}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-rose-500/80 px-3 py-2 text-xs font-semibold text-rose-50 shadow hover:bg-rose-400"
              >
                Reject
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  const content = (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-2 sm:p-4">
        {/* Close button floating on backdrop */}
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 z-10 p-2 rounded-full bg-slate-800/90 hover:bg-slate-700/90 transition-colors duration-200 border border-slate-600/50"
          aria-label="Close dialog"
        >
          <X className="h-5 w-5 sm:h-6 sm:w-6 text-slate-300" />
        </button>

        <div className="relative w-[80vw] h-[80vh] max-h-[80vh] overflow-hidden rounded-2xl">
          <div className="flex h-full w-full flex-col gap-3 overflow-y-auto lg:flex-row lg:overflow-hidden">
            <div className="flex w-full lg:w-4/5 min-h-0">
              <div className="rounded-2xl border border-slate-700 bg-slate-900/90 shadow-2xl flex flex-1 min-h-0 flex-col overflow-hidden">
                {/* Header */}
                <div className="p-4 sm:p-6 border-b border-slate-700 flex-shrink-0">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="flex-1 min-w-0">
                      <h2 className="text-xl font-semibold text-white truncate">{session.title}</h2>
                      <div className="mt-1 text-xs text-slate-500 flex flex-wrap items-center gap-2">
                        <span className="font-mono text-slate-400">Session ID: {session.id}</span>
                        <span>•</span>
                        <span>{formatTimestamp(session.startTime)}</span>
                      </div>
                      <div className="flex items-center gap-3 mt-3 text-sm text-slate-400">
                        <button
                          onClick={handleAgentClick}
                          className="text-blue-400 hover:text-blue-300 hover:underline transition-colors"
                        >
                          {session.agentName}
                        </button>
                        <span>•</span>
                        <div className="flex items-center gap-1.5">
                          {getProviderIcon(providerLabel)}
                          <span className="capitalize">{providerLabel}</span>
                        </div>
                        <span>•</span>
                        <span className="capitalize">{modelLabel}</span>
                      </div>
                    </div>
                    <div className="flex w-full flex-col gap-3 lg:w-72 lg:flex-shrink-0 lg:items-end">
                      <div className="flex justify-end gap-2">
                        {!hideActionButtons &&
                        showImproveAgentButton &&
                        !isDefaultAgent &&
                        onRequestAgentImprovement ? (
                          <GradientButton
                            onClick={() => {
                              void Promise.resolve(
                                onRequestAgentImprovement({
                                  additionalNotes: '',
                                  startDirectory: computedDefaultImproveStartDirectory || null,
                                })
                              ).catch(() => undefined);
                            }}
                            variant="secondary"
                            size="sm"
                            className="min-w-[110px]"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Sparkles size={16} />
                              <span>Enhance</span>
                            </span>
                          </GradientButton>
                        ) : null}
                        {!hideActionButtons && (
                          <button
                            type="button"
                            onClick={() => setIsExportDialogOpen(true)}
                            disabled={!exportJson}
                            className={`inline-flex items-center gap-2 rounded-lg border border-slate-700/70 bg-slate-800/40 px-3 py-2 text-xs font-semibold text-slate-200 transition-colors ${
                              exportJson
                                ? 'hover:bg-slate-800/70 focus:outline-none focus:ring-2 focus:ring-blue-500/40'
                                : 'opacity-40 cursor-not-allowed'
                            }`}
                          >
                            <Download size={16} />
                            <span className="hidden sm:inline">Export</span>
                          </button>
                        )}
                      </div>
                      {enhancementSummary ? (
                        <EnhancementSummaryCard
                          title={enhancementSummary.title ?? 'Enhancing Agent'}
                          name={enhancementSummary.name}
                          version={enhancementSummary.version}
                          description={enhancementSummary.description}
                          updatedAt={enhancementSummary.updatedAt}
                          recentVersion={enhancementSummary.recentVersion}
                          recentUpdateAt={enhancementSummary.recentUpdateAt}
                          className="w-full"
                        />
                      ) : null}
                    </div>
                  </div>
                </div>

                {/* Content */}
                <div
                  ref={scrollContainerRef}
                  className="flex-1 overflow-y-auto p-4 sm:p-6 min-h-0"
                  style={{
                    WebkitOverflowScrolling: 'touch',
                    backfaceVisibility: 'hidden',
                    transform: 'translateZ(0)',
                    willChange: 'transform',
                  }}
                >
                  {/* System Prompt Section - Always show at top if present */}
                  {/* {systemPrompt && (
                    <div className="flex justify-end mb-4">
                      <div className="w-2/3 p-4 rounded-lg bg-slate-700/30 border border-slate-600/40">
                        <div className="flex items-center gap-2 mb-2">
                          <MessageCircle size={14} className="text-slate-400" />
                          <span className="text-xs font-semibold uppercase text-slate-300">
                            System Prompt
                          </span>
                        </div>
                        <div className="text-sm text-slate-200 max-h-[10rem] overflow-y-auto leading-relaxed whitespace-pre-wrap">
                          <MarkdownRenderer
                            content={systemPrompt}
                            className="text-sm text-slate-200 prose prose-invert prose-sm max-w-none"
                            enableBreaks
                          />
                        </div>
                      </div>
                    </div>
                  )} */}

                  {delegationState && (
                    <div className="flex justify-start mb-4">
                      <div
                        className={`w-2/3 p-4 rounded-lg border flex items-center gap-3 ${
                          delegationState.status === 'running'
                            ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                            : 'border-emerald-400/40 bg-emerald-500/10 text-emerald-200'
                        }`}
                      >
                        <Bot
                          size={16}
                          className={
                            delegationState.status === 'running'
                              ? 'text-amber-300'
                              : 'text-emerald-300'
                          }
                        />
                        <div className="flex flex-col">
                          <span className="text-sm font-semibold">
                            {delegationState.status === 'running'
                              ? 'Delegating to'
                              : 'Delegation completed by'}{' '}
                            {delegationState.targetAgentName}
                          </span>
                          <span className="text-xs opacity-80">
                            {delegationState.status === 'running'
                              ? 'Awaiting delegated agent results…'
                              : 'Results received. Original agent resuming.'}
                          </span>
                          {delegationState.delegatedChatId && (
                            <span className="text-[11px] opacity-70 font-mono">
                              Chat ID: {delegationState.delegatedChatId}
                            </span>
                          )}
                        </div>
                        {delegationState.status === 'running' ? (
                          <span className="ml-auto flex gap-1">
                            <span className="w-2 h-2 rounded-full bg-amber-300 animate-ping" />
                            <span
                              className="w-2 h-2 rounded-full bg-amber-300 animate-ping"
                              style={{ animationDelay: '150ms' }}
                            />
                            <span
                              className="w-2 h-2 rounded-full bg-amber-300 animate-ping"
                              style={{ animationDelay: '300ms' }}
                            />
                          </span>
                        ) : (
                          <span className="ml-auto text-emerald-300">✓</span>
                        )}
                      </div>
                    </div>
                  )}

                  {filteredTimeline.length > 0 ? (
                    <>
                      <div>
                        {filteredTimeline.map((item, index) => {
                          const itemKey =
                            item.type === 'message'
                              ? `message-${index}-${item.timestamp.getTime()}`
                              : `tool-${index}-${item.timestamp.getTime()}`;

                          return <div key={itemKey}>{renderTimelineItem(item, index)}</div>;
                        })}
                      </div>

                      {isStreaming && !pendingToolApproval && (
                        <div className="flex justify-start mt-4">
                          <div className="w-2/3 p-4 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                            <div className="flex items-center gap-2">
                              <Bot size={14} className="text-emerald-400" />
                              <span className="text-xs font-semibold uppercase text-emerald-300">
                                {session.agentName}
                              </span>
                              <span className="text-xs text-emerald-200/80">thinking…</span>
                              <span className="flex gap-1 ml-auto">
                                <span
                                  className="w-2 h-2 bg-emerald-400 rounded-full animate-bounce"
                                  style={{ animationDelay: '0ms' }}
                                />
                                <span
                                  className="w-2 h-2 bg-emerald-400 rounded-full animate-bounce"
                                  style={{ animationDelay: '150ms' }}
                                />
                                <span
                                  className="w-2 h-2 bg-emerald-400 rounded-full animate-bounce"
                                  style={{ animationDelay: '300ms' }}
                                />
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="text-center py-12 text-slate-400">
                      <MessageCircle size={48} className="mx-auto mb-4 opacity-50" />
                      <p>No messages or tool executions recorded for this session.</p>
                    </div>
                  )}
                </div>

                {onSendFollowUp && onFollowUpMessageChange && (
                  <div className="border-t border-slate-700 bg-slate-900/80 p-4 sm:p-6 flex-shrink-0 space-y-4">
                    {onFollowUpProviderChange && followUpProvider && (
                      <div className="flex flex-col gap-2">
                        <span className="text-xs font-semibold text-slate-300 uppercase tracking-wide">
                          Provider
                        </span>
                        <div className="flex gap-2 flex-wrap">
                          {followUpProviderOptions.map(option => (
                            <button
                              key={option.value}
                              onClick={() => onFollowUpProviderChange(option.value)}
                              className={`px-3 py-2 rounded-lg border text-xs font-semibold transition-colors ${
                                followUpProvider === option.value
                                  ? 'border-blue-400/70 bg-blue-500/20 text-blue-100 shadow-[0_0_14px_rgba(59,130,246,0.25)]'
                                  : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:border-blue-400/40 hover:text-blue-100'
                              }`}
                              disabled={isSendingFollowUp || isStreaming}
                              type="button"
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="space-y-2">
                      {showUnsafeMessageWarning && (
                        <div className="px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-lg">
                          <p className="text-xs text-amber-200/90">
                            Please confirm that you are okay with sending this data to{' '}
                            {followUpProvider === 'claude' ? 'Anthropic' : 'OpenAI'} before sending.
                          </p>
                        </div>
                      )}
                      <div className="relative">
                        <textarea
                          value={followUpMessage}
                          onChange={event => onFollowUpMessageChange(event.target.value)}
                          placeholder={placeholderText}
                          className="w-full h-20 sm:h-28 pr-24 pl-4 py-3 bg-slate-800/60 border border-slate-600/50 rounded-lg text-slate-200 placeholder-slate-400/60 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none"
                        />
                        {/* Hidden file input for attachments */}
                        <input
                          ref={fileInputRef}
                          type="file"
                          onChange={handleFileSelect}
                          className="hidden"
                          accept="*/*"
                        />
                        {/* Attachment button (bottom left) */}
                        <button
                          onClick={handleAttachmentClick}
                          disabled={isSendingFollowUp || isStreaming}
                          className="absolute bottom-4 left-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-slate-700/60 text-slate-300 hover:bg-slate-600/80 hover:text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                          type="button"
                          aria-label="Attach file"
                          title="Attach file"
                        >
                          <Paperclip size={16} />
                        </button>
                        {onAbort ? (
                          <button
                            onClick={onAbort}
                            className="absolute bottom-4 right-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-r from-red-600 via-rose-500 to-orange-400 text-white shadow-[0_0_20px_rgba(248,113,113,0.35)] hover:shadow-[0_0_35px_rgba(248,113,113,0.55)] transition-all"
                            type="button"
                            aria-label="Terminate request"
                          >
                            <span className="h-3 w-3 rounded-sm bg-white" />
                          </button>
                        ) : (
                          <>
                            {/* Microphone button (to the left of send button) */}
                            <button
                              onClick={handleMicrophoneClick}
                              disabled={
                                isSendingFollowUp || isStreaming || recordingState === 'processing'
                              }
                              className={`absolute bottom-4 right-14 inline-flex h-9 w-9 items-center justify-center rounded-full transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                                recordingState === 'recording'
                                  ? 'bg-red-600 text-white animate-pulse shadow-[0_0_20px_rgba(220,38,38,0.5)]'
                                  : 'bg-slate-700/60 text-slate-300 hover:bg-slate-600/80 hover:text-white'
                              }`}
                              type="button"
                              aria-label={
                                recordingState === 'recording'
                                  ? 'Stop recording'
                                  : 'Start voice input'
                              }
                              title={
                                recordingState === 'recording'
                                  ? 'Stop recording'
                                  : 'Start voice input'
                              }
                            >
                              {recordingState === 'recording' ? (
                                <Square size={16} />
                              ) : (
                                <Mic size={16} />
                              )}
                            </button>
                            {/* Send button */}
                            <button
                              onClick={handleSendClick}
                              disabled={followUpDisabled}
                              className={`absolute bottom-4 right-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 text-white transition-all duration-200 ${
                                followUpDisabled
                                  ? 'cursor-not-allowed shadow-[0_0_14px_rgba(59,130,246,0.35)]'
                                  : 'shadow-[0_0_28px_rgba(59,130,246,0.55)] hover:shadow-[0_0_45px_rgba(59,130,246,0.8)] ring-2 ring-offset-2 ring-offset-slate-900 ring-sky-300/60 animate-pulse-glow'
                              }`}
                              type="button"
                              aria-label="Send follow-up"
                            >
                              <Send size={16} />
                            </button>
                          </>
                        )}
                      </div>
                      {followUpHelperText && (
                        <p className="text-xs text-slate-400">{followUpHelperText}</p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="flex w-full flex-col gap-3 lg:w-1/5 lg:flex-shrink-0 lg:min-h-0 lg:h-full">
              {primaryLiveStream ? (
                <LiveStreamPreview
                  stream={primaryLiveStream}
                  onOpen={handleOpenLiveStream}
                  onClose={handleCloseLiveStream}
                />
              ) : (
                <div className="flex h-48 items-center justify-center rounded-2xl border border-slate-700 bg-slate-900/80 text-center text-xs text-slate-400">
                  Live browser stream will appear here when the agent launches a browser session.
                </div>
              )}
              {filteredToolScreens.length > 0 ? (
                <div className="flex-1 min-h-0">
                  <ToolActivityPanel
                    screens={filteredToolScreens}
                    activeScreenId={activeScreenId}
                    onSelectScreen={handleSelectScreen}
                    onClearActive={handleClearActiveScreen}
                    onCloseStream={liveStreamScreens.length > 0 ? handleCloseLiveStream : undefined}
                  />
                </div>
              ) : null}
              {shouldShowLiveTestPanel ? (
                <div className="flex-shrink-0 rounded-2xl border border-slate-700 bg-slate-900/85 p-2">
                  <LiveTestPanel
                    highlights={builderHighlights}
                    isLoading={builderSyncing}
                    onTestTool={onTestTool}
                    onTestAgent={onTestAgent}
                    fallbackExamplePhrases={examplePhrases}
                    delegationConnections={delegationConnections}
                    currentSessionId={currentSessionId}
                    onNavigateToSession={onNavigateToSession}
                    onClose={onClose}
                  />
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
      <Dialog
        isOpen={isLiveStreamModalOpen && Boolean(modalStream)}
        onClose={handleCloseLiveStreamModal}
        title={modalStream?.title ?? 'Live Stream'}
        maxWidth="6xl"
        className="max-h-[90vh] flex flex-col"
      >
        {modalStream ? (
          <div className="flex flex-col gap-4">
            <div className="rounded-2xl border border-slate-700 bg-slate-950/85 p-4">
              {modalStream.media?.kind === 'video' ? (
                <video
                  key={modalStream.lastUpdatedAt ?? modalStream.timestamp.getTime()}
                  className="w-full max-h-[70vh] rounded-xl border border-slate-800 bg-black"
                  src={modalStream.media.src}
                  autoPlay
                  muted
                  loop
                  controls
                  playsInline
                >
                  <source src={modalStream.media.src} type={modalStream.media.mimeType} />
                  Your browser does not support video playback.
                </video>
              ) : modalStream.media?.kind === 'image' ? (
                <img
                  key={modalStream.lastUpdatedAt ?? modalStream.timestamp.getTime()}
                  src={modalStream.media.src}
                  alt={modalStream.media.label ?? modalStream.title}
                  className="w-full max-h-[70vh] rounded-xl border border-slate-800 bg-slate-950 object-contain"
                />
              ) : (
                <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-slate-700 bg-slate-900/70 text-sm text-slate-400">
                  Stream preview is not available.
                </div>
              )}
            </div>
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>{modalStream.description ?? 'Live browser feed preview.'}</span>
              {modalStream.lastUpdatedAt ? (
                <span>Updated {formatLiveRelativeTime(modalStream.lastUpdatedAt)}</span>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="text-sm text-slate-300">Stream not available.</div>
        )}
      </Dialog>
      <Dialog
        isOpen={isExportDialogOpen}
        onClose={() => setIsExportDialogOpen(false)}
        title="Export Session"
        maxWidth="4xl"
      >
        {exportJson ? (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-blue-100/80">
              Download or copy a JSON snapshot of this session, including messages, tool executions,
              and metadata.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleDownloadExport}
                className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-4 py-2 text-sm font-semibold text-white shadow-[0_0_20px_rgba(59,130,246,0.35)] hover:shadow-[0_0_32px_rgba(59,130,246,0.55)] transition-all"
              >
                <Download size={16} />
                Download JSON
              </button>
              <button
                type="button"
                onClick={handleCopyExport}
                className={`inline-flex items-center gap-2 rounded-lg border border-blue-400/30 px-4 py-2 text-sm font-semibold transition-all ${
                  copyStatus === 'copied'
                    ? 'bg-emerald-500/20 text-emerald-200'
                    : copyStatus === 'error'
                      ? 'bg-rose-500/20 text-rose-200'
                      : 'bg-slate-900/40 text-blue-100 hover:bg-slate-800/60'
                }`}
              >
                {copyStatus === 'copied' ? <Check size={16} /> : <Copy size={16} />}
                {copyStatus === 'copied'
                  ? 'Copied!'
                  : copyStatus === 'error'
                    ? 'Copy Failed'
                    : 'Copy to Clipboard'}
              </button>
            </div>
            <div className="rounded-lg border border-blue-400/20 bg-slate-950/60">
              <pre className="max-h-[400px] overflow-auto whitespace-pre-wrap p-4 text-xs text-blue-100/90">
                {exportJson}
              </pre>
            </div>
          </div>
        ) : (
          <p className="text-sm text-blue-100/80">Session data is not available to export.</p>
        )}
      </Dialog>
    </>
  );

  return ReactDOM.createPortal(content, document.body);
}
