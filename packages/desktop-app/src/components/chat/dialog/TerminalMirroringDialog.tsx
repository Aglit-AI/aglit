import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { InferToolOutput, ToolInput, TypedToolId } from '@aglit-ai/types';
import { X } from 'lucide-react';

import type { ExecuteToolOptions, ToolExecutionResult } from '../../../hooks/useToolsAPI';
import { isTerminalStream, useLiveStreamStore } from '../../../stores/liveStreamStore';
import {
  setPreferredRemoteChatSurface,
  setPreferredRemoteChatTerminalSession,
} from '../../../utils/remoteScopedNavigation';
import { AnchoredDialog } from '../../AnchoredDialog';
import {
  InteractiveTerminal,
  type TerminalSessionDescriptor,
  type TerminalStreamStatus,
} from '../../terminal/InteractiveTerminal';
import {
  TerminalSessionHeader,
  type TerminalSessionOption,
} from '../../terminal/TerminalSessionHeader';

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

const disambiguateTerminalLabels = (
  sessions: TerminalSessionOption[]
): TerminalSessionOption[] => {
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
  const handleToggleChat = onToggleChat ?? (allowOpenChatButton ? onOpenChat : undefined);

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

  useEffect(() => {
    if (!terminalStatus || terminalStatus !== 'error') return;
    showInfo(t('chat.terminalMirroring.terminalSessionEndedRestart'));
  }, [showInfo, t, terminalStatus]);

  if (!isOpen || !isPublicLayout) {
    return null;
  }

  const terminalHeader = (
    <TerminalSessionHeader
      sessions={terminalSessions}
      selectedKey={selectedTerminalSelectionKey}
      getSessionKey={getTerminalSessionKey}
      onSelectSession={handleTerminalSessionKeyChange}
      chatOpen={chatOpen}
      onToggleChat={handleToggleChat}
      compact
    />
  );

  if (embedded) {
    return (
      <div className="h-full min-h-0 w-full overflow-hidden bg-slate-950">
        <div className="flex h-full min-h-0 flex-col">
          {terminalHeader}
          <InteractiveTerminal
            key={`remote-terminal-${terminalLaunchKey}`}
            className="min-h-0 flex-1"
            launchTerminal={launchTerminal}
            selectedSession={fallbackTerminalSession}
            onSessionChange={handleTerminalSessionChange}
            autoLaunch
            title={dialogTitle}
            onStatusChange={handleTerminalStatusChange}
            inline
            showControls={false}
            showWrapper={false}
            showKeyboardPanel
            keyboardPanelPlacement="footer"
            showOpenChatButton={allowOpenChatButton}
            onOpenChat={onOpenChat}
            mobileEmbedMode
            metadata={{
              surface: 'remote-device-terminal',
              userInitiated: true,
              agentId: agentId ?? undefined,
            }}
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
            <InteractiveTerminal
              key={`remote-terminal-${terminalLaunchKey}`}
              className="min-h-0 flex-1"
              launchTerminal={launchTerminal}
              selectedSession={fallbackTerminalSession}
              onSessionChange={handleTerminalSessionChange}
              autoLaunch
              title={dialogTitle}
              onStatusChange={handleTerminalStatusChange}
              inline
              showControls={false}
              showWrapper={false}
              showKeyboardPanel
              keyboardPanelPlacement="footer"
              showOpenChatButton={allowOpenChatButton}
              onOpenChat={onOpenChat}
              metadata={{
                surface: 'remote-device-terminal',
                userInitiated: true,
                agentId: agentId ?? undefined,
              }}
            />
          </div>
        </AnchoredDialog>
      </div>
    </div>
  );
});
