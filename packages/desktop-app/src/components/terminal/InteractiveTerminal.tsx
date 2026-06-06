import { TerminalKeyboardPanel } from '@/components/chat/live-stream/TerminalKeyboardPanel';
import { TerminalStreamView } from '@/components/chat/live-stream/TerminalStreamView';
import { useTerminalStream } from '@/components/chat/live-stream/useTerminalStream';

import { ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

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
  onBack?: () => void;
  transparentHeader?: boolean;
  showKeyboardPanel?: boolean;
  keyboardPanelPlacement?: 'header' | 'footer';
  hideHeaderTitle?: boolean;
  forceTextInputBridge?: boolean;
  showTextInputBridge?: boolean;
  mobileEmbedMode?: boolean;
  showOpenChatButton?: boolean;
  onOpenChat?: () => void;
  onSetStartDirectory?: (sendInput: (data: string) => void) => void;
  selectedSession?: TerminalSessionDescriptor | null;
  onSessionChange?: (session: TerminalSessionDescriptor | null) => void;
}

export const InteractiveTerminal = memo(function InteractiveTerminal({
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
  onBack,
  transparentHeader = false,
  showKeyboardPanel = false,
  keyboardPanelPlacement = 'header',
  hideHeaderTitle = false,
  forceTextInputBridge = false,
  showTextInputBridge = true,
  mobileEmbedMode = false,
  showOpenChatButton = false,
  onOpenChat,
  onSetStartDirectory,
  selectedSession,
  onSessionChange,
}: InteractiveTerminalProps) {
  const [session, setSession] = useState<TerminalSessionDescriptor | null>(null);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasLaunched, setHasLaunched] = useState(false);
  const autoLaunchStartedRef = useRef(false);

  const handleLaunch = useCallback(async () => {
    if (launching || busy) {
      return;
    }
    setLaunching(true);
    setError(null);
    try {
      const descriptor = await launchTerminal();
      setSession(descriptor);
      onSessionChange?.(descriptor);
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
  }, [busy, launchTerminal, launching, onLaunchError, onSessionChange]);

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
    setHasLaunched(true);
  }, [selectedSession, session?.sessionId, session?.streamId, session?.terminalSessionId]);

  useEffect(() => {
    if (!autoLaunch) {
      autoLaunchStartedRef.current = false;
      return;
    }
    if (autoLaunchStartedRef.current) {
      return;
    }
    if (autoLaunch && !hasLaunched && !launching) {
      autoLaunchStartedRef.current = true;
      void handleLaunch();
    }
  }, [autoLaunch, handleLaunch, hasLaunched, launching]);

  const sessionId = session?.sessionId ?? '';
  const streamId = session?.streamId ?? '';
  const windowId = session?.terminalSessionId ?? sessionId;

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
    windowId: isStandalone ? windowId : null,
    enabled: isStandalone && Boolean(session),
  });

  // Use regular stream for agent-tracked terminals
  const resolvedAgentId = session?.agentId ?? explicitAgentId ?? 'root-agent';
  const regularState = useTerminalStream({
    sessionId,
    streamId,
    terminalSessionId: windowId,
    metadata: resolvedMetadata ?? undefined,
    enabled: !isStandalone && Boolean(session),
    agentId: resolvedAgentId,
  });

  // Select the appropriate state based on terminal type
  const terminalState = isStandalone ? standaloneState : regularState;

  useEffect(() => {
    if (onStatusChange && session) {
      onStatusChange(terminalState.status);
    }
  }, [onStatusChange, session, terminalState.status]);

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
      return mobileEmbedMode
        ? 'overflow-hidden flex min-h-0 flex-1 flex-col border-x-0 border-b-0 border-t border-slate-800/60 bg-[#1f1f1f]'
        : `${base} flex h-full min-h-0 flex-col`;
    }
    return `${base} min-h-[220px] h-full max-h-[400px]`;
  }, [inline, mobileEmbedMode, showWrapper]);

  const placeholderClasses = inline
    ? 'flex min-h-[120px] items-center justify-center rounded-xl border border-dashed border-slate-700/70 bg-slate-900/50 text-xs text-slate-400'
    : 'flex min-h-[200px] items-center justify-center rounded-xl border border-dashed border-slate-700/70 bg-slate-900/50 text-xs text-slate-400';
  const showMobilePendingTerminal = mobileEmbedMode && inline && !showWrapper;

  const terminalViewStyle =
    mobileEmbedMode && inline && !showWrapper
      ? { flex: 1, minHeight: 0 }
      : inline && !showWrapper
        ? { height: '100%' }
        : inline
          ? { minHeight: '220px', maxHeight: '400px' }
          : undefined;

  const hasLeadingHeaderContent = Boolean(onBack) || !hideHeaderTitle;
  const showKeyboardPanelInHeader = showKeyboardPanel && keyboardPanelPlacement === 'header';
  const showKeyboardPanelInFooter = showKeyboardPanel && keyboardPanelPlacement === 'footer';
  const shouldShowHeader =
    showControls || Boolean(onBack) || (showKeyboardPanelInHeader && Boolean(session));

  const content = (
    <>
      {shouldShowHeader && (
        <div
          className={`flex items-center gap-3 ${
            hasLeadingHeaderContent ? 'justify-between' : 'justify-end'
          } ${
            mobileEmbedMode
              ? 'relative z-20 flex-none border-b border-slate-800/80 bg-black/95 px-[max(env(safe-area-inset-left),0.9rem)] pb-2 pt-[max(env(safe-area-inset-top),0.75rem)] pr-[max(env(safe-area-inset-right),0.9rem)] backdrop-blur-md'
              : transparentHeader
                ? 'sticky top-0 z-20 bg-slate-950/70 px-[max(env(safe-area-inset-left),0.9rem)] py-[max(env(safe-area-inset-top),0.75rem)] pr-[max(env(safe-area-inset-right),0.9rem)] backdrop-blur-md'
                : ''
          }`}
        >
          <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-slate-200">
            {onBack ? (
              <button
                type="button"
                onClick={onBack}
                className="inline-flex shrink-0 items-center justify-center px-2.5 py-1 text-2xl leading-none text-white drop-shadow-[0_1px_2px_rgba(2,6,23,0.72)] transition hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80"
                aria-label="Go back"
              >
                ‹
              </button>
            ) : null}
            {!hideHeaderTitle ? (
              <>
                <Terminal className="h-4 w-4 shrink-0 text-slate-300" />
                <span className="truncate">{title}</span>
              </>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {showKeyboardPanelInHeader && session ? (
              <TerminalKeyboardPanel
                onSendInput={terminalState.sendInput}
                quickActions={!inline || !showWrapper}
                forceTextInputBridge={forceTextInputBridge}
                showTextInputBridge={showTextInputBridge}
                mobileLayout={mobileEmbedMode}
                showOpenChatButton={showOpenChatButton}
                onOpenChat={onOpenChat}
                onSetStartDirectory={
                  onSetStartDirectory
                    ? () => onSetStartDirectory(terminalState.sendInput)
                    : undefined
                }
              />
            ) : null}
            {showControls ? (
              <button
                type="button"
                onClick={handleLaunch}
                disabled={launching || busy}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-600/60 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/60 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <RefreshCcw className="h-3.5 w-3.5" />
                {launching ? 'Launching…' : restartLabel}
              </button>
            ) : null}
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
            className={
              mobileEmbedMode && inline && !showWrapper
                ? 'h-full flex-grow px-[max(env(safe-area-inset-left),0.75rem)] pb-[env(safe-area-inset-bottom)] pr-[max(env(safe-area-inset-right),0.75rem)]'
                : inline && !showWrapper
                  ? 'h-full flex-grow'
                  : inline
                    ? 'h-full'
                    : undefined
            }
            interactive={!disableInput}
            showHeader={showWrapper || showControls}
            title={title}
            onInput={terminalState.sendInput}
            onResize={terminalState.resize}
            variant={inline && showWrapper ? 'compact' : 'full'}
            autoFocusTerminal={!mobileEmbedMode}
          />
        </div>
      ) : (
        <div
          className={
            showMobilePendingTerminal
              ? 'flex min-h-0 flex-grow flex-col border-t border-slate-800/70 bg-[#1f1f1f]'
              : showWrapper
                ? placeholderClasses
                : 'flex flex-col flex-grow items-center justify-center'
          }
        >
          {showMobilePendingTerminal ? (
            <div className="h-full w-full bg-[#1f1f1f]" />
          ) : launching ? (
            'Launching terminal...'
          ) : (
            'Start the terminal to begin.'
          )}
        </div>
      )}

      {showKeyboardPanelInFooter && session ? (
        <div
          className={
            mobileEmbedMode
              ? 'flex-none border-t border-slate-800/60 bg-slate-950/90 px-[max(env(safe-area-inset-left),0.75rem)] pb-[max(env(safe-area-inset-bottom),0.75rem)] pt-3 pr-[max(env(safe-area-inset-right),0.75rem)]'
              : 'flex-none border-t border-slate-800/60 bg-slate-950/90 px-3 py-3'
          }
        >
          <TerminalKeyboardPanel
            onSendInput={terminalState.sendInput}
            quickActions={!inline || !showWrapper}
            forceTextInputBridge={forceTextInputBridge}
            showTextInputBridge={showTextInputBridge}
            mobileLayout={mobileEmbedMode}
            showOpenChatButton={showOpenChatButton}
            onOpenChat={onOpenChat}
            onSetStartDirectory={
              onSetStartDirectory ? () => onSetStartDirectory(terminalState.sendInput) : undefined
            }
          />
        </div>
      ) : null}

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
});
