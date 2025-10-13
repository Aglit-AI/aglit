import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  MessageCircle,
  Sparkles,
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
import { BuilderHighlight, LiveTestPanel } from './LiveTestPanel';
import MarkdownRenderer from './MarkdownRenderer';
import { SessionScreenCard, SessionScreenMedia } from './ToolActivityPanel';
import { SessionFollowUpPanel } from './session-viewer/SessionFollowUpPanel';
import { SessionLiveStreamPreview } from './session-viewer/SessionLiveStreamPreview';
import { SessionViewerHeader } from './session-viewer/SessionViewerHeader';
import { SessionTimelineItem, SessionViewerTimeline } from './session-viewer/SessionViewerTimeline';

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
  streamPreferences?: {
    browser: boolean;
    desktop: boolean;
  };
  onStreamPreferencesChange?: (prefs: { browser: boolean; desktop: boolean }) => void;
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
  streamPreferences,
  onStreamPreferencesChange,
}: SessionViewerDialogProps) {
  const [expandedTools, setExpandedTools] = useState<Set<number>>(new Set());
  const [expandedArgs, setExpandedArgs] = useState<Set<number>>(new Set());
  const [showRawJson, setShowRawJson] = useState<Set<number>>(new Set());
  const [collapsedMessages, setCollapsedMessages] = useState<Record<string, boolean>>({});
  const [isExportDialogOpen, setIsExportDialogOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');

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

  const timelineItems = useMemo<SessionTimelineItem[]>(() => {
    if (!isOpen || !session) {
      return [];
    }

    const items: SessionTimelineItem[] = [];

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

  const browserStreamEnabled = streamPreferences?.browser ?? false;
  const desktopStreamEnabled = streamPreferences?.desktop ?? false;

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

  const handleStreamToggle = useCallback(
    (target: 'browser' | 'desktop') => {
      if (!onStreamPreferencesChange) {
        return;
      }
      const nextBrowser = target === 'browser' ? !browserStreamEnabled : browserStreamEnabled;
      const nextDesktop = target === 'desktop' ? !desktopStreamEnabled : desktopStreamEnabled;
      onStreamPreferencesChange({
        browser: nextBrowser,
        desktop: nextDesktop,
      });
      if (!nextBrowser && target === 'browser') {
        if (onCloseStream && storeLiveStream?.streamId) {
          onCloseStream(storeLiveStream.streamId);
        } else if (sessionId) {
          clearLiveStream(sessionId);
        }
      }
    },
    [
      onStreamPreferencesChange,
      browserStreamEnabled,
      desktopStreamEnabled,
      sessionId,
      clearLiveStream,
      onCloseStream,
      storeLiveStream?.streamId,
    ]
  );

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

                  {session ? (
                    <SessionViewerTimeline
                      items={filteredTimeline}
                      session={session}
                      latestAssistantMessage={latestAssistantMessage}
                      collapsedMessages={collapsedMessages}
                      onToggleMessageCollapsed={toggleMessageCollapsed}
                      expandedTools={expandedTools}
                      expandedArgs={expandedArgs}
                      showRawJson={showRawJson}
                      onToggleToolExpanded={toggleToolExpanded}
                      onToggleArgsExpanded={toggleArgsExpanded}
                      onToggleRawJson={toggleRawJson}
                      pendingToolApproval={pendingToolApproval}
                      onApproveTool={onApproveTool}
                      onRejectTool={onRejectTool}
                      formatTimestamp={formatTimestamp}
                      isStreaming={isStreaming}
                    />
                  ) : null}
                </div>

                {onSendFollowUp && onFollowUpMessageChange ? (
                  <SessionFollowUpPanel
                    providerOptions={followUpProviderOptions}
                    currentProvider={followUpProvider}
                    onProviderChange={onFollowUpProviderChange}
                    isSending={Boolean(isSendingFollowUp)}
                    isStreaming={Boolean(isStreaming)}
                    showUnsafeWarning={Boolean(showUnsafeMessageWarning)}
                    followUpMessage={followUpMessage ?? ''}
                    placeholder={placeholderText}
                    onMessageChange={onFollowUpMessageChange}
                    fileInputRef={fileInputRef}
                    onFileSelect={handleFileSelect}
                    onAttachmentClick={handleAttachmentClick}
                    onAbort={onAbort}
                    onMicrophoneClick={handleMicrophoneClick}
                    recordingState={recordingState}
                    onSendClick={handleSendClick}
                    followUpDisabled={followUpDisabled}
                    followUpHelperText={followUpHelperText}
                  />
                ) : null}
              </div>
            </div>
            <div className="flex w-full flex-col gap-3 lg:w-1/5 lg:flex-shrink-0 lg:min-h-0 lg:h-full">
              {onStreamPreferencesChange ? (
                <div className="rounded-2xl border border-slate-700 bg-slate-900/85 p-4 shadow-inner">
                  <div className="flex items-center justify-between gap-3 px-0.5">
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                      Stream Sources
                    </span>
                    <span className="text-[10px] text-slate-500 flex-shrink-0 whitespace-nowrap">
                      Toggle capture
                    </span>
                  </div>
                  <div className="mt-3 flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={() => handleStreamToggle('browser')}
                      className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs font-semibold uppercase tracking-wide transition ${
                        browserStreamEnabled
                          ? 'border-blue-400/60 bg-blue-500/15 text-blue-100 shadow-[0_0_18px_rgba(59,130,246,0.25)]'
                          : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <span>Browser</span>
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${
                          browserStreamEnabled ? 'bg-blue-300' : 'bg-slate-600'
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleStreamToggle('desktop')}
                      className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs font-semibold uppercase tracking-wide transition ${
                        desktopStreamEnabled
                          ? 'border-purple-400/60 bg-purple-500/15 text-purple-100 shadow-[0_0_18px_rgba(168,85,247,0.25)]'
                          : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <span>Desktop</span>
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${
                          desktopStreamEnabled ? 'bg-purple-300' : 'bg-slate-600'
                        }`}
                      />
                    </button>
                  </div>
                  {desktopStreamEnabled ? (
                    <p className="mt-2 text-[10px] text-slate-500">
                      Desktop streaming support is currently in preview.
                    </p>
                  ) : null}
                </div>
              ) : null}
              {primaryLiveStream ? (
                <SessionLiveStreamPreview
                  stream={primaryLiveStream}
                  onOpen={handleOpenLiveStream}
                  onClose={handleCloseLiveStream}
                />
              ) : (
                <div className="flex h-48 items-center justify-center rounded-2xl border border-slate-700 bg-slate-900/80 text-center text-xs text-slate-400">
                  {browserStreamEnabled
                    ? 'Live browser stream will appear here when the agent launches a browser session.'
                    : 'Browser streaming is disabled for this session.'}
                </div>
              )}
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
