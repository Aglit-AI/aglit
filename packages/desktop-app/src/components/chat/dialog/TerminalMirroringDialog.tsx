import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { InferToolOutput, ToolInput, TypedToolId } from '@aglit-ai/types';
import { X } from 'lucide-react';

import type { ExecuteToolOptions, ToolExecutionResult } from '../../../hooks/useToolsAPI';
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
  onClose: () => void;
  useUniversalWindowedSizing: boolean;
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
  onClose,
  useUniversalWindowedSizing,
}: TerminalMirroringDialogProps) {
  const { t } = useTypedTranslation();
  const [resolvedSessionId, setResolvedSessionId] = useState<string | null>(targetSessionId);
  const terminalSessionRef = useRef<TerminalSessionDescriptor | null>(null);
  const [terminalLaunchKey, setTerminalLaunchKey] = useState(0);
  const [terminalStatus, setTerminalStatus] = useState<TerminalStreamStatus | null>(null);

  useEffect(() => {
    setResolvedSessionId(targetSessionId);
  }, [targetSessionId]);

  useEffect(() => {
    terminalSessionRef.current = null;
    setTerminalLaunchKey(prev => prev + 1);
    setTerminalStatus(null);
  }, [targetSessionId]);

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
    terminalSessionRef.current = descriptor;
    return descriptor;
  }, [
    agentId,
    allowSessionActions,
    ensureSessionId,
    executeTool,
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

  if (embedded) {
    return (
      <div className="h-full min-h-0 w-full overflow-hidden bg-slate-950">
        <div className="h-full min-h-0 pt-[max(env(safe-area-inset-top),0.75rem)]">
          <InteractiveTerminal
            key={`remote-terminal-${terminalLaunchKey}`}
            launchTerminal={launchTerminal}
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
          <div className="h-full min-h-0 pt-[max(env(safe-area-inset-top),0.75rem)]">
            <InteractiveTerminal
              key={`remote-terminal-${terminalLaunchKey}`}
              launchTerminal={launchTerminal}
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
