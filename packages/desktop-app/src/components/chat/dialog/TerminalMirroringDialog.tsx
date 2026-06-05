import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { InferToolOutput, ToolInput, TypedToolId } from '@aglit-ai/types';
import { X } from 'lucide-react';

import type { ExecuteToolOptions, ToolExecutionResult } from '../../../hooks/useToolsAPI';
import { isTerminalStream, useLiveStreamStore } from '../../../stores/liveStreamStore';
import { AnchoredDialog } from '../../AnchoredDialog';
import {
  InteractiveTerminal,
  type TerminalSessionDescriptor,
  type TerminalStreamStatus,
} from '../../terminal/InteractiveTerminal';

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
  onClose: () => void;
  useUniversalWindowedSizing: boolean;
};

const terminalDescriptorKey = (descriptor: TerminalSessionDescriptor | null): string | null => {
  if (!descriptor) {
    return null;
  }
  return [descriptor.sessionId, descriptor.streamId, descriptor.terminalSessionId ?? ''].join(':');
};

const formatTerminalLabel = (index: number, streamName?: string | null): string => {
  const trimmed = streamName?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : `Terminal ${index + 1}`;
};

interface TerminalSessionOption {
  label: string;
  descriptor: TerminalSessionDescriptor;
  updatedAt: number;
  status: string | null;
}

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

  useEffect(() => {
    terminalSessionRef.current = initialTerminalSession;
    setSelectedTerminalSession(initialTerminalSession);
    setTerminalLaunchKey(prev => prev + 1);
    setTerminalStatus(null);
  }, [
    initialTerminalSession?.agentId,
    initialTerminalSession?.sessionId,
    initialTerminalSession?.streamId,
    initialTerminalSession?.terminalSessionId,
    targetSessionId,
  ]);

  const terminalSessions = useMemo(() => {
    const descriptors: TerminalSessionOption[] = liveTerminalStreams
      .filter(isTerminalStream)
      .map(stream => ({
        label: formatTerminalLabel(
          0,
          stream.windowName || stream.appName || stream.windowId || stream.streamId
        ),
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
    return Array.from(byKey.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((item, index) => ({
        ...item,
        label: formatTerminalLabel(index, item.label),
      }));
  }, [agentId, liveTerminalStreams, selectedTerminalSession, terminalSessionTargetId]);

  const selectedTerminalSessionKey = terminalDescriptorKey(selectedTerminalSession);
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
      }
    },
    []
  );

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

  const dialogTitle = useMemo(() => {
    return t('chat.terminalMirroring.terminal');
  }, [t]);

  const launchTerminal = useCallback(async () => {
    if (terminalSessionRef.current) {
      return terminalSessionRef.current;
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

  const terminalHeader =
    terminalSessions.length > 0 ? (
      <div className="flex flex-none items-center gap-2.5 border-b border-slate-800/80 bg-slate-950/95 py-2.5 pl-[max(env(safe-area-inset-left),0.75rem)] pr-[max(env(safe-area-inset-right),0.75rem)] text-xs text-slate-300 sm:pl-5 sm:pr-5">
        <span className="shrink-0 font-semibold uppercase tracking-[0.12em] text-slate-500">
          PTY
        </span>
        <div className="min-w-0 flex-1 overflow-x-auto overscroll-x-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="flex min-w-max items-center gap-2 pr-1">
            {terminalSessions.map(({ label, descriptor, status }) => {
              const key = terminalDescriptorKey(descriptor) ?? descriptor.streamId;
              const selected = key === selectedTerminalSelectionKey;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleTerminalSessionKeyChange(key)}
                  className={`h-9 max-w-[13rem] shrink-0 rounded-md border px-3 text-left text-xs font-medium outline-none transition focus:ring-2 focus:ring-sky-400/20 ${
                    selected
                      ? 'border-sky-400/80 bg-sky-500/15 text-sky-50'
                      : 'border-slate-700/80 bg-slate-900/90 text-slate-200 hover:border-slate-500 hover:bg-slate-800'
                  }`}
                  aria-pressed={selected}
                >
                  <span className="block truncate">{label}</span>
                  {status === 'running' ? (
                    <span className="mt-0.5 block text-[10px] font-semibold uppercase tracking-[0.1em] text-emerald-300">
                      Running
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    ) : null;

  if (embedded) {
    return (
      <div className="h-full min-h-0 w-full overflow-hidden bg-slate-950">
        <div className="flex h-full min-h-0 flex-col pt-[max(env(safe-area-inset-top),0.75rem)]">
          {terminalHeader}
          <InteractiveTerminal
            key={`remote-terminal-${terminalLaunchKey}`}
            className="min-h-0 flex-1"
            launchTerminal={launchTerminal}
            selectedSession={selectedTerminalSession}
            onSessionChange={handleTerminalSessionChange}
            autoLaunch
            title={dialogTitle}
            onStatusChange={handleTerminalStatusChange}
            inline
            showControls={false}
            showWrapper={false}
            showKeyboardPanel
            keyboardPanelPlacement="footer"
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
          <div className="flex h-full min-h-0 flex-col pt-[max(env(safe-area-inset-top),0.75rem)]">
            {terminalHeader}
            <InteractiveTerminal
              key={`remote-terminal-${terminalLaunchKey}`}
              className="min-h-0 flex-1"
              launchTerminal={launchTerminal}
              selectedSession={selectedTerminalSession}
              onSessionChange={handleTerminalSessionChange}
              autoLaunch
              title={dialogTitle}
              onStatusChange={handleTerminalStatusChange}
              inline
              showControls={false}
              showWrapper={false}
              showKeyboardPanel
              keyboardPanelPlacement="footer"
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
