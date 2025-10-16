import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { AgentConfig, SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';
import api from '../../../hooks/api';
import { useAudioRecorder } from '../../../hooks/useAudioRecorder';
import { useToast } from '../../../hooks/useToast';
import { usePageStore } from '../../../stores/pageStore';
import { dedupeToolExecutions } from '../../../utils/toolExecutionUtils';
import { Dialog } from '../../Dialog';
import type { SessionScreenCard } from '../../ToolActivityPanel';
import { SessionViewerLiveStreamModal } from '../live-stream/SessionViewerLiveStreamModal';
import { LiveStreamDock, type LiveStreamDockPlacement } from '../live-stream/LiveStreamDock';
import { SessionFollowUpPanel } from '../SessionFollowUpPanel';
import { SessionPublishDialog } from '../SessionPublishDialog';
import { SessionViewerExportDialog } from '../SessionViewerExportDialog';
import { SessionViewerTimeline, type SessionTimelineItem } from '../SessionViewerTimeline';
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

function buildTimelineItems(session: SessionConversation | null, hideToolEvents: boolean): SessionTimelineItem[] {
  if (!session) return [];
  const items: SessionTimelineItem[] = [];

  if (session.messages) {
    session.messages.forEach(message => {
      if (message.role === 'system') {
        return;
      }
      items.push({ type: 'message', timestamp: new Date(message.timestamp), data: message });
    });
  }

  if (!hideToolEvents && session.toolExecutions) {
    const dedupedExecutions = dedupeToolExecutions(session.toolExecutions, session.metadata?.provider);
    dedupedExecutions.forEach(execution => {
      items.push({ type: 'tool', timestamp: new Date(execution.timestamp), data: execution });
    });
  }

  items.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  return items;
}

function getLatestAssistantMessage(timeline: SessionTimelineItem[]): SessionConversation['messages'][number] | null {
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
    renderInline = false,
    allowAgentNavigation = true,
    headerVariant = 'default',
  } = props;

  const {
    message,
    setMessage,
    loading,
    agent,
    currentSession,
    examplePhrases,
    streamingOutput,
    pendingToolApproval,
    liveStreams,
    canSend,
    handleApproveTool,
    handleRejectTool,
    handleSendMessage,
    handleExamplePhraseClick,
    resetAndClose,
    abortStreaming,
  } = useSessionDialogController(props);

  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publishAgentConfig, setPublishAgentConfig] = useState<AgentConfig | null>(null);
  const [publishLoading, setPublishLoading] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const { error: showError } = useToast();
  const setCurrentView = usePageStore(state => state.setCurrentView);

  const {
    recordingState,
    startRecording,
    stopRecording,
    setProcessing,
    setIdle,
  } = useAudioRecorder();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const inlineMode = renderInline || Boolean(props.inlineModeOverride);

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
    if (message.trim().length > 0) {
      return false;
    }
    if (streamingOutput && streamingOutput.length > 0) {
      return false;
    }
    return timelineItems.length === 0;
  }, [loading, message, streamingOutput, timelineItems.length]);

  const [collapsedMessages, setCollapsedMessages] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Set<number>>(new Set());
  const [expandedArgs, setExpandedArgs] = useState<Set<number>>(new Set());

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
        const content = typeof message.content === 'string' ? message.content : '';
        let shouldCollapse = isAssistant && content.length > 400;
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

  const formatTimestamp = useCallback((date: Date | string) => DEFAULT_FORMAT_TIMESTAMP(date), []);

  const placeholder = useMemo(() => {
    if (messagePlaceholder) {
      return messagePlaceholder;
    }
    const phrase = examplePhrases.find(item => item && item.trim().length > 0);
    if (phrase) {
      return `Try asking “${phrase.trim()}”`;
    }
    return 'Ask a follow-up question…';
  }, [examplePhrases, messagePlaceholder]);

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
    return {
      exportedAt: new Date().toISOString(),
      provider: providerLabel ?? provider,
      model: modelLabel ?? currentSession.metadata?.model ?? 'default',
      session: currentSession,
      streamingOutput: streamingOutput && streamingOutput.trim().length > 0 ? streamingOutput : undefined,
    };
  }, [currentSession, providerLabel, provider, modelLabel, streamingOutput]);

  const exportJson = useMemo(() => (exportPayload ? JSON.stringify(exportPayload, null, 2) : null), [exportPayload]);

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

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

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

  const streamCards = useMemo(
    () => liveStreams.map(mapLiveStreamEntryToScreenCard),
    [liveStreams]
  );
  const hasLiveStreams = streamCards.length > 0;

  const determineDockPlacement = useCallback((): LiveStreamDockPlacement => {
    if (typeof window === 'undefined') {
      return renderInline ? 'top' : 'side';
    }
    const { innerWidth: width, innerHeight: height } = window;

    if (renderInline) {
      if (width < 1280 || height < 760) {
        return 'top';
      }
      return 'side';
    }

    if (width < 1280 || height < 760) {
      return 'top';
    }
    return 'side';
  }, [renderInline]);

  const [liveStreamDockPlacement, setLiveStreamDockPlacement] = useState<LiveStreamDockPlacement>(() =>
    determineDockPlacement()
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleResize = () => {
      const nextPlacement = determineDockPlacement();
      setLiveStreamDockPlacement(prev => (prev === nextPlacement ? prev : nextPlacement));
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [determineDockPlacement]);

  const showTopLiveStreamDock =
    renderInline && hasLiveStreams && liveStreamDockPlacement === 'top';
  const showSideLiveStreamDock =
    renderInline && hasLiveStreams && liveStreamDockPlacement === 'side';
  const showFloatingDock = !renderInline && hasLiveStreams;
  const reserveSideSpace = showFloatingDock && liveStreamDockPlacement === 'side';

  const sendDisabled = !canSend;

  const [activeStreamCard, setActiveStreamCard] = useState<SessionScreenCard | null>(null);

  const handleOpenLiveStream = useCallback((card: SessionScreenCard) => {
    setActiveStreamCard(card);
  }, []);

  const handleCloseLiveStream = useCallback(() => {
    setActiveStreamCard(null);
  }, []);

  useEffect(() => {
    if (!activeStreamCard) {
      return;
    }
    const updated = liveStreams.find(stream => stream.streamId === activeStreamCard.streamId);
    if (!updated) {
      setActiveStreamCard(null);
      return;
    }
    const updatedCard = mapLiveStreamEntryToScreenCard(updated);
    if (activeStreamCard.lastUpdatedAt !== updatedCard.lastUpdatedAt) {
      setActiveStreamCard(updatedCard);
    }
  }, [activeStreamCard, liveStreams]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
  }, [timelineItems.length, streamingOutput, loading]);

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
  }, [agent?.id, setCurrentView]);

  const mainPanelBaseClasses = 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden';
  const mainPanelDecoratedClasses =
    useOverlayChrome || renderInline
      ? 'border border-slate-700/60 bg-slate-950/90 shadow-[0_35px_120px_rgba(14,84,143,0.45)]'
      : 'bg-slate-950/90 shadow-[0_40px_120px_rgba(15,23,42,0.45)]';
  const mainPanelClassName = `${mainPanelBaseClasses} ${mainPanelDecoratedClasses}`.trim();
  const mainPanelStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (renderInline) {
      return undefined;
    }
    return {
      height: 'calc(100vh - 110px)',
      maxHeight: 'calc(100vh - 110px)',
      minHeight: '640px',
    };
  }, [renderInline]);

  const isPublicChatMode = typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__;

  const mainPanel = (
    <div className={`${mainPanelClassName} relative`} style={mainPanelStyle}>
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

      <div className="flex flex-1 flex-col overflow-hidden">
        {showTopLiveStreamDock ? (
          <LiveStreamDock
            streams={streamCards}
            placement="top"
            onOpenStream={handleOpenLiveStream}
            className="px-4 pt-3 sm:px-3"
            stickyClassName="top-4"
          />
        ) : null}
        <div className="flex flex-1 min-w-0 overflow-hidden">
          <div className="flex flex-1 min-w-0 flex-col">
            <div
              ref={scrollContainerRef}
              className="flex-1 overflow-hidden min-h-[360px] px-1 pb-5 pt-3 sm:px-3 sm:pb-6"
            >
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
                formatTimestamp={formatTimestamp}
                isStreaming={loading}
                agentName={resolvedAgentName}
                agentShortDescription={resolvedAgentDescription}
                examplePhrases={examplePhrases}
                onExamplePhraseSelect={onExamplePhraseSelect}
                showExampleChipsInEmptyState={exampleChipsVisible}
              />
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
          {showSideLiveStreamDock ? (
            <LiveStreamDock
              streams={streamCards}
              placement="side"
              onOpenStream={handleOpenLiveStream}
              className="lg:pl-3"
            />
          ) : null}
        </div>
      </div>

    </div>
  );

  const floatingDock = showFloatingDock ? (
    liveStreamDockPlacement === 'side' ? (
      <div className="pointer-events-none absolute inset-y-10 right-4 flex items-start justify-end">
        <div className="pointer-events-auto w-[280px]">
          <LiveStreamDock
            streams={streamCards}
            placement="side"
            onOpenStream={handleOpenLiveStream}
            className="w-full"
            stickyClassName="top-4"
            forceVisible
          />
        </div>
      </div>
    ) : (
      <div className="pointer-events-none absolute -top-[132px] left-0 right-0 flex justify-start">
        <div className="pointer-events-auto max-w-full px-4 sm:px-6">
          <LiveStreamDock
            streams={streamCards}
            placement="top"
            onOpenStream={handleOpenLiveStream}
            stickyClassName="top-2"
            forceVisible
          />
        </div>
      </div>
    )
  ) : null;

  const dialogContent = (
    <div
      className="relative w-full min-h-0 min-w-0 overflow-visible"
      style={reserveSideSpace ? { paddingRight: '320px' } : undefined}
    >
      {mainPanel}
      {floatingDock}
    </div>
  );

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

  if (renderInline) {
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
        variant="default"
        contentClassName="p-0"
        overlayPaddingClassName="px-2 sm:px-4 py-4"
      >
        {dialogContent}
      </Dialog>

      {publishDialog}
      {exportDialog}
      <SessionViewerLiveStreamModal
        isOpen={Boolean(activeStreamCard)}
        modalStream={activeStreamCard}
        onClose={handleCloseLiveStream}
        formatRelativeTime={formatRelativeStreamTime}
      />
    </>
  );
}

export default SessionDialog;
export type { SessionDialogProps } from './types';
