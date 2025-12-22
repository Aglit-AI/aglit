import { type CSSProperties, memo, useCallback, useEffect, useMemo, useState } from 'react';

import { type SessionConversation } from '@aglit-ai/types';

import api from '../../../api/api-client';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import type { LiveStreamWindowBaseProps } from './live-stream-props';
import {
  PREVIEW_HEADER_HEIGHT,
  PREVIEW_HEIGHT,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
} from './live-stream-props';
import { ChatDialog } from '../dialog/ChatDialog';

type ChatLiveStreamWindowProps = LiveStreamWindowBaseProps;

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
}: ChatLiveStreamWindowProps) {
  const { appName, windowName, windowId, sessionId, agentId, status } = event;
  const isPreview = variant === 'preview';
  const isSidePlacement = placement === 'side' || placement === 'bottom';
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const previewHeight = isSidePlacement ? sideHeight : PREVIEW_HEIGHT;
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
      const response = await api.call<{
        success?: boolean;
        conversation?: SessionConversation;
      }>({
        method: 'GET',
        path: `/chats/${encodeURIComponent(resolvedSessionId)}?agentId=${encodeURIComponent(
          agentId
        )}`,
      });
      const nextConversation = response?.conversation ?? null;
      if (nextConversation) {
        setConversation(nextConversation);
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

  const title = useMemo(() => {
    const app = appName?.trim() || 'Chat';
    const windowTitle = windowName?.trim() || 'Session';
    return `${app}: ${windowTitle}`;
  }, [appName, windowName]);

  const containerClasses = isPreview
    ? 'relative rounded-xl border border-slate-800/70 bg-slate-950/85 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden flex flex-col'
    : 'flex flex-col overflow-hidden rounded-2xl bg-slate-950/95 border border-slate-800/70';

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
        <div className="flex flex-1 items-center justify-center px-4 text-xs text-slate-400">
          Missing session context.
        </div>
      </div>
    );
  }

  if (!isPreview) {
    return (
      <div className={mergeStreamClassNames(containerClasses, className)} style={containerStyle}>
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
      <div
        className="flex min-h-0 flex-1"
        style={{ minHeight: `calc(${previewHeight - 10}px - ${PREVIEW_HEADER_HEIGHT}px)` }}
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
            containerClassName="h-full chat-live-stream-preview"
          />
        )}
      </div>
    </div>
  );
});
