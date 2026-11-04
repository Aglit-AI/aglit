import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { Excalidraw, getNonDeletedElements } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import { Pencil } from 'lucide-react';

import analyticsService from '../../../analytics';
import { useToast } from '../../../hooks/useToast';
import { useAttachmentStorageKey, useAttachmentStore } from '../../../stores/attachmentStore';
import { useSketchStreamStore } from '../../../stores/sketchStreamStore';
import { buildAttachmentFromSketch } from '../shared/chatInputAttachmentUtils';
import { SKETCH_APP_ICON, SKETCH_APP_NAME, SKETCH_WINDOW_NAME } from '../sketch/sketchConstants';
import { LiveStreamWindowFooter, PREVIEW_FOOTER_HEIGHT } from './LiveStreamWindowFooter';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import {
  type LiveStreamWindowBaseProps,
  PREVIEW_HEADER_HEIGHT,
  PREVIEW_HEIGHT_BORDERLESS,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
} from './live-stream-props';

const DEFAULT_EXCALIDRAW_APP_STATE = {
  viewBackgroundColor: '#ffffff',
};

type ExcalidrawApiLike = {
  setActiveTool?: (tool: { type: string }) => void;
  getSceneElements?: () => readonly unknown[];
  getAppState?: () => Record<string, unknown>;
  getFiles?: () => Record<string, unknown>;
  updateScene?: (sceneData: {
    elements?: readonly unknown[];
    appState?: Record<string, unknown> | null;
    collaborators?: Map<string, unknown>;
  }) => void;
  scrollToContent?: (target?: unknown, options?: Record<string, unknown>) => void;
  refresh?: () => void;
};

const getSceneFromStream = (
  stream: LiveStream,
  getScene: (streamId: string) => {
    elements: readonly unknown[];
    appState: Record<string, unknown>;
    files: Record<string, unknown>;
  } | null
) => {
  const scene = getScene(stream.streamId);
  return {
    elements: scene?.elements ?? [],
    appState: scene?.appState ?? DEFAULT_EXCALIDRAW_APP_STATE,
    files: scene?.files ?? {},
  };
};

export interface SketchLiveStreamWindowProps extends LiveStreamWindowBaseProps {}

export const SketchLiveStreamWindow = memo(function SketchLiveStreamWindow({
  event,
  deviceId,
  attachmentSessionId,
  attachmentStorageKey,
  variant = 'full',
  onClose,
  showControls = true,
  className,
  compact,
  borderless = false,
}: SketchLiveStreamWindowProps) {
  const { t } = useTypedTranslation();
  const { info: showInfo, error: showError } = useToast();
  const defaultAttachmentStorageKey = useAttachmentStorageKey(attachmentSessionId ?? event.sessionId ?? '', deviceId);
  const storageKey = attachmentStorageKey ?? defaultAttachmentStorageKey;
  const setPendingAttachment = useAttachmentStore(state => state.setPendingAttachment);
  const getScene = useSketchStreamStore(state => state.getScene);
  const updateScene = useSketchStreamStore(state => state.updateScene);
  const scene = useMemo(() => getSceneFromStream(event, getScene), [event, getScene]);
  const excalidrawApiRef = useRef<ExcalidrawApiLike | null>(null);
  const [isAttaching, setIsAttaching] = useState(false);
  const [previewApiVersion, setPreviewApiVersion] = useState(0);

  const isPreview = variant === 'preview';
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const previewHeight = borderless ? PREVIEW_HEIGHT_BORDERLESS : sideHeight;
  const containerHeight = previewHeight - 10;
  const previewBodyHeight = borderless
    ? containerHeight
    : containerHeight - PREVIEW_HEADER_HEIGHT - PREVIEW_FOOTER_HEIGHT;

  const handleExcalidrawReady = useCallback(
    (api: unknown) => {
      const typedApi = api as ExcalidrawApiLike;
      excalidrawApiRef.current = typedApi;
      if (!isPreview) {
        typedApi.setActiveTool?.({ type: 'freedraw' });
      } else {
        setPreviewApiVersion(prev => prev + 1);
      }
    },
    [isPreview]
  );

  const handleChange = useCallback(
    (elements: readonly unknown[], appState: unknown, files: unknown) => {
      updateScene(event.streamId, {
        elements,
        appState:
          appState && typeof appState === 'object'
            ? (appState as Record<string, unknown>)
            : DEFAULT_EXCALIDRAW_APP_STATE,
        files: files && typeof files === 'object' ? (files as Record<string, unknown>) : {},
      });
    },
    [event.streamId, updateScene]
  );

  const handleAttachSketch = useCallback(() => {
    const normalizedAttachmentSessionId =
      typeof attachmentSessionId === 'string' && attachmentSessionId.trim().length > 0
        ? attachmentSessionId.trim()
        : null;
    const normalizedEventSessionId =
      typeof event.sessionId === 'string' && event.sessionId.trim().length > 0
        ? event.sessionId.trim()
        : null;
    const targetSessionId = normalizedAttachmentSessionId ?? normalizedEventSessionId;
    analyticsService.trackEvent('chat_sketch_attach_clicked', {
      session_id: targetSessionId ?? undefined,
      stream_id: event.streamId,
    });

    if (!targetSessionId) {
      analyticsService.trackEvent('chat_sketch_attach_failed', {
        reason: 'missing_session',
      });
      showError(t('liveStream.sketchWindow.missingSession'));
      return;
    }
    const api = excalidrawApiRef.current;
    if (!api) {
      analyticsService.trackEvent('chat_sketch_attach_failed', {
        session_id: targetSessionId,
        stream_id: event.streamId,
        reason: 'canvas_not_ready',
      });
      showError(t('liveStream.sketchWindow.canvasLoading'));
      return;
    }

    try {
      setIsAttaching(true);
      const elements = api.getSceneElements?.() ?? scene.elements;
      const appState = api.getAppState?.() ?? scene.appState;
      const files = api.getFiles?.() ?? scene.files;
      const canvasId =
        typeof event.windowId === 'string' && event.windowId.trim().length > 0
          ? event.windowId.trim()
          : typeof event.streamId === 'string' && event.streamId.trim().length > 0
            ? event.streamId.trim()
            : `sketch-${Date.now().toString(36)}`;
      const payload = {
        type: 'excalidraw',
        version: 2,
        source: 'aglit-ai/sketch',
        elements,
        appState,
        files,
      };
      const fileName = `${canvasId}.excalidraw`;
      const blob = new Blob([JSON.stringify(payload)], {
        type: 'application/vnd.excalidraw+json',
      });
      const file = new File([blob], fileName, {
        type: 'application/vnd.excalidraw+json',
      });

      const result = buildAttachmentFromSketch(file, {
        streamId: canvasId,
        windowName: event.windowName || SKETCH_WINDOW_NAME,
      });
      if ('error' in result) {
        analyticsService.trackEvent('chat_sketch_attach_failed', {
          session_id: targetSessionId,
          stream_id: event.streamId,
          reason: 'attachment_build_failed',
        });
        showError(result.error ?? t('liveStream.sketchWindow.failedAttach'));
        return;
      }

      setPendingAttachment(storageKey, result.attachment);
      analyticsService.trackEvent('chat_attachment_selected', {
        session_id: targetSessionId,
        source: 'sketch_window',
        attachment_type: 'sketch',
      });
      analyticsService.trackEvent('chat_sketch_attach_succeeded', {
        session_id: targetSessionId,
        stream_id: event.streamId,
      });
      showInfo(t('liveStream.sketchWindow.attachedSuccess'));
      onClose?.();
    } catch (error) {
      console.error('Failed to attach sketch:', error);
      analyticsService.trackEvent('chat_sketch_attach_failed', {
        session_id: targetSessionId,
        stream_id: event.streamId,
        reason: 'unexpected_error',
      });
      showError(t('liveStream.sketchWindow.failedAttachRetry'));
    } finally {
      setIsAttaching(false);
    }
  }, [
    attachmentSessionId,
    storageKey,
    event.sessionId,
    event.streamId,
    event.windowId,
    event.windowName,
    scene.appState,
    scene.elements,
    scene.files,
    setPendingAttachment,
    showError,
    showInfo,
    t,
  ]);

  const containerClasses = [
    'overflow-hidden rounded-xl border border-slate-700/60 bg-slate-900/95 shadow-[0_0_24px_rgba(15,23,42,0.55)]',
    isPreview ? 'w-full' : 'w-full h-full min-h-[420px] flex flex-col',
    className || '',
  ]
    .filter(Boolean)
    .join(' ');

  const previewNonDeletedElements = useMemo(
    () => getNonDeletedElements((scene.elements ?? []) as any),
    [scene.elements]
  );
  const hasPreviewElements = previewNonDeletedElements.length > 0;

  useEffect(() => {
    if (!isPreview) {
      return;
    }

    const api = excalidrawApiRef.current;
    if (!api) {
      return;
    }

    api.updateScene?.({
      elements: scene.elements as any,
      appState: {
        ...DEFAULT_EXCALIDRAW_APP_STATE,
        ...(scene.appState as Record<string, unknown>),
        viewModeEnabled: true,
      },
      collaborators: new Map(),
    });

    if (hasPreviewElements) {
      api.scrollToContent?.(undefined, {
        fitToViewport: true,
        viewportZoomFactor: 0.9,
        animate: false,
      });
    }

    api.refresh?.();
  }, [
    hasPreviewElements,
    isPreview,
    previewApiVersion,
    previewNonDeletedElements,
    scene.appState,
    scene.elements,
  ]);

  if (isPreview) {
    return (
      <div className={containerClasses} style={{ height: previewHeight }}>
        {!borderless ? (
          <LiveStreamWindowHeader
            title={SKETCH_APP_NAME}
            appId={SKETCH_APP_NAME}
            appIcon={SKETCH_APP_ICON}
            windowTitle={event.windowName || SKETCH_WINDOW_NAME}
            variant={variant}
            status={event.status}
            showControls={showControls}
            onClose={onClose}
            stream={event}
          />
        ) : null}
        <div
          className="flex items-center justify-center bg-slate-900/80 text-slate-300"
          style={{ height: previewBodyHeight }}
        >
          {hasPreviewElements ? (
            <div className="sketch-preview-thumb h-full w-full bg-white pointer-events-none">
              <Excalidraw
                excalidrawAPI={handleExcalidrawReady}
                viewModeEnabled
                initialData={{
                  elements: scene.elements as any,
                  appState: {
                    ...DEFAULT_EXCALIDRAW_APP_STATE,
                    ...(scene.appState as any),
                    viewModeEnabled: true,
                  },
                  files: scene.files as any,
                  scrollToContent: true,
                }}
                UIOptions={{
                  canvasActions: {
                    changeViewBackgroundColor: false,
                    clearCanvas: false,
                    export: false,
                    loadScene: false,
                    saveToActiveFile: false,
                    toggleTheme: false,
                    saveAsImage: false,
                  },
                }}
              />
              <style>{`
                .sketch-preview-thumb .App-menu,
                .sketch-preview-thumb .App-bottom-bar,
                .sketch-preview-thumb .scroll-back-to-content {
                  display: none !important;
                }
              `}</style>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm">
              <Pencil size={15} className="text-sky-300" />
              {t('liveStream.sketchWindow.previewLabel')}
            </div>
          )}
        </div>
        {!borderless ? (
          <LiveStreamWindowFooter
            text={t('liveStream.sketchWindow.footerHint')}
            variant={variant}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className={containerClasses}>
      {!borderless ? (
        <LiveStreamWindowHeader
          title={SKETCH_APP_NAME}
          appId={SKETCH_APP_NAME}
          appIcon={SKETCH_APP_ICON}
          windowTitle={event.windowName || SKETCH_WINDOW_NAME}
          variant={variant}
          status={event.status}
          showControls={showControls}
          onClose={onClose}
          stream={event}
          rightContent={
            <button
              type="button"
              onClick={handleAttachSketch}
              disabled={isAttaching}
              className="rounded bg-sky-500/20 px-2 py-1 text-[10px] font-medium text-sky-100 transition-colors hover:bg-sky-500/35 disabled:cursor-not-allowed disabled:opacity-60"
              title={t('liveStream.sketchWindow.attachTitle')}
            >
              {isAttaching
                ? t('liveStream.sketchWindow.attaching')
                : t('liveStream.sketchWindow.attachAction')}
            </button>
          }
        />
      ) : null}
      <div className="min-h-0 flex-1 bg-white p-2">
        <div className="h-full w-full overflow-hidden rounded-lg border border-slate-200">
          <Excalidraw
            excalidrawAPI={handleExcalidrawReady}
            initialData={{
              elements: scene.elements as any,
              appState: {
                ...DEFAULT_EXCALIDRAW_APP_STATE,
                ...(scene.appState as any),
                activeTool: { type: 'freedraw' },
              },
              files: scene.files as any,
            }}
            onChange={handleChange as any}
          />
        </div>
      </div>
    </div>
  );
});
