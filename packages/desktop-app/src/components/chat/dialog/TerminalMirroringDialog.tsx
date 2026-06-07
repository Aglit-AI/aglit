import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { InferToolOutput, ToolInput, TypedToolId } from '@aglit-ai/types';
import { MessageCircle, X } from 'lucide-react';

import type { ExecuteToolOptions, ToolExecutionResult } from '../../../hooks/useToolsAPI';
import { isTerminalStream, useLiveStreamStore } from '../../../stores/liveStreamStore';
import {
  setPreferredRemoteChatSurface,
  setPreferredRemoteChatTerminalSession,
} from '../../../utils/remoteScopedNavigation';
import { AnchoredDialog } from '../../AnchoredDialog';
import {
  type TerminalSessionDescriptor,
  type TerminalStreamStatus,
} from '../../terminal/InteractiveTerminal';
import {
  TerminalSessionHeader,
  type TerminalSessionOption,
} from '../../terminal/TerminalSessionHeader';
import { useStandaloneTerminalStream } from '../../terminal/useStandaloneTerminalStream';
import { TerminalStreamView } from '../live-stream/TerminalStreamView';
import { useTerminalStream } from '../live-stream/useTerminalStream';

type TerminalMirroringDialogProps = {
  isOpen: boolean;
  isPublicLayout: boolean;
  embedded?: boolean;
  targetSessionId: string | null;
  ensureSessionId?: () => Promise<string | null>;
  agentId: string | null;
  workspaceId?: string | null;
  allowSessionActions: boolean;
  showInfo: (message: string) => void;
  executeTool: <TToolId extends TypedToolId, TArgs extends ToolInput<TToolId>>(
    options: ExecuteToolOptions<TToolId, TArgs>
  ) => Promise<ToolExecutionResult<InferToolOutput<TToolId, TArgs>>>;
  initialTerminalSession?: TerminalSessionDescriptor | null;
  allowOpenChatButton?: boolean;
  chatOpen?: boolean;
  onOpenChat?: () => void;
  onToggleChat?: () => void;
  onBack?: () => void;
  onClose: () => void;
  useUniversalWindowedSizing: boolean;
};

const terminalDescriptorKey = (descriptor: TerminalSessionDescriptor | null): string | null => {
  if (!descriptor) {
    return null;
  }
  return [descriptor.sessionId, descriptor.streamId, descriptor.terminalSessionId ?? ''].join(':');
};

const GENERIC_TERMINAL_LABELS = new Set(['terminal', 'pty', 'shell']);

const normalizeTerminalLabelCandidate = (streamName?: string | null): string | null => {
  const trimmed = streamName?.trim();
  if (!trimmed) {
    return null;
  }
  if (GENERIC_TERMINAL_LABELS.has(trimmed.toLowerCase())) {
    return null;
  }
  return trimmed;
};

const formatTerminalLabel = (index: number, streamName?: string | null): string => {
  const trimmed = normalizeTerminalLabelCandidate(streamName);
  return trimmed && trimmed.length > 0 ? trimmed : `Terminal ${index + 1}`;
};

const disambiguateTerminalLabels = (sessions: TerminalSessionOption[]): TerminalSessionOption[] => {
  const totalCounts = new Map<string, number>();
  for (const session of sessions) {
    const baseLabel = normalizeTerminalLabelCandidate(session.label);
    if (!baseLabel) {
      continue;
    }
    totalCounts.set(baseLabel, (totalCounts.get(baseLabel) ?? 0) + 1);
  }

  const seenCounts = new Map<string, number>();
  return sessions.map((session, index) => {
    const baseLabel = normalizeTerminalLabelCandidate(session.label);
    if (!baseLabel) {
      return {
        ...session,
        label: `Terminal ${index + 1}`,
      };
    }

    const seen = (seenCounts.get(baseLabel) ?? 0) + 1;
    seenCounts.set(baseLabel, seen);
    return {
      ...session,
      label: totalCounts.get(baseLabel)! > 1 ? `${baseLabel} ${seen}` : baseLabel,
    };
  });
};

type TerminalPtySurfaceProps = {
  title: string;
  launchTerminal: () => Promise<TerminalSessionDescriptor>;
  selectedSession: TerminalSessionDescriptor | null;
  onSessionChange: (session: TerminalSessionDescriptor | null) => void;
  onStatusChange: (status: TerminalStreamStatus) => void;
  onLaunchError?: (error: Error) => void;
  metadata?: Record<string, unknown>;
  agentId?: string | null;
  mobileEmbedMode?: boolean;
};

const TerminalPtySurface = memo(function TerminalPtySurface({
  title,
  launchTerminal,
  selectedSession,
  onSessionChange,
  onStatusChange,
  onLaunchError,
  metadata,
  agentId: explicitAgentId,
  mobileEmbedMode = false,
}: TerminalPtySurfaceProps) {
  const [session, setSession] = useState<TerminalSessionDescriptor | null>(selectedSession);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoLaunchStartedRef = useRef(false);

  const handleLaunch = useCallback(async () => {
    if (launching) {
      return;
    }
    setLaunching(true);
    setError(null);
    try {
      const descriptor = await launchTerminal();
      setSession(descriptor);
      onSessionChange(descriptor);
    } catch (err: any) {
      const message = err?.message || 'Failed to launch terminal session.';
      setError(message);
      onLaunchError?.(err instanceof Error ? err : new Error(message));
    } finally {
      setLaunching(false);
    }
  }, [launchTerminal, launching, onLaunchError, onSessionChange]);

  useEffect(() => {
    if (!selectedSession) {
      return;
    }
    if (
      session?.sessionId === selectedSession.sessionId &&
      session?.streamId === selectedSession.streamId &&
      session?.terminalSessionId === selectedSession.terminalSessionId
    ) {
      return;
    }
    setSession(selectedSession);
  }, [selectedSession, session?.sessionId, session?.streamId, session?.terminalSessionId]);

  useEffect(() => {
    if (autoLaunchStartedRef.current) {
      return;
    }
    autoLaunchStartedRef.current = true;
    void handleLaunch();
  }, [handleLaunch]);

  const sessionId = session?.sessionId ?? '';
  const streamId = session?.streamId ?? '';
  const windowId = session?.terminalSessionId ?? session?.streamId ?? sessionId;

  const resolvedMetadata = useMemo<Record<string, unknown> | null>(() => {
    const base: Record<string, unknown> =
      metadata && typeof metadata === 'object' ? { ...metadata } : {};
    if (session?.agentId && typeof base.agentId !== 'string') {
      base.agentId = session.agentId;
    } else if (explicitAgentId && typeof base.agentId !== 'string') {
      base.agentId = explicitAgentId;
    }
    return Object.keys(base).length > 0 ? base : null;
  }, [metadata, session?.agentId, explicitAgentId]);

  const isStandalone = !session?.agentId && !explicitAgentId;
  const standaloneState = useStandaloneTerminalStream({
    windowId: isStandalone ? windowId : null,
    enabled: isStandalone && Boolean(session),
  });
  const resolvedAgentId = session?.agentId ?? explicitAgentId ?? 'root-agent';
  const regularState = useTerminalStream({
    sessionId,
    streamId,
    terminalSessionId: windowId,
    metadata: resolvedMetadata ?? undefined,
    enabled: !isStandalone && Boolean(session),
    agentId: resolvedAgentId,
  });
  const terminalState = isStandalone ? standaloneState : regularState;

  useEffect(() => {
    if (session) {
      onStatusChange(terminalState.status);
    }
  }, [onStatusChange, session, terminalState.status]);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col bg-[#1f1f1f]">
      {error ? (
        <div className="flex-none border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-200">
          {error}
        </div>
      ) : null}
      {session ? (
        <TerminalStreamView
          content={terminalState.content}
          chunk={terminalState.lastChunk}
          chunkRevision={terminalState.lastChunkRevision}
          className="min-h-0 w-full flex-1 pb-[env(safe-area-inset-bottom)]"
          interactive
          showHeader={false}
          title={title}
          onInput={terminalState.sendInput}
          onResize={terminalState.resize}
          variant="full"
          autoFocusTerminal={!mobileEmbedMode}
        />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center bg-[#1f1f1f] text-xs text-slate-400">
          {launching ? 'Launching terminal...' : 'Start the terminal to begin.'}
        </div>
      )}
    </div>
  );
});

export const TerminalMirroringDialog = memo(function TerminalMirroringDialog({
  isOpen,
  isPublicLayout,
  embedded = false,
  targetSessionId,
  ensureSessionId,
  agentId,
  workspaceId,
  allowSessionActions,
  showInfo,
  executeTool,
  initialTerminalSession = null,
  allowOpenChatButton = false,
  chatOpen = false,
  onOpenChat,
  onToggleChat,
  onBack,
  onClose,
  useUniversalWindowedSizing,
}: TerminalMirroringDialogProps) {
  const { t } = useTypedTranslation();
  const [resolvedSessionId, setResolvedSessionId] = useState<string | null>(
    initialTerminalSession?.sessionId ?? targetSessionId
  );
  const [selectedTerminalSession, setSelectedTerminalSession] =
    useState<TerminalSessionDescriptor | null>(initialTerminalSession);
  const terminalSessionRef = useRef<TerminalSessionDescriptor | null>(initialTerminalSession);
  const [terminalLaunchKey, setTerminalLaunchKey] = useState(0);
  const [terminalStatus, setTerminalStatus] = useState<TerminalStreamStatus | null>(null);
  const terminalSessionTargetId =
    resolvedSessionId ?? targetSessionId ?? initialTerminalSession?.sessionId ?? null;
  const liveTerminalStreamMap = useLiveStreamStore(state =>
    terminalSessionTargetId ? state.streams[terminalSessionTargetId] : null
  );
  const liveTerminalStreams = useMemo(
    () => (liveTerminalStreamMap ? Object.values(liveTerminalStreamMap) : []),
    [liveTerminalStreamMap]
  );

  useEffect(() => {
    setResolvedSessionId(initialTerminalSession?.sessionId ?? targetSessionId);
  }, [initialTerminalSession?.sessionId, targetSessionId]);

  const terminalSessions = useMemo(() => {
    const descriptors: TerminalSessionOption[] = liveTerminalStreams
      .filter(isTerminalStream)
      .map(stream => ({
        label:
          normalizeTerminalLabelCandidate(stream.windowName) ??
          normalizeTerminalLabelCandidate(stream.appName) ??
          '',
        descriptor: {
          sessionId: stream.sessionId || terminalSessionTargetId || '',
          streamId: stream.streamId,
          terminalSessionId: stream.windowId || stream.streamId,
          agentId: stream.agentId || agentId,
        },
        updatedAt: stream.updatedAt ?? stream.timestamp ?? 0,
        status: stream.status ?? null,
      }));
    const byKey = new Map<string, TerminalSessionOption>();
    for (const item of descriptors) {
      const key = terminalDescriptorKey(item.descriptor);
      if (!key || !item.descriptor.sessionId || !item.descriptor.streamId) {
        continue;
      }
      byKey.set(key, item);
    }
    if (selectedTerminalSession) {
      const key = terminalDescriptorKey(selectedTerminalSession);
      if (key && !byKey.has(key)) {
        byKey.set(key, {
          label: formatTerminalLabel(byKey.size, selectedTerminalSession.terminalSessionId),
          descriptor: selectedTerminalSession,
          updatedAt: 0,
          status: null,
        });
      }
    }
    return disambiguateTerminalLabels(
      Array.from(byKey.values()).sort((a, b) => b.updatedAt - a.updatedAt)
    );
  }, [agentId, liveTerminalStreams, selectedTerminalSession, terminalSessionTargetId]);

  const selectedTerminalSessionKey = terminalDescriptorKey(selectedTerminalSession);
  const fallbackTerminalSession =
    selectedTerminalSession ?? terminalSessions[0]?.descriptor ?? null;
  const selectedTerminalSelectionKey =
    selectedTerminalSessionKey ??
    terminalDescriptorKey(terminalSessions[0]?.descriptor ?? null) ??
    '';

  const handleTerminalSessionChange = useCallback(
    (descriptor: TerminalSessionDescriptor | null) => {
      terminalSessionRef.current = descriptor;
      setSelectedTerminalSession(descriptor);
      if (descriptor?.sessionId) {
        setResolvedSessionId(descriptor.sessionId);
        setPreferredRemoteChatSurface(descriptor.sessionId, 'terminal');
        setPreferredRemoteChatTerminalSession(descriptor.sessionId, descriptor);
      }
    },
    []
  );

  useEffect(() => {
    const incomingKey = terminalDescriptorKey(initialTerminalSession);
    const currentKey = terminalDescriptorKey(terminalSessionRef.current);
    if (incomingKey) {
      if (incomingKey !== currentKey) {
        handleTerminalSessionChange(initialTerminalSession);
        setTerminalStatus(null);
      }
      return;
    }

    const currentSessionId = terminalSessionRef.current?.sessionId ?? null;
    if (targetSessionId && currentSessionId && currentSessionId !== targetSessionId) {
      terminalSessionRef.current = null;
      setSelectedTerminalSession(null);
      setTerminalLaunchKey(prev => prev + 1);
      setTerminalStatus(null);
    }
  }, [
    handleTerminalSessionChange,
    initialTerminalSession,
    initialTerminalSession?.agentId,
    initialTerminalSession?.sessionId,
    initialTerminalSession?.streamId,
    initialTerminalSession?.terminalSessionId,
    targetSessionId,
  ]);

  useEffect(() => {
    if (selectedTerminalSession || terminalSessionRef.current || !fallbackTerminalSession) {
      return;
    }
    handleTerminalSessionChange(fallbackTerminalSession);
  }, [fallbackTerminalSession, handleTerminalSessionChange, selectedTerminalSession]);

  const handleTerminalSessionKeyChange = useCallback(
    (value: string) => {
      const option = terminalSessions.find(
        item => terminalDescriptorKey(item.descriptor) === value
      );
      if (!option) {
        return;
      }
      handleTerminalSessionChange(option.descriptor);
    },
    [handleTerminalSessionChange, terminalSessions]
  );

  const getTerminalSessionKey = useCallback(
    (descriptor: TerminalSessionDescriptor) =>
      terminalDescriptorKey(descriptor) ?? descriptor.streamId,
    []
  );

  const dialogTitle = useMemo(() => {
    return t('chat.terminalMirroring.terminal');
  }, [t]);
  const launchTerminal = useCallback(async () => {
    if (terminalSessionRef.current) {
      return terminalSessionRef.current;
    }
    if (fallbackTerminalSession) {
      handleTerminalSessionChange(fallbackTerminalSession);
      return fallbackTerminalSession;
    }
    const sessionId = resolvedSessionId ?? (ensureSessionId ? await ensureSessionId() : null);
    if (!sessionId) {
      throw new Error(t('chat.terminalMirroring.noActiveSessionOpenTerminal'));
    }
    if (!allowSessionActions) {
      throw new Error(t('chat.terminalMirroring.terminalAccessUnavailable'));
    }
    if (resolvedSessionId !== sessionId) {
      setResolvedSessionId(sessionId);
    }

    const shouldResolveWorkspaceAgent =
      typeof workspaceId === 'string' && workspaceId.trim().length > 0;

    const result = await executeTool({
      toolName: 'p1_terminal',
      args: {
        action: 'open',
      },
      agentId: shouldResolveWorkspaceAgent ? undefined : (agentId ?? undefined),
      sessionId,
      workspaceId: shouldResolveWorkspaceAgent ? workspaceId.trim() : undefined,
      x_aglit_ai_tool_reason: 'UI: Open terminal stream',
      userInitiated: true,
    });

    if (!result.success || !result.data) {
      throw new Error(result.error || t('chat.terminalMirroring.unableOpenTerminal'));
    }

    const data = result.data as {
      windowId?: string;
      sessionId?: string;
    };
    const outputSessionId =
      typeof data.sessionId === 'string' && data.sessionId.trim().length > 0
        ? data.sessionId.trim()
        : sessionId;
    const windowId =
      typeof data.windowId === 'string' && data.windowId.trim().length > 0
        ? data.windowId.trim()
        : outputSessionId;

    const descriptor: TerminalSessionDescriptor = {
      sessionId: outputSessionId,
      streamId: windowId,
      terminalSessionId: windowId,
      agentId: agentId ?? null,
    };
    handleTerminalSessionChange(descriptor);
    return descriptor;
  }, [
    agentId,
    allowSessionActions,
    ensureSessionId,
    executeTool,
    fallbackTerminalSession,
    handleTerminalSessionChange,
    resolvedSessionId,
    t,
    workspaceId,
  ]);

  const handleTerminalStatusChange = useCallback((status: TerminalStreamStatus) => {
    setTerminalStatus(status);
    if (status === 'ended' || status === 'completed' || status === 'error') {
      terminalSessionRef.current = null;
      setTerminalLaunchKey(prev => prev + 1);
    }
  }, []);

  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  const handleOpenChat = useCallback(() => {
    if (onOpenChat) {
      onOpenChat();
      return;
    }
    onToggleChat?.();
  }, [onOpenChat, onToggleChat]);

  useEffect(() => {
    if (!terminalStatus || terminalStatus !== 'error') return;
    showInfo(t('chat.terminalMirroring.terminalSessionEndedRestart'));
  }, [showInfo, t, terminalStatus]);

  if (!isOpen || !isPublicLayout) {
    return null;
  }

  const terminalHeaderRightContent =
    allowOpenChatButton && !chatOpen ? (
      <button
        type="button"
        onClick={handleOpenChat}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs font-medium text-slate-100 outline-none transition hover:border-slate-500 hover:bg-slate-800 focus:ring-2 focus:ring-sky-400/20"
        title="Open chat"
        aria-label="Open chat"
      >
        <MessageCircle className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Chat</span>
      </button>
    ) : null;

  const terminalHeader = (
    <TerminalSessionHeader
      sessions={terminalSessions}
      selectedKey={selectedTerminalSelectionKey}
      getSessionKey={getTerminalSessionKey}
      onSelectSession={handleTerminalSessionKeyChange}
      onBack={onBack}
      rightContent={terminalHeaderRightContent}
      compact
    />
  );

  if (embedded) {
    return (
      <div className="h-full min-h-0 w-full overflow-hidden bg-slate-950">
        <div className="flex h-full min-h-0 flex-col">
          {terminalHeader}
          <TerminalPtySurface
            key={`remote-terminal-${terminalLaunchKey}`}
            launchTerminal={launchTerminal}
            selectedSession={fallbackTerminalSession}
            onSessionChange={handleTerminalSessionChange}
            title={dialogTitle}
            onStatusChange={handleTerminalStatusChange}
            mobileEmbedMode
            metadata={{
              surface: 'remote-device-terminal',
              userInitiated: true,
              agentId: agentId ?? undefined,
            }}
            agentId={agentId}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      className={`${
        useUniversalWindowedSizing ? 'absolute inset-0' : 'fixed inset-0'
      } z-50 flex items-center justify-center bg-slate-950/78 backdrop-blur-[6px] pointer-events-auto`}
      onClick={handleClose}
      onMouseDown={handleClose}
    >
      <div
        className={`relative w-full ${
          useUniversalWindowedSizing
            ? isPublicLayout
              ? 'h-full max-h-full m-0 rounded-none'
              : 'h-full max-h-full m-0 rounded-none'
            : 'w-full h-full m-0'
        } pointer-events-auto`}
        onClick={event => event.stopPropagation()}
        onMouseDown={event => event.stopPropagation()}
        onPointerDown={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={dialogTitle}
      >
        <AnchoredDialog
          isOpen={true}
          onClose={handleClose}
          title=""
          widthClassName="w-full"
          hideHeader
          bodyClassName="relative h-full overflow-hidden p-0"
          className={`h-full border-slate-800 bg-[radial-gradient(circle_at_top,rgba(16,185,129,0.08),transparent_36%),linear-gradient(180deg,rgba(2,6,23,0.92),rgba(2,6,23,0.98))] shadow-[0_36px_100px_-40px_rgba(0,0,0,0.92)] ${
            useUniversalWindowedSizing && !isPublicLayout ? 'rounded-none border-0 shadow-none' : ''
          }`}
        >
          <button
            type="button"
            onClick={event => {
              event.stopPropagation();
              handleClose();
            }}
            onMouseDown={event => event.stopPropagation()}
            onPointerDown={event => event.stopPropagation()}
            className="absolute right-3 top-3 z-50 inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/12 bg-slate-950/72 text-slate-200 shadow-lg backdrop-blur transition hover:border-white/25 hover:bg-slate-900 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/70"
            title="Close terminal"
            aria-label="Close terminal"
          >
            <X className="h-4 w-4" />
          </button>
          <div className="flex h-full min-h-0 flex-col">
            {terminalHeader}
            <TerminalPtySurface
              key={`remote-terminal-${terminalLaunchKey}`}
              launchTerminal={launchTerminal}
              selectedSession={fallbackTerminalSession}
              onSessionChange={handleTerminalSessionChange}
              title={dialogTitle}
              onStatusChange={handleTerminalStatusChange}
              metadata={{
                surface: 'remote-device-terminal',
                userInitiated: true,
                agentId: agentId ?? undefined,
              }}
              agentId={agentId}
            />
          </div>
        </AnchoredDialog>
      </div>
    </div>
  );
});
