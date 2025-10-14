import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { shallow } from 'zustand/shallow';
import ReactDOM from 'react-dom';

import {
  AgentConfig,
  SessionConversation,
  SessionPausedAction
} from '@aglit-ai/types';
import {
  Bot,
  X
} from 'lucide-react';

import api from '../../hooks/api';
import { useAudioRecorder } from '../../hooks/useAudioRecorder';
import { useAgentStore } from '../../stores/agentStore';
import { DelegationRecord } from '../../stores/delegationStore';
import { usePageStore } from '../../stores/pageStore';
import { useSessionStreamingStore } from '../../stores/sessionStreamingStore';
import { MCPTool } from '../../types/toolTypes';
import { getAssetPath } from '../../utils/assets';
import { dedupeToolExecutions } from '../../utils/toolExecutionUtils';
import type { BuilderHighlight } from '../LiveTestPanel';
import { SessionScreenCard, SessionScreenMedia } from '../ToolActivityPanel';
import { SessionFollowUpPanel } from './SessionFollowUpPanel';
import { SessionViewerExportDialog } from './SessionViewerExportDialog';
import { SessionViewerHeader } from './SessionViewerHeader';
import { SessionViewerLiveStreamModal } from './SessionViewerLiveStreamModal';
import { SessionViewerSidebar } from './SessionViewerSidebar';
import { SessionTimelineItem, SessionViewerTimeline } from './SessionViewerTimeline';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';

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

interface SecurityProfileSummary {
  id: string;
  name?: string | null;
  type: 'browser' | 'container';
  runtime?: string | null;
  executionMode?: string | null;
  isDefault?: boolean;
}

const browserProfileCache = new Map<string, SecurityProfileSummary>();
const containerProfileCache = new Map<string, SecurityProfileSummary>();

const DEFAULT_BROWSER_PROFILE_SUMMARY: SecurityProfileSummary = {
  id: 'browser-profile-no-sandbox',
  name: 'Default (No Sandbox)',
  type: 'browser',
  isDefault: true,
};

const DEFAULT_CONTAINER_PROFILE_SUMMARY: SecurityProfileSummary = {
  id: 'terminal-profile-no-sandbox',
  name: 'Default (No Sandbox)',
  type: 'container',
  isDefault: true,
};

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
  onPublishSession?: () => void;
  publishLoading?: boolean;
  disablePublish?: boolean;
  onEvaluateSession?: () => void;
  evaluateLoading?: boolean;
  disableEvaluate?: boolean;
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
  onPublishSession,
  publishLoading = false,
  disablePublish = false,
  onEvaluateSession,
  evaluateLoading = false,
  disableEvaluate = false,
}: SessionViewerDialogProps) {
  const [expandedTools, setExpandedTools] = useState<Set<number>>(new Set());
  const [expandedArgs, setExpandedArgs] = useState<Set<number>>(new Set());
  const [collapsedMessages, setCollapsedMessages] = useState<Record<string, boolean>>({});
  const [isExportDialogOpen, setIsExportDialogOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const [securityProfiles, setSecurityProfiles] = useState<{
    browser?: SecurityProfileSummary;
    container?: SecurityProfileSummary;
  }>({});
  const agents = useAgentStore(state => state.agents);

  // Audio recording
  const { recordingState, startRecording, stopRecording, cancelRecording, setProcessing, setIdle } =
    useAudioRecorder();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const agentSecurityDefaults = useMemo(() => {
    if (!session?.agentId) {
      return { browserProfileId: null as string | null, containerProfileId: null as string | null };
    }
    const agent = agents.find(item => item.id === session.agentId);
    return {
      browserProfileId: agent?.securityConfig?.browserProfileId || null,
      containerProfileId: agent?.securityConfig?.terminalProfileId || null,
    };
  }, [agents, session?.agentId]);

  const resolvedBrowserProfileId = useMemo(() => {
    const metadataValue = session?.metadata?.profiles?.browserProfileId;
    if (typeof metadataValue === 'string' && metadataValue.trim().length > 0) {
      return metadataValue.trim();
    }
    return agentSecurityDefaults.browserProfileId;
  }, [agentSecurityDefaults.browserProfileId, session?.metadata?.profiles?.browserProfileId]);

  const resolvedContainerProfileId = useMemo(() => {
    const metadataValue = session?.metadata?.profiles?.terminalProfileId;
    if (typeof metadataValue === 'string' && metadataValue.trim().length > 0) {
      return metadataValue.trim();
    }
    return agentSecurityDefaults.containerProfileId;
  }, [agentSecurityDefaults.containerProfileId, session?.metadata?.profiles?.terminalProfileId]);

  useEffect(() => {
    if (!session) {
      setSecurityProfiles({});
      return;
    }

    const browserProfileId = resolvedBrowserProfileId;
    const containerProfileId = resolvedContainerProfileId;

    let cancelled = false;

    const fetchProfiles = async () => {
      const nextState: {
        browser?: SecurityProfileSummary;
        container?: SecurityProfileSummary;
      } = {};

      if (browserProfileId) {
        const cacheKey = browserProfileId;
        let summary = browserProfileCache.get(cacheKey);
        if (!summary) {
          try {
            const response = await api.call<{ profile?: { id: string; name?: string | null } }>({
              method: 'GET',
              path: `/browser-profiles/${encodeURIComponent(browserProfileId)}`,
            });
            const profile = response.profile;
            summary = {
              id: browserProfileId,
              name: profile?.name ?? browserProfileId,
              type: 'browser',
              isDefault: false,
            };
          } catch (error) {
            console.warn('⚠️ [SessionViewerDialog] Failed to load browser profile summary:', error);
            summary = {
              id: browserProfileId,
              name: browserProfileId,
              type: 'browser',
              isDefault: false,
            };
          }
          browserProfileCache.set(cacheKey, summary);
        } else {
          summary = {
            id: summary.id,
            name: summary.name,
            type: 'browser',
            isDefault: false,
          };
          browserProfileCache.set(cacheKey, summary);
        }
        nextState.browser = summary;
      } else {
        nextState.browser = { ...DEFAULT_BROWSER_PROFILE_SUMMARY };
      }

      if (containerProfileId) {
        const cacheKey = containerProfileId;
        let summary = containerProfileCache.get(cacheKey);
        if (!summary) {
          try {
            const response = await api.call<{
              profile?: {
                id: string;
                name?: string | null;
                settings?: {
                  securitySettings?: {
                    containerRuntime?: string | null;
                    executionMode?: string | null;
                  };
                  sandbox?: {
                    containerRuntime?: string | null;
                    executionMode?: string | null;
                  };
                };
              };
            }>({
              method: 'GET',
              path: `/terminals/profiles/${encodeURIComponent(containerProfileId)}`,
            });
            const profile = response.profile;
            const security =
              profile?.settings?.securitySettings || profile?.settings?.sandbox || {};
            summary = {
              id: containerProfileId,
              name: profile?.name ?? containerProfileId,
              runtime: security.containerRuntime ?? null,
              executionMode: security.executionMode ?? null,
              type: 'container',
              isDefault: false,
            };
          } catch (error) {
            console.warn('⚠️ [SessionViewerDialog] Failed to load container profile summary:', error);
            summary = {
              id: containerProfileId,
              name: containerProfileId,
              runtime: null,
              executionMode: null,
              type: 'container',
              isDefault: false,
            };
          }
        } else {
          summary = {
            id: summary.id,
            name: summary.name,
            runtime: summary.runtime ?? null,
            executionMode: summary.executionMode ?? null,
            type: 'container',
            isDefault: false,
          };
        }
        containerProfileCache.set(cacheKey, summary);
        nextState.container = summary;
      } else {
        nextState.container = { ...DEFAULT_CONTAINER_PROFILE_SUMMARY };
      }

      if (!cancelled) {
        setSecurityProfiles(nextState);
      }
    };

    void fetchProfiles();

    return () => {
      cancelled = true;
    };
  }, [resolvedBrowserProfileId, resolvedContainerProfileId, session]);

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
  const storeLiveStreams = useSessionStreamingStore(
    useCallback(state => (sessionId ? state.liveStreams[sessionId] : undefined), [sessionId])
  );
  const updateLiveStream = useSessionStreamingStore(state => state.updateLiveStream);

  const persistentStreams = useMemo(
    () => (storeLiveStreams ? Object.values(storeLiveStreams) : []),
    [storeLiveStreams]
  );

  const hasActivePersistentStream = useMemo(
    () =>
      persistentStreams.some(
        stream => stream && stream.status !== 'ended' && stream.status !== 'error'
      ),
    [persistentStreams]
  );

  const storeHasStream = hasActivePersistentStream || Boolean(streamingEntry?.streamId);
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

  const mergedLiveStreamDescriptors = useMemo<LiveStreamDescriptor[]>(() => {
    const descriptors: LiveStreamDescriptor[] = [];

    if (persistentStreams.length > 0) {
      for (const stream of persistentStreams) {
        if (!stream) continue;
        const media =
          stream.media?.kind === 'text'
            ? {
                kind: 'text' as const,
                text: stream.media.text,
                label: stream.media.label ?? stream.title ?? null,
                format: stream.media.format,
              }
            : stream.media?.kind === 'image' || stream.media?.kind === 'video'
              ? {
                  kind: stream.media.kind,
                  src: stream.media.src,
                  mimeType: stream.media.mimeType,
                  label: stream.media.label,
                }
              : undefined;

        descriptors.push({
          id: stream.streamId,
          title: stream.title || 'Live Stream',
          kind:
            stream.media?.kind === 'text'
              ? 'terminal'
              : stream.toolName?.includes('browser')
                ? 'browser'
                : undefined,
          status: stream.status === 'ended' ? 'done' : stream.status ?? 'running',
          media: media ?? null,
          lastUpdated: stream.updatedAt,
          description: stream.toolName ? `Latest from ${stream.toolName}` : null,
        });
      }
    }

    if (liveStreams && liveStreams.length > 0) {
      descriptors.push(...liveStreams);
    }

    return descriptors;
  }, [persistentStreams, liveStreams]);

  const liveStreamScreens = useMemo<SessionScreenCard[]>(() => {
    if (!mergedLiveStreamDescriptors || mergedLiveStreamDescriptors.length === 0) {
      return [];
    }

    const screens = mergedLiveStreamDescriptors
      .filter(stream => stream && typeof stream.id === 'string')
      .map(stream => {
        const rawId = stream.id;
        const cardId = rawId.startsWith('live:') ? rawId : `live:${rawId}`;
        const timestampRaw =
          typeof stream.lastUpdated === 'number' ? stream.lastUpdated : Date.now();
        const timestamp = new Date(Number.isFinite(timestampRaw) ? timestampRaw : Date.now());
        const media = stream.media ?? undefined;
        const normalizedStreamId = stream.streamId || rawId;
        const isTerminalStream =
          stream.toolName === 'terminal' ||
          (stream.media?.kind === 'text' &&
            (stream.media.format === 'ansi' || normalizedStreamId.includes(':terminal')));
        const resolvedKind = isTerminalStream
          ? 'terminal'
          : stream.toolName?.includes('browser')
            ? 'browser'
            : stream.kind ?? 'browser';
        return {
          id: cardId,
          title: stream.title || (resolvedKind === 'terminal' ? 'Terminal Stream' : 'Browser Stream'),
          kind: resolvedKind as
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
          description:
            stream.description ??
            (resolvedKind === 'terminal'
              ? 'Live terminal activity.'
              : 'Latest browser stream.'),
          thumbnail: media ?? undefined,
          media: media ?? undefined,
          streamId: rawId,
          isLive: stream.status !== 'ended' && stream.status !== 'error',
          lastUpdatedAt: stream.lastUpdated ?? timestamp.getTime(),
        } as SessionScreenCard;
      });

    return screens;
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

      const streamKey = rawId || cardId?.replace(/^live:/, '') || '';

      if (onCloseStream && streamKey) {
        onCloseStream(streamKey);
      } else if (sessionId) {
        const storeState = useSessionStreamingStore.getState();
        if (streamKey) {
          const existing = storeState.liveStreams[sessionId]?.[streamKey];
          if (existing) {
            updateLiveStream(sessionId, {
              ...existing,
              status: 'ended',
              updatedAt: Date.now(),
            });
          }
        } else {
          const sessionStreams = storeState.liveStreams[sessionId];
          if (sessionStreams) {
            Object.values(sessionStreams).forEach(existing => {
              if (!existing) return;
              updateLiveStream(sessionId, {
                ...existing,
                status: 'ended',
                updatedAt: Date.now(),
              });
            });
          }
        }
      }

      if (!streamId || (cardId && cardId === liveStreamModalId)) {
        setIsLiveStreamModalOpen(false);
        setLiveStreamModalId(null);
      }
    },
    [onCloseStream, sessionId, liveStreamScreens, liveStreamModalId, updateLiveStream]
  );

  const handleCloseLiveStreamModal = useCallback(() => {
    setIsLiveStreamModalOpen(false);
    setLiveStreamModalId(null);
  }, []);

  const requestProfileNavigation = useProfileNavigationStore(state => state.requestNavigation);
  const setCurrentAgent = useAgentStore(state => state.setCurrentAgent);
  const setCurrentView = usePageStore(state => state.setCurrentView);

  const handleSecurityProfileNavigate = useCallback(
    (type: 'browser' | 'container', profileId: string) => {
      if (!profileId) {
        return;
      }

      requestProfileNavigation({
        type,
        profileId,
        createdAt: Date.now(),
      });
      onClose();
      setCurrentView(type === 'browser' ? 'browser' : 'container');
    },
    [onClose, requestProfileNavigation, setCurrentView]
  );

  const agentDetails = useMemo(() => {
    if (!session?.agentId) {
      return { picture: null, version: null, toolNames: [] as string[] };
    }
    const agent = agents.find(item => item.id === session.agentId);
    const seen = new Set<string>();
    const toolNames =
      agent && Array.isArray(agent.toolIds)
        ? agent.toolIds
            .map(toolId => {
              const metadataName =
                agent.toolIdToAgentSpecificToolContext?.[toolId]?.toolMetadata?.name;
              const candidate =
                typeof metadataName === 'string' && metadataName.trim().length > 0
                  ? metadataName.trim()
                  : toolId;
              return candidate?.trim() ?? '';
            })
            .filter(name => {
              if (!name) {
                return false;
              }
              if (seen.has(name)) {
                return false;
              }
              seen.add(name);
              return true;
            })
        : [];

    return {
      picture: agent?.picture ?? null,
      version: typeof agent?.version === 'number' ? agent.version : null,
      toolNames,
    };
  }, [agents, session?.agentId]);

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

        <div className="relative w-[98vw] max-w-7xl h-[80vh] max-h-[80vh] overflow-hidden rounded-2xl">
          <div className="flex h-full w-full flex-col gap-3 overflow-y-auto lg:flex-row lg:items-stretch lg:justify-center lg:overflow-hidden">
            <div className="flex w-full min-h-0 lg:w-[82%] lg:min-w-0 lg:max-w-[calc(0.82*98vw)]">
              <div className="rounded-2xl border border-slate-700 bg-slate-900/90 shadow-2xl flex flex-1 min-h-0 flex-col overflow-hidden">
                <SessionViewerHeader
                  session={session}
                  providerLabel={providerLabel}
                  modelLabel={modelLabel}
                  onAgentClick={handleAgentClick}
                  onOpenExportDialog={() => setIsExportDialogOpen(true)}
                  canExport={Boolean(exportJson)}
                  formatTimestamp={formatTimestamp}
                  hideActionButtons={Boolean(hideActionButtons)}
                  showImproveAgentButton={Boolean(showImproveAgentButton)}
                  isDefaultAgent={Boolean(isDefaultAgent)}
                  onRequestAgentImprovement={onRequestAgentImprovement}
                  defaultImproveStartDirectory={computedDefaultImproveStartDirectory ?? null}
                  enhancementSummary={enhancementSummary ?? null}
                  getProviderIcon={getProviderIcon}
                  agentPicture={agentDetails.picture}
                  agentVersionOverride={agentDetails.version}
                  agentToolNames={agentDetails.toolNames}
                  securityProfiles={securityProfiles}
                  onNavigateToSecurityProfile={handleSecurityProfileNavigate}
                  onPublishSession={onPublishSession}
                  onEvaluateSession={onEvaluateSession}
                  publishDisabled={disablePublish}
                  publishLoading={publishLoading}
                  evaluateDisabled={disableEvaluate}
                  evaluateLoading={evaluateLoading}
                />

                {/* Content */}
                <div className="flex-1 min-h-0 flex flex-col gap-4 p-4 sm:p-6">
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
                    <div className="flex-1 min-h-0 flex flex-col">
                      <SessionViewerTimeline
                        items={filteredTimeline}
                        session={session}
                        latestAssistantMessage={latestAssistantMessage}
                        collapsedMessages={collapsedMessages}
                        onToggleMessageCollapsed={toggleMessageCollapsed}
                        expandedTools={expandedTools}
                        expandedArgs={expandedArgs}
                        onToggleToolExpanded={toggleToolExpanded}
                        onToggleArgsExpanded={toggleArgsExpanded}
                        pendingToolApproval={pendingToolApproval}
                        onApproveTool={onApproveTool}
                        onRejectTool={onRejectTool}
                        formatTimestamp={formatTimestamp}
                        isStreaming={isStreaming}
                      />
                    </div>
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
                    onMessageChange={onFollowUpMessageChange!}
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
            <SessionViewerSidebar
              streams={liveStreamScreens}
              onOpenLiveStream={handleOpenLiveStream}
              onCloseLiveStream={handleCloseLiveStream}
              shouldShowLiveTestPanel={shouldShowLiveTestPanel}
              builderHighlights={builderHighlights}
              builderSyncing={builderSyncing}
              onTestTool={onTestTool}
              onTestAgent={onTestAgent}
              examplePhrases={examplePhrases}
              delegationConnections={delegationConnections}
              currentSessionId={currentSessionId}
              onNavigateToSession={onNavigateToSession}
              onClose={onClose}
            />
          </div>
        </div>
      </div>
    </div>
    <SessionViewerLiveStreamModal
      isOpen={isLiveStreamModalOpen}
      modalStream={modalStream}
      onClose={handleCloseLiveStreamModal}
      formatRelativeTime={formatLiveRelativeTime}
    />
    <SessionViewerExportDialog
      isOpen={isExportDialogOpen}
      onClose={() => setIsExportDialogOpen(false)}
      exportJson={exportJson ?? null}
      copyStatus={copyStatus}
      onDownload={handleDownloadExport}
      onCopy={handleCopyExport}
    />
    </>
  );

  return ReactDOM.createPortal(content, document.body);
}
