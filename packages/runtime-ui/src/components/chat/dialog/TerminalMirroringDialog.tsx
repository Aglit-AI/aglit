import { useTypedTranslation } from '@/i18n';
import { useDialogLayout } from '../../Dialog';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { InferToolOutput, LiveStream, ToolInput, TypedToolId } from '@aglit-ai/types';

import type { ExecuteToolOptions, ToolExecutionResult } from '../../../hooks/useToolsAPI';
import { getLatestTerminalText, isTerminalStream, useLiveStreamStore } from '../../../stores/liveStreamStore';
import {
  setPreferredRemoteChatSurface,
  setPreferredRemoteChatTerminalSession,
} from '../../../utils/remoteScopedNavigation';
import type { TerminalSessionDescriptor } from '../../terminal/InteractiveTerminal';
import {
  TerminalSessionHeader,
  type TerminalSessionOption,
} from '../../terminal/TerminalSessionHeader';
import { useStandaloneTerminalStream } from '../../terminal/useStandaloneTerminalStream';
import { TerminalStreamView } from '../live-stream/LazyTerminalStreamView';
import { hasVisibleTerminalText, loadTerminalContent } from '../live-stream/terminalLiveStreamUtils';
import { readTerminalSnapshot } from '../live-stream/terminalSnapshotCache';
import { useTerminalStream } from '../live-stream/useTerminalStream';
import { ChatSurfaceDialog } from './ChatSurfaceDialog';
import { shouldFillParentTerminalOverlay } from './terminalOverlayLayout';

type TerminalMirroringDialogProps = {
  isOpen: boolean;
  isPublicLayout: boolean;
  embedded?: boolean;
  targetSessionId: string | null;
  ensureSessionId?: () => Promise<string | null>;
  employeeId: string | null;
  deviceId?: string | null;
  allowSessionActions: boolean;
  showInfo: (message: string) => void;
  executeTool: <TToolId extends TypedToolId, TArgs extends ToolInput<TToolId>>(
    options: ExecuteToolOptions<TToolId, TArgs>
  ) => Promise<ToolExecutionResult<InferToolOutput<TToolId, TArgs>>>;
  initialTerminalSession?: TerminalSessionDescriptor | null;
  /** Every terminal observed in the chat, including delegated participant sessions. */
  availableTerminalStreams?: readonly LiveStream[];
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
  snapshotPath?: string | null;
  selectedSession: TerminalSessionDescriptor | null;
  onSessionChange: (session: TerminalSessionDescriptor | null) => void;
  onLaunchError?: (error: Error) => void;
  metadata?: Record<string, unknown>;
  employeeId?: string | null;
  mobileEmbedMode?: boolean;
};

const TerminalPtySurface = memo(function TerminalPtySurface({
  title,
  launchTerminal,
  selectedSession,
  snapshotPath,
  onSessionChange,
  onLaunchError,
  metadata,
  employeeId: explicitEmployeeId,
  mobileEmbedMode = false,
}: TerminalPtySurfaceProps) {
  const { isMobilePage, isMobileSheet } = useDialogLayout();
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
    if (session?.employeeId && typeof base.employeeId !== 'string') {
      base.employeeId = session.employeeId;
    } else if (explicitEmployeeId && typeof base.employeeId !== 'string') {
      base.employeeId = explicitEmployeeId;
    }
    return Object.keys(base).length > 0 ? base : null;
  }, [metadata, session?.employeeId, explicitEmployeeId]);

  const isStandalone = !session?.employeeId && !explicitEmployeeId;
  const standaloneState = useStandaloneTerminalStream({
    windowId: isStandalone ? windowId : null,
    enabled: isStandalone && Boolean(session),
  });
  const resolvedEmployeeId = session?.employeeId ?? explicitEmployeeId ?? 'root-agent';
  const regularState = useTerminalStream({
    sessionId,
    streamId,
    terminalSessionId: windowId,
    metadata: resolvedMetadata ?? undefined,
    enabled: !isStandalone && Boolean(session),
    employeeId: resolvedEmployeeId,
  });
  const terminalState = isStandalone ? standaloneState : regularState;
  // Show the text the card already loaded until the PTY stream delivers its own.
  const cachedSnapshot =
    session && !terminalState.content && !terminalState.lastChunk
      ? readTerminalSnapshot(session.sessionId, session.streamId)
      : null;

  // A saved frame can outlive the PTY, including for tabs without a thumbnail.
  const [frame, setFrame] = useState<{ path: string; text: string } | null>(null);
  const needsFrame = terminalState.status !== 'running' && !cachedSnapshot &&
    !terminalState.content && !terminalState.lastChunk;
  useEffect(() => {
    if (!needsFrame || !snapshotPath) return;
    let cancelled = false;
    void loadTerminalContent(snapshotPath).then(text => {
      if (!cancelled && hasVisibleTerminalText(text)) setFrame({ path: snapshotPath, text });
    });
    return () => { cancelled = true; };
  }, [needsFrame, snapshotPath]);
  const savedSnapshot = cachedSnapshot ??
    (needsFrame && frame && frame.path === snapshotPath ? frame.text : null);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col bg-[#1f1f1f]">
      {error ? (
        <div className="flex-none border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-200">
          {error}
        </div>
      ) : null}
      {session && terminalState.status !== 'running' ? (
        <div role="status" className="flex-none border-b border-slate-700 px-4 py-2 text-xs text-slate-300">
          {terminalState.status === 'error'
            ? savedSnapshot
              ? 'Terminal connection unavailable. Showing the last saved output.'
              : 'Terminal connection unavailable.'
            : 'Terminal session ended.'}
        </div>
      ) : null}
      {session ? (
        <TerminalStreamView
          content={savedSnapshot ?? terminalState.content}
          chunk={terminalState.lastChunk}
          chunkRevision={terminalState.lastChunkRevision}
          className="min-h-0 w-full flex-1 px-[max(env(safe-area-inset-left),0.75rem)] pb-[env(safe-area-inset-bottom)] pr-[max(env(safe-area-inset-right),0.75rem)]"
          interactive={terminalState.status === 'running'}
          showHeader={false}
          title={title}
          onInput={terminalState.sendInput}
          onResize={terminalState.resize}
          variant="full"
          autoFocusTerminal={!mobileEmbedMode && !isMobilePage && !isMobileSheet}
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
  isPublicLayout: _isPublicLayout,
  embedded = false,
  targetSessionId,
  ensureSessionId,
  employeeId,
  deviceId,
  allowSessionActions,
  executeTool,
  initialTerminalSession = null,
  availableTerminalStreams = [],
  onBack,
  onClose,
  useUniversalWindowedSizing: _useUniversalWindowedSizing,
}: TerminalMirroringDialogProps) {
  const { t } = useTypedTranslation();
  const [resolvedSessionId, setResolvedSessionId] = useState<string | null>(
    initialTerminalSession?.sessionId ?? targetSessionId
  );
  const [selectedTerminalSession, setSelectedTerminalSession] =
    useState<TerminalSessionDescriptor | null>(initialTerminalSession);
  const terminalSessionRef = useRef<TerminalSessionDescriptor | null>(initialTerminalSession);
  // Remount only for a different chat target, never to reopen an ended descriptor.
  const [terminalLaunchKey, setTerminalLaunchKey] = useState(0);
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
    const streamsByIdentity = new Map<string, LiveStream>();
    for (const stream of [...availableTerminalStreams, ...liveTerminalStreams]) {
      streamsByIdentity.set(`${stream.sessionId}:${stream.streamId}`, stream);
    }
    const descriptors: TerminalSessionOption[] = Array.from(streamsByIdentity.values())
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
          employeeId: stream.employeeId || employeeId,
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
  }, [
    employeeId,
    availableTerminalStreams,
    liveTerminalStreams,
    selectedTerminalSession,
    terminalSessionTargetId,
  ]);

  const selectedTerminalSessionKey = terminalDescriptorKey(selectedTerminalSession);
  const fallbackTerminalSession =
    selectedTerminalSession ?? terminalSessions[0]?.descriptor ?? null;
  const selectedStream = fallbackTerminalSession && [...liveTerminalStreams, ...availableTerminalStreams].find(
    stream => stream.streamId === fallbackTerminalSession.streamId &&
      (stream.sessionId || terminalSessionTargetId) === fallbackTerminalSession.sessionId
  );
  const snapshotPath = selectedStream ? getLatestTerminalText(selectedStream) : null;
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
      }
      return;
    }

    const currentSessionId = terminalSessionRef.current?.sessionId ?? null;
    if (targetSessionId && currentSessionId && currentSessionId !== targetSessionId) {
      terminalSessionRef.current = null;
      setSelectedTerminalSession(null);
      setTerminalLaunchKey(prev => prev + 1);
    }
  }, [
    handleTerminalSessionChange,
    initialTerminalSession,
    initialTerminalSession?.employeeId,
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

    const result = await executeTool({
      toolName: 'p1_terminal',
      args: {
        action: 'open',
        name: dialogTitle,
      },
      employeeId: employeeId ?? undefined,
      deviceId: deviceId ?? undefined,
      sessionId,
      x_aglit_ai_tool_reason: 'Open terminal stream from Console',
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
      employeeId: employeeId ?? null,
    };
    handleTerminalSessionChange(descriptor);
    return descriptor;
  }, [
    dialogTitle,
    employeeId,
    allowSessionActions,
    ensureSessionId,
    executeTool,
    fallbackTerminalSession,
    handleTerminalSessionChange,
    resolvedSessionId,
    t,
    deviceId,
  ]);

  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  if (!isOpen) {
    return null;
  }

  const terminalHeader = (
    <TerminalSessionHeader
      sessions={terminalSessions}
      selectedKey={selectedTerminalSelectionKey}
      getSessionKey={getTerminalSessionKey}
      onSelectSession={handleTerminalSessionKeyChange}
      onBack={onBack}
      compact
      tone={shouldFillParentTerminalOverlay({ embedded }) ? 'dark' : 'light'}
      flush={!embedded}
    />
  );

  if (embedded) {
    return (
      <div className="h-full min-h-0 w-full overflow-hidden bg-slate-950">
        <div className="flex h-full min-h-0 flex-col">
          {terminalHeader}
          <TerminalPtySurface
            key={`remote-terminal-${terminalLaunchKey}-${selectedTerminalSelectionKey}`}
            snapshotPath={snapshotPath}
            launchTerminal={launchTerminal}
            selectedSession={fallbackTerminalSession}
            onSessionChange={handleTerminalSessionChange}
            title={dialogTitle}
            mobileEmbedMode
            metadata={{
              surface: 'remote-device-terminal',
              deviceId,
              userInitiated: true,
              employeeId: employeeId ?? undefined,
            }}
            employeeId={employeeId}
          />
        </div>
      </div>
    );
  }

  return (
    <ChatSurfaceDialog isOpen={true} onClose={handleClose} title={dialogTitle}>
      <div className="flex h-full min-h-0 flex-1 flex-col bg-[#1c1e23]">
        {terminalSessions.length > 1 ? (
          <div className="shrink-0 border-b border-neutral-200 bg-white px-3">{terminalHeader}</div>
        ) : null}
        <div className="min-h-0 min-w-0 flex-1">
          <TerminalPtySurface
            key={`remote-terminal-${terminalLaunchKey}-${selectedTerminalSelectionKey}`}
            snapshotPath={snapshotPath}
            launchTerminal={launchTerminal}
            selectedSession={fallbackTerminalSession}
            onSessionChange={handleTerminalSessionChange}
            title={dialogTitle}
            metadata={{
              surface: 'remote-device-terminal',
              deviceId,
              userInitiated: true,
              employeeId: employeeId ?? undefined,
            }}
            employeeId={employeeId}
          />
        </div>
      </div>
    </ChatSurfaceDialog>
  );
});
