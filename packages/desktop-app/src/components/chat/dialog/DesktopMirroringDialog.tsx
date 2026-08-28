import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import { type LiveStream, RuntimeApiEndpoint } from '@aglit-ai/types';
import { X } from 'lucide-react';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { detectMobileEmbed } from '../../../utils/mobileEmbed';
import { AnchoredDialog } from '../../AnchoredDialog';
import { LiveStreamWindow } from '../live-stream/LiveStreamWindow';
import { canRenderDesktopFramePreview } from '../live-stream/liveStreamSurfaceEligibility';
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
  workspaceId?: string | null;
  deviceId?: string | null;
  allowSessionActions: boolean;
  showInfo: (message: string) => void;
  onClose: () => void;
  onOpenStream: (sessionId: string, streamId: string, source: string) => void;
  useUniversalWindowedSizing: boolean;
  allowOpenChatButton?: boolean;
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
  workspaceId = null,
  deviceId = null,
  allowSessionActions,
  showInfo,
  onClose,
  onOpenStream,
  useUniversalWindowedSizing,
  allowOpenChatButton = false,
}: DesktopMirroringDialogProps) {
  const { t } = useTypedTranslation();
  const [resolvedSessionId, setResolvedSessionId] = useState<string | null>(targetSessionId);
  const [startingDesktop, setStartingDesktop] = useState(false);
  const [desktopStartStatus, setDesktopStartStatus] = useState<string | null>(null);
  const isMobileEmbeddedDialog = isPublicLayout && detectMobileEmbed();
  const desktopPlaceholderStream = useMemo(() => {
    const targetSession = resolvedSessionId ?? targetSessionId ?? null;
    const hasVisualFrame = (stream: LiveStream): boolean =>
      Array.isArray(stream.frames) &&
      stream.frames.some(
        frame =>
          frame?.type === 'visual' && typeof frame.path === 'string' && frame.path.trim().length > 0
      );

    const candidates = visualStreams.filter(stream => {
      if (!canRenderDesktopFramePreview(stream)) {
        return false;
      }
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
  const latestAuditFrameTimestamp = useMemo(() => {
    if (!displayStream?.frames?.length) {
      return undefined;
    }
    for (let index = displayStream.frames.length - 1; index >= 0; index -= 1) {
      const frame = displayStream.frames[index];
      if (frame?.type === 'visual' && Number.isFinite(frame.timestamp)) {
        return frame.timestamp;
      }
    }
    return undefined;
  }, [displayStream]);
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
        await getRuntimeAPI().checkAuth(sessionId, workspaceId ?? undefined);
      } catch (error) {
        console.warn('[DesktopMirroringDialog] Failed to refresh public auth before start:', error);
      }
      requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, 'display-1'));
    }
    const targetAgentId = agentId?.trim();
    if (!targetAgentId) {
      const message = 'Agent ID is required to start desktop streaming.';
      setDesktopStartStatus(message);
      showInfo(message);
      setStartingDesktop(false);
      return;
    }
    try {
      const result = await getRuntimeAPI().requestEndpoint(
        RuntimeApiEndpoint.START_DESKTOP_LIVE_STREAM,
        {
          input: {
            sessionId,
            displayId: 1,
            streamTransport: 'webrtc',
            reason: 'UI: Start desktop stream (dialog)',
            agentId: targetAgentId,
            ...(deviceId ? { deviceId } : {}),
          },
          query: {
            ...(workspaceId ? { workspaceId } : {}),
            ...(deviceId ? { deviceId } : {}),
          },
        }
      );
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
    workspaceId,
    deviceId,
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
      } z-50 flex items-center justify-center bg-slate-950/78 backdrop-blur-[6px] pointer-events-auto`}
      onClick={onClose}
      onMouseDown={onClose}
    >
      {isMobileEmbeddedDialog ? (
        <button
          type="button"
          onClick={event => {
            event.stopPropagation();
            onClose();
          }}
          onMouseDown={event => event.stopPropagation()}
          onPointerDown={event => event.stopPropagation()}
          className="absolute left-[calc(env(safe-area-inset-left)+1rem)] top-[calc(env(safe-area-inset-top)+0.75rem)] z-[999] rounded-full border border-slate-700/70 bg-slate-900/80 px-3 py-1.5 text-xs font-semibold text-slate-100 transition hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
        >
          Back
        </button>
      ) : (
        <button
          type="button"
          onClick={event => {
            event.stopPropagation();
            onClose();
          }}
          onMouseDown={event => event.stopPropagation()}
          onPointerDown={event => event.stopPropagation()}
          className="absolute right-3 top-3 inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-slate-950/90 text-slate-100 shadow-xl backdrop-blur transition hover:border-white/30 hover:bg-slate-900 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
          style={{ zIndex: 999 }}
          title="Close desktop"
          aria-label="Close desktop"
        >
          <X className="h-4 w-4" />
        </button>
      )}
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
        aria-label={t('chat.desktopMirroring.computer')}
      >
        <AnchoredDialog
          isOpen={true}
          onClose={onClose}
          title=""
          widthClassName="w-full"
          hideHeader
          bodyClassName="relative h-full overflow-hidden p-0"
          className={`h-full !border-slate-800 !bg-black text-slate-100 shadow-[0_36px_100px_-40px_rgba(0,0,0,0.92)] ${
            useUniversalWindowedSizing && !isPublicLayout ? 'rounded-none border-0 shadow-none' : ''
          }`}
        >
          {displayStream ? (
            <LiveStreamWindow
              event={displayStream}
              interactionBlocked={interactionBlocked}
              attachmentSessionId={attachmentSessionId ?? undefined}
              signalingSessionId={attachmentSessionId ?? undefined}
              variant="full"
              startFrame={latestAuditFrameTimestamp}
              onClose={onClose}
              showControls={true}
              showAuditFramesByDefault
              allowOpenChatButton={allowOpenChatButton}
              workspaceId={workspaceId}
              deviceId={deviceId}
              className="h-full w-full rounded-none border-0 bg-transparent shadow-none"
              onOpenStream={onOpenStream}
              availableVisualStreams={visualStreams}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-black text-slate-200">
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
