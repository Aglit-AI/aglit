import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useState } from 'react';

import type { InferToolOutput, LiveStream, ToolInput, TypedToolId } from '@aglit-ai/types';

import type { ExecuteToolOptions, ToolExecutionResult } from '../../../hooks/useToolsAPI';
import { AnchoredDialog } from '../../AnchoredDialog';
import { LiveStreamWindow } from '../live-stream/LiveStreamWindow';
import {
  getWebRtcLiveStreamKey,
  requestWebRtcRetryForStream,
} from '../live-stream/webRtcLiveStreamState';

type DesktopMirroringDialogProps = {
  isOpen: boolean;
  isPublicLayout: boolean;
  activeStream: LiveStream | null;
  visualStreams: LiveStream[];
  attachmentSessionId: string | null;
  targetSessionId: string | null;
  ensureSessionId?: () => Promise<string | null>;
  agentId: string | null;
  allowSessionActions: boolean;
  showInfo: (message: string) => void;
  executeTool: <TToolId extends TypedToolId, TArgs extends ToolInput<TToolId>>(
    options: ExecuteToolOptions<TToolId, TArgs>
  ) => Promise<ToolExecutionResult<InferToolOutput<TToolId, TArgs>>>;
  onClose: () => void;
  onOpenStream: (sessionId: string, streamId: string, source: string) => void;
  useUniversalWindowedSizing: boolean;
};

export const DesktopMirroringDialog = memo(function DesktopMirroringDialog({
  isOpen,
  isPublicLayout,
  activeStream,
  visualStreams,
  attachmentSessionId,
  targetSessionId,
  ensureSessionId,
  agentId,
  allowSessionActions,
  showInfo,
  executeTool,
  onClose,
  onOpenStream,
  useUniversalWindowedSizing,
}: DesktopMirroringDialogProps) {
  const { t } = useTypedTranslation();
  const [resolvedSessionId, setResolvedSessionId] = useState<string | null>(targetSessionId);
  const [startingDesktop, setStartingDesktop] = useState(false);
  const [desktopStartStatus, setDesktopStartStatus] = useState<string | null>(null);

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
    const sessionId = resolvedSessionId ?? (ensureSessionId ? await ensureSessionId() : null);
    if (!sessionId) {
      setDesktopStartStatus(t('chat.desktopMirroring.noActiveSessionOpenComputer'));
      showInfo(t('chat.desktopMirroring.noActiveSessionOpenComputer'));
      return;
    }
    if (resolvedSessionId !== sessionId) {
      setResolvedSessionId(sessionId);
    }
    setStartingDesktop(true);
    if (isPublicLayout) {
      requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, 'display-1'));
    }
    try {
      const result = await executeTool({
        toolName: 'p1_desktop',
        args: {
          action: 'view',
          appId: 'desktop',
          display: 1,
          visionMode: 'skip',
          fast: true,
          ...(isPublicLayout ? { streamTransport: 'webrtc' } : {}),
        },
        agentId: agentId ?? undefined,
        sessionId,
        x_aglit_ai_tool_reason: 'UI: Start desktop stream (dialog)',
        userInitiated: true,
      });
      if (!result.success) {
        setDesktopStartStatus(result.error || t('chat.desktopMirroring.unableStartDesktopStream'));
        showInfo(result.error || t('chat.desktopMirroring.unableStartDesktopStream'));
      } else {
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
    executeTool,
    isPublicLayout,
    resolvedSessionId,
    showInfo,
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
      } z-50 flex items-center justify-center bg-slate-950/62 backdrop-blur-[3px] pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pointer-events-auto`}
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
          {activeStream ? (
            <LiveStreamWindow
              event={activeStream}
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
