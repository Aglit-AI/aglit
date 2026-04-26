import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';

import { apiClient } from '../../../api/api-client';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { AnchoredDialog } from '../../AnchoredDialog';
import { LiveStreamWindow } from '../live-stream/LiveStreamWindow';
import { getWorkspaceScopedPublicAuthHeaders } from '../live-stream/useWebRtcLiveStreamViewerHelpers';
import { isScopedRemoteChat } from '../live-stream/webRtcLiveStreamShared';
import {
  getWebRtcLiveStreamKey,
  requestWebRtcRetryForStream,
} from '../live-stream/webRtcLiveStreamState';

type DesktopMirroringDialogProps = {
  isOpen: boolean;
  isPublicLayout: boolean;
  activeStream: LiveStream | null;
  interactionBlocked?: boolean;
  visualStreams: LiveStream[];
  attachmentSessionId: string | null;
  targetSessionId: string | null;
  ensureSessionId?: () => Promise<string | null>;
  agentId: string | null;
  allowSessionActions: boolean;
  showInfo: (message: string) => void;
  onClose: () => void;
  onOpenStream: (sessionId: string, streamId: string, source: string) => void;
  useUniversalWindowedSizing: boolean;
};

export const DesktopMirroringDialog = memo(function DesktopMirroringDialog({
  isOpen,
  isPublicLayout,
  activeStream,
  interactionBlocked = false,
  visualStreams,
  attachmentSessionId,
  targetSessionId,
  ensureSessionId,
  agentId,
  allowSessionActions,
  showInfo,
  onClose,
  onOpenStream,
  useUniversalWindowedSizing,
}: DesktopMirroringDialogProps) {
  const { t } = useTypedTranslation();
  const [resolvedSessionId, setResolvedSessionId] = useState<string | null>(targetSessionId);
  const [startingDesktop, setStartingDesktop] = useState(false);
  const [desktopStartStatus, setDesktopStartStatus] = useState<string | null>(null);
  const desktopPlaceholderStream = useMemo(() => {
    const targetSession = resolvedSessionId ?? targetSessionId ?? null;
    const hasVisualFrame = (stream: LiveStream): boolean =>
      Array.isArray(stream.frames) &&
      stream.frames.some(
        frame =>
          frame?.type === 'visual' && typeof frame.path === 'string' && frame.path.trim().length > 0
      );

    const candidates = visualStreams.filter(stream => {
      if (!hasVisualFrame(stream)) {
        return false;
      }
      const streamId = typeof stream.streamId === 'string' ? stream.streamId : '';
      const isDesktopCandidate = stream.appId === 'desktop' || streamId.startsWith('display-');
      if (!isDesktopCandidate) {
        return false;
      }
      if (targetSession && stream.sessionId && stream.sessionId !== targetSession) {
        return false;
      }
      return true;
    });

    return (
      [...candidates].sort((a, b) => {
        const aTs = Math.max(a.updatedAt ?? 0, a.timestamp ?? 0);
        const bTs = Math.max(b.updatedAt ?? 0, b.timestamp ?? 0);
        return bTs - aTs;
      })[0] ?? null
    );
  }, [resolvedSessionId, targetSessionId, visualStreams]);
  const displayStream = activeStream ?? desktopPlaceholderStream;
  const isResolvedSessionId = useCallback((value: string | null | undefined): value is string => {
    if (typeof value !== 'string') {
      return false;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 && !trimmed.startsWith('pending-session-');
  }, []);

  useEffect(() => {
    setResolvedSessionId(targetSessionId);
  }, [targetSessionId]);

  const handleStartDesktop = useCallback(async () => {
    setDesktopStartStatus(t('chat.desktopMirroring.startingDesktopStream'));
    if (!allowSessionActions) {
      setDesktopStartStatus(t('chat.desktopMirroring.desktopAccessUnavailable'));
      showInfo(t('chat.desktopMirroring.desktopAccessUnavailable'));
      return;
    }
    const sessionIdCandidate =
      resolvedSessionId ?? (ensureSessionId ? await ensureSessionId() : null);
    if (!isResolvedSessionId(sessionIdCandidate)) {
      setDesktopStartStatus(t('chat.desktopMirroring.noActiveSessionOpenComputer'));
      return;
    }
    const sessionId = sessionIdCandidate;
    if (resolvedSessionId !== sessionId) {
      setResolvedSessionId(sessionId);
    }
    setStartingDesktop(true);
    if (isPublicLayout) {
      try {
        await getRuntimeAPI().checkAuth(sessionId);
      } catch (error) {
        console.warn('[DesktopMirroringDialog] Failed to refresh public auth before start:', error);
      }
      requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, 'display-1'));
    }
    try {
      const shouldPersistDesktopFrames = isPublicLayout || isScopedRemoteChat();
      const workspaceScopedPublicAuthHeaders = getWorkspaceScopedPublicAuthHeaders();
      const result = await apiClient.call<{
        success?: boolean;
        error?: string;
        streamId?: string;
      }>({
        method: 'POST',
        path: `/chats/${encodeURIComponent(sessionId)}/live-streams/desktop/start`,
        ...(workspaceScopedPublicAuthHeaders ? { headers: workspaceScopedPublicAuthHeaders } : {}),
        body: {
          displayId: 1,
          streamTransport: shouldPersistDesktopFrames ? 'frames' : 'webrtc',
          reason: 'UI: Start desktop stream (dialog)',
          ...(!isPublicLayout && agentId ? { agentId } : {}),
        },
      });
      if (!result?.success) {
        setDesktopStartStatus(result.error || t('chat.desktopMirroring.unableStartDesktopStream'));
        showInfo(result.error || t('chat.desktopMirroring.unableStartDesktopStream'));
      } else {
        onOpenStream(
          sessionId,
          result.streamId && result.streamId.trim().length > 0 ? result.streamId : 'display-1',
          'desktop_mirroring_dialog_start'
        );
        if (result.streamId) {
          requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, result.streamId));
        }
        setDesktopStartStatus(t('chat.desktopMirroring.waitingForDesktopStream'));
      }
    } catch (error) {
      console.warn('[DesktopMirroringDialog] Failed to start desktop stream:', error);
      setDesktopStartStatus(t('chat.desktopMirroring.unableStartDesktopStream'));
      showInfo(t('chat.desktopMirroring.unableStartDesktopStream'));
    } finally {
      setStartingDesktop(false);
    }
  }, [
    agentId,
    allowSessionActions,
    ensureSessionId,
    isResolvedSessionId,
    isPublicLayout,
    resolvedSessionId,
    showInfo,
    onOpenStream,
    t,
  ]);

  useEffect(() => {
    if (!isOpen || activeStream || startingDesktop) return;
    void handleStartDesktop();
  }, [activeStream, handleStartDesktop, isOpen, startingDesktop]);

  if (!isOpen) return null;

  return (
    <div
      className={`${
        useUniversalWindowedSizing ? 'absolute inset-0' : 'fixed inset-0'
      } z-50 flex items-center justify-center bg-slate-950/78 backdrop-blur-[6px] pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pointer-events-auto`}
      onClick={onClose}
      onMouseDown={onClose}
    >
      <div
        className={`relative w-full ${
          useUniversalWindowedSizing
            ? isPublicLayout
              ? 'h-full max-h-[calc(100vh-env(safe-area-inset-top)-env(safe-area-inset-bottom)-1rem)] m-2 rounded-[28px]'
              : 'h-full max-h-full m-0 rounded-none'
            : 'w-[min(92vw,1040px)] h-[min(78vh,720px)] m-4'
        } pointer-events-auto`}
        onClick={event => event.stopPropagation()}
        onMouseDown={event => event.stopPropagation()}
        onPointerDown={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('chat.desktopMirroring.computer')}
      >
        <AnchoredDialog
          isOpen={true}
          onClose={onClose}
          title=""
          widthClassName="w-full"
          hideHeader
          bodyClassName="relative h-full overflow-hidden p-0"
          className={`h-full border-slate-800 bg-[radial-gradient(circle_at_top,rgba(56,189,248,0.08),transparent_36%),linear-gradient(180deg,rgba(2,6,23,0.92),rgba(2,6,23,0.98))] shadow-[0_36px_100px_-40px_rgba(0,0,0,0.92)] ${
            useUniversalWindowedSizing && !isPublicLayout ? 'rounded-none border-0 shadow-none' : ''
          }`}
        >
          {displayStream ? (
            <LiveStreamWindow
              event={displayStream}
              interactionBlocked={interactionBlocked}
              attachmentSessionId={attachmentSessionId ?? undefined}
              variant="full"
              onClose={onClose}
              showControls={true}
              className="h-full w-full rounded-none border-0 bg-transparent shadow-none"
              onOpenStream={onOpenStream}
              availableVisualStreams={visualStreams}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-slate-950 text-slate-200">
              <div className="flex flex-col items-center gap-3 text-center px-6">
                <div className="h-10 w-10 rounded-full border border-slate-700/70 bg-slate-900/70 animate-pulse" />
                <div className="text-sm font-medium">
                  {t('chat.desktopMirroring.startingDesktopStreamEllipsis')}
                </div>
                <div className="text-xs text-slate-400">
                  {t('chat.desktopMirroring.hostCaptureHint')}
                </div>
                {desktopStartStatus ? (
                  <div className="text-xs text-slate-300">{desktopStartStatus}</div>
                ) : null}
                <button
                  type="button"
                  onClick={() => void handleStartDesktop()}
                  disabled={startingDesktop}
                  className="mt-2 rounded-full border border-slate-700/70 bg-slate-900/70 px-4 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-800 disabled:opacity-60"
                >
                  {startingDesktop
                    ? t('chat.desktopMirroring.startingButton')
                    : t('chat.desktopMirroring.retryStart')}
                </button>
              </div>
            </div>
          )}
        </AnchoredDialog>
      </div>
    </div>
  );
});
