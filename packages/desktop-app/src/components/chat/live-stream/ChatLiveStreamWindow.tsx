import { executeTool } from '@/hooks/useToolsAPI';

import { type CSSProperties, memo, useCallback, useEffect, useMemo, useState } from 'react';

import { type SessionConversation } from '@aglit-ai/types';

import { ChatDialog } from '../dialog/ChatDialog';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import type { LiveStreamWindowBaseProps } from './live-stream-props';
import {
  PREVIEW_HEADER_HEIGHT,
  PREVIEW_HEIGHT,
  PREVIEW_HEIGHT_BORDERLESS,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
} from './live-stream-props';

type ChatLiveStreamWindowProps = LiveStreamWindowBaseProps;

const emptyMessageFallback = 'No messages yet.';

const toMessageText = (value: unknown): string => {
  if (typeof value === 'string') {
    return value.trim();
  }
  return '';
};

const selectLatestMessage = (
  messages: SessionConversation['messages'],
  role: 'user' | 'assistant'
): string => {
  if (!Array.isArray(messages)) {
    return emptyMessageFallback;
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role === role) {
      const content = toMessageText(message.content);
      return content || emptyMessageFallback;
    }
  }
  return emptyMessageFallback;
};

const mergeStreamClassNames = (...values: Array<string | undefined>): string =>
  values.filter(Boolean).join(' ');

export const ChatLiveStreamWindow = memo(function ChatLiveStreamWindow({
  event,
  variant = 'full',
  placement,
  fitPreviewToContent = false,
  showControls = true,
  onClose,
  onMinimize,
  onExpand,
  className,
  zIndex,
  compact,
  borderless = false,
}: ChatLiveStreamWindowProps) {
  const { appName, windowName, windowId, sessionId, agentId, status } = event;
  const isPreview = variant === 'preview';
  const isSidePlacement = placement === 'side' || placement === 'bottom';
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const basePreviewHeight = isSidePlacement ? sideHeight : PREVIEW_HEIGHT;
  // In borderless mode, use a smaller fixed height with no header/footer overhead
  const previewHeight = borderless ? PREVIEW_HEIGHT_BORDERLESS : basePreviewHeight;
  const resolvedSessionId = windowId || sessionId || null;

  const [conversation, setConversation] = useState<SessionConversation | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fetchConversation = useCallback(async () => {
    if (!resolvedSessionId || !agentId) {
      return;
    }
    try {
      setLoading(true);
      setErrorMessage(null);
      const result = await executeTool({
        toolName: 'p1_chat',
        args: {
          action: 'get',
          sessionId: resolvedSessionId,
          agentId,
        },
        x_aglit_tool_reason: 'UI: Fetch chat conversation for live stream window',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to load chat transcript.');
      }
      const nextConversation = (result.data as any)?.conversation ?? null;
      if (nextConversation) {
        // Tool returns conversation type; cast to SessionConversation for compatibility
        setConversation(nextConversation as unknown as SessionConversation);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load chat transcript.';
      setErrorMessage(message);
    } finally {
      setLoading(false);
    }
  }, [agentId, resolvedSessionId]);

  useEffect(() => {
    void fetchConversation();
  }, [fetchConversation]);

  useEffect(() => {
    if (!resolvedSessionId || !agentId) {
      return;
    }
    if (status !== 'running') {
      return;
    }
    const intervalId = window.setInterval(() => {
      void fetchConversation();
    }, 4000);
    return () => window.clearInterval(intervalId);
  }, [agentId, fetchConversation, resolvedSessionId, status]);

  const latestUserMessage = useMemo(
    () => selectLatestMessage(conversation?.messages ?? [], 'user'),
    [conversation?.messages]
  );
  const latestAssistantMessage = useMemo(
    () => selectLatestMessage(conversation?.messages ?? [], 'assistant'),
    [conversation?.messages]
  );

  const title = useMemo(() => {
    const app = appName?.trim() || 'Chat';
    const windowTitle = windowName?.trim() || 'Session';
    return `${app}: ${windowTitle}`;
  }, [appName, windowName]);

  // Preview: rounded-xl, Full: rounded-3xl to match Dialog component
  const containerClasses = isPreview
    ? 'relative rounded-xl border border-slate-800/70 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden flex flex-col'
    : 'flex flex-col overflow-hidden rounded-3xl border border-slate-800/70';

  const containerStyle: CSSProperties = {
    ...(isPreview
      ? { height: `${previewHeight - 10}px`, minHeight: `${previewHeight - 10}px` }
      : {}),
    ...(fitPreviewToContent && isPreview
      ? { width: 'fit-content', maxWidth: '100%' }
      : { width: '100%' }),
    ...(zIndex !== undefined ? { zIndex, position: 'relative' } : {}),
  };

  if (!resolvedSessionId || !agentId) {
    return (
      <div className={mergeStreamClassNames(containerClasses, className)} style={containerStyle}>
        {!borderless && (
          <LiveStreamWindowHeader
            title={title}
            variant={variant}
            status={status}
            showControls={showControls}
            onClose={onClose}
            onMinimize={onMinimize}
            onExpand={onExpand}
            stream={event}
            supportsInteract={false}
          />
        )}
        <div className="flex flex-1 items-center justify-center px-4 text-xs text-slate-400">
          Missing session context.
        </div>
      </div>
    );
  }

  if (!isPreview) {
    return (
      <div className={mergeStreamClassNames(containerClasses, className)} style={containerStyle}>
        {!borderless && (
          <LiveStreamWindowHeader
            title={title}
            variant={variant}
            status={status}
            showControls={showControls}
            onClose={onClose}
            onMinimize={onMinimize}
            onExpand={onExpand}
            stream={event}
            supportsInteract={false}
          />
        )}
        <div className="flex min-h-0 flex-1">
          <ChatDialog
            isOpen
            onClose={() => undefined}
            agentId={agentId}
            initialSession={conversation}
            allowSessionActions={false}
            hideHeader
            layout="public"
            inlineModeOverride
            useCardChrome={false}
            useOverlayChrome={false}
            showInlineLiveStreamDock={false}
            streamPreferencesOverride={{
              app: false,
              browser: false,
              desktop: false,
              terminal: false,
            }}
            containerClassName="h-full"
          />
        </div>
      </div>
    );
  }

  return (
    <div className={mergeStreamClassNames(containerClasses, className)} style={containerStyle}>
      {!borderless && (
        <LiveStreamWindowHeader
          title={title}
          variant={variant}
          status={status}
          showControls={showControls}
          onClose={onClose}
          onMinimize={onMinimize}
          onExpand={onExpand}
          stream={event}
          supportsInteract={false}
        />
      )}
      <div
        className="flex min-h-0 flex-1 flex-col gap-2 px-3 pb-3 pt-2 text-xs text-slate-200"
        style={{
          minHeight: borderless
            ? undefined
            : `calc(${previewHeight - 10}px - ${PREVIEW_HEADER_HEIGHT}px)`,
        }}
      >
        {loading && !conversation ? (
          <div className="flex flex-1 items-center justify-center text-[11px] text-slate-400">
            Loading chat...
          </div>
        ) : errorMessage ? (
          <div className="flex flex-1 items-center justify-center text-[11px] text-amber-200">
            {errorMessage}
          </div>
        ) : (
          <>
            <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 px-2.5 py-2">
              <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">
                Request
              </div>
              <div className="mt-1 text-[12px] leading-snug text-slate-100 line-clamp-3">
                {latestUserMessage}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800/70 bg-slate-950/80 px-2.5 py-2">
              <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">
                Response
              </div>
              <div className="mt-1 text-[12px] leading-snug text-slate-100 line-clamp-3">
                {latestAssistantMessage}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
});
