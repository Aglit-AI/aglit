import { TerminalStreamView } from '@/components/session-viewer/live-stream/TerminalStreamView';
import { useTerminalStream } from '@/components/session-viewer/live-stream/useTerminalStream';

import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { RefreshCcw, Terminal } from 'lucide-react';

import { useStandaloneTerminalStream } from './useStandaloneTerminalStream';

export type TerminalStreamStatus = 'running' | 'ended' | 'completed' | 'error';

export interface TerminalSessionDescriptor {
  sessionId: string;
  streamId: string;
  terminalSessionId?: string | null;
  agentId?: string | null;
}

interface InteractiveTerminalProps {
  title?: string;
  autoLaunch?: boolean;
  launchTerminal: () => Promise<TerminalSessionDescriptor>;
  instructions?: ReactNode;
  className?: string;
  restartLabel?: string;
  onStatusChange?: (status: TerminalStreamStatus) => void;
  disableInput?: boolean;
  busy?: boolean;
  onLaunchError?: (error: Error) => void;
  footer?: ReactNode;
  metadata?: Record<string, unknown>;
  inline?: boolean;
  agentId?: string | null;
  showControls?: boolean; // Whether to show the header controls (title, refresh button)
  showWrapper?: boolean; // Whether to show the outer wrapper container
}

export function InteractiveTerminal({
  title = 'Terminal',
  autoLaunch = false,
  launchTerminal,
  instructions,
  className,
  restartLabel = 'Restart',
  onStatusChange,
  disableInput = false,
  busy = false,
  onLaunchError,
  footer,
  metadata,
  inline = false,
  agentId: explicitAgentId,
  showControls = true, // Show controls by default for backward compatibility
  showWrapper = true, // Show wrapper by default for backward compatibility
}: InteractiveTerminalProps) {
  const [session, setSession] = useState<TerminalSessionDescriptor | null>(null);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasLaunched, setHasLaunched] = useState(false);

  const handleLaunch = useCallback(async () => {
    if (launching || busy) {
      return;
    }
    setLaunching(true);
    setError(null);
    try {
      const descriptor = await launchTerminal();
      setSession(descriptor);
      setHasLaunched(true);
    } catch (err: any) {
      const message = err?.message || 'Failed to launch terminal session.';
      setError(message);
      if (onLaunchError) {
        onLaunchError(err instanceof Error ? err : new Error(message));
      }
    } finally {
      setLaunching(false);
    }
  }, [busy, launchTerminal, launching, onLaunchError]);

  useEffect(() => {
    if (autoLaunch && !hasLaunched && !launching) {
      void handleLaunch();
    }
  }, [autoLaunch, handleLaunch, hasLaunched, launching]);

  const sessionId = session?.sessionId ?? '';
  const streamId = session?.streamId ?? '';
  const terminalId = session?.terminalSessionId ?? sessionId;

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

  // Detect if this is a standalone terminal (no agent ID)
  const isStandalone = !session?.agentId && !explicitAgentId;

  // Use standalone stream for terminals without agent tracking
  const standaloneState = useStandaloneTerminalStream({
    terminalId: isStandalone ? terminalId : null,
    enabled: isStandalone && Boolean(session),
  });

  // Use regular stream for agent-tracked terminals
  const regularState = useTerminalStream({
    sessionId,
    streamId,
    terminalSessionId: terminalId,
    title,
    metadata: resolvedMetadata ?? undefined,
    enabled: !isStandalone && Boolean(session),
    skipStoreUpdate: inline,
    agentId: session?.agentId ?? explicitAgentId ?? undefined,
  });

  // Select the appropriate state based on terminal type
  const terminalState = isStandalone ? standaloneState : regularState;

  useEffect(() => {
    if (onStatusChange && session) {
      onStatusChange(terminalState.status);
    }
  }, [onStatusChange, session, terminalState.status]);

  const canRestart = Boolean(session) && !launching && !busy;

  const wrapperClasses = useMemo(() => {
    const base =
      'space-y-3 rounded-2xl border border-slate-700/60 bg-slate-950/60 p-4 shadow-inner shadow-slate-900/40';
    return className ? `${base} ${className}` : base;
  }, [className]);

  const terminalCardClasses = useMemo(() => {
    const base = 'overflow-hidden rounded-xl border border-slate-800/60 bg-slate-950/80';
    if (!inline) {
      return base;
    }
    if (!showWrapper) {
      return `${base} flex h-full min-h-[300px] flex-col`;
    }
    return `${base} min-h-[220px] h-full max-h-[400px]`;
  }, [inline, showWrapper]);

  const placeholderClasses = inline
    ? 'flex min-h-[120px] items-center justify-center rounded-xl border border-dashed border-slate-700/70 bg-slate-900/50 text-xs text-slate-400'
    : 'flex min-h-[200px] items-center justify-center rounded-xl border border-dashed border-slate-700/70 bg-slate-900/50 text-xs text-slate-400';

  const terminalViewStyle =
    inline && !showWrapper
      ? { minHeight: '300px', height: '100%' }
      : inline
        ? { minHeight: '220px', maxHeight: '400px' }
        : undefined;

  const content = (
    <>
      {showControls && (
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <Terminal className="h-4 w-4 text-slate-400" />
            <span>{title}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleLaunch}
              disabled={launching || busy}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-600/60 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/60 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCcw className="h-3.5 w-3.5" />
              {launching ? 'Launching…' : restartLabel}
            </button>
          </div>
        </div>
      )}

      {instructions && showControls && (
        <div className="rounded-xl border border-slate-700/60 bg-slate-900/60 px-4 py-3 text-xs text-slate-300">
          {instructions}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          {error}
        </div>
      )}

      {session ? (
        <div className={terminalCardClasses} style={terminalViewStyle}>
          <TerminalStreamView
            content={terminalState.content}
            chunk={terminalState.lastChunk}
            chunkRevision={terminalState.lastChunkRevision}
            className={inline && !showWrapper ? 'h-full flex-grow' : inline ? 'h-full' : undefined}
            interactive={!disableInput}
            showHeader
            title={title}
            onInput={terminalState.sendInput}
            onResize={terminalState.resize}
            variant={inline ? 'compact' : 'full'}
          />
        </div>
      ) : (
        <div
          className={
            showWrapper ? placeholderClasses : 'flex flex-col flex-grow items-center justify-center'
          }
        >
          {launching ? 'Launching terminal…' : 'Start the terminal to begin.'}
        </div>
      )}

      {footer}
    </>
  );

  if (showWrapper) {
    return <div className={wrapperClasses}>{content}</div>;
  }

  if (inline) {
    const inlineBase = 'flex h-full min-h-0 w-full flex-col';
    const inlineClasses = className ? `${inlineBase} ${className}` : inlineBase;
    return <div className={inlineClasses}>{content}</div>;
  }

  if (className) {
    return <div className={className}>{content}</div>;
  }

  return <>{content}</>;
}
