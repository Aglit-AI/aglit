import { useTypedTranslation } from '@/i18n';

import { type ReactNode, Suspense, lazy, memo, useCallback, useEffect, useMemo, useState } from 'react';

import { LiveStream, type VisualFrame } from '@aglit-ai/types';
import log from 'electron-log/renderer';
import { Loader2, MonitorPlay, Smartphone, Terminal } from 'lucide-react';

import {
  isFileStream,
  isTerminalStream,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { ExpandableSecureImage } from '../../shared/ExpandableSecureMedia';
import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';
import { getVisualStreamType } from './useVisualStreamInteraction';
import { fetchTextWithSignedHeaders } from '../../shared/SecureMedia';
import { StreamFooter } from '../../shared/StreamFooter';
import { ToolPillIcon } from '../shared/ToolPillIcon';
import { useIsTimelineToolPreview } from '../tool-previews/TimelineToolPreviewContext';
import { ToolPreviewHeader, useIsToolPreviewBody } from '../tools/components/ToolPreviewHeader';
import { TerminalStreamView } from './LazyTerminalStreamView';
import { isTerminalTranscriptPath } from './terminalAssetPath';
import { capTerminalContentForVariant } from './terminalContentLimits';
import { hasVisibleTerminalText, resolveTerminalPreviewContent } from './terminalPreviewState';
import { selectBestToolLiveStreamPreviewStream } from './toolLiveStreamPreviewSelection';

export type ClickOverlay = { xPercent: number; yPercent: number };
const FileLiveStreamWindow = lazy(() => import('./FileLiveStreamWindow').then(module => ({ default: module.FileLiveStreamWindow })));

const normalizeTerminalIdentifier = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

interface ToolLiveStreamPreviewProps {
  title?: string;
  frameSrc?: string | null;
  overlay?: ClickOverlay | null;
  streamLabel?: string | null;
  streamSubLabel?: string | null;
  streamIcon?: string | null;
  actionLabel?: string | null;
  reason?: string | null;
  emptyLabel?: string | null;
  /** Result card shown when a closed or unloaded stream has no retained content. */
  emptyFallback?: ReactNode;
  className?: string;
  footer?: ReactNode;
  hideHeader?: boolean;
  headerVariant?: 'default' | 'compact';
  /** Max height for the image (e.g. '120px', '8rem'). If set, constrains the preview size. */
  maxHeight?: string;
  /** Stream ID for resolving frames when frameSrc is not provided */
  streamId?: string | null;
  /** Persisted backend frame used when the live stream store has not hydrated yet. */
  fallbackFrame?: VisualFrame | null;
  /** Session ID hint for disambiguating repeated stream IDs across sessions */
  streamSessionId?: string | null;
  /** Explicit terminal session/window identifier for live PTY previews */
  terminalSessionId?: string | null;
  /** Captured terminal output used while live PTY or archived ANSI content is unavailable. */
  terminalContent?: string | null;
  /** Standard terminal chrome title, including terminal type and executed command when known. */
  terminalHeaderTitle?: string | null;
  /** Function to resolve stream by ID */
  resolveStreamById?: (id: string) => LiveStream | null;
  /** Function to resolve asset URLs */
  resolveAssetUrl?: (path: string) => string;
  /**
   * Prefer live stream frames over an initial frameSrc snapshot when both are available.
   * Useful for embedded previews that should continue updating in real time.
   */
  preferLiveStreamFrames?: boolean;
  /** Captured proof image path (PNG) shown when no live frames or text content exist. */
  proofImagePath?: string | null;
}

export const ToolLiveStreamPreview = memo(function ToolLiveStreamPreview({
  title: rawTitle,
  frameSrc,
  overlay,
  streamLabel,
  streamSubLabel,
  streamIcon,
  actionLabel,
  emptyLabel: rawEmptyLabel,
  emptyFallback,
  className = '',
  footer,
  hideHeader = false,
  headerVariant = 'default',
  maxHeight,
  streamId,
  fallbackFrame,
  streamSessionId,
  terminalSessionId,
  terminalContent,
  terminalHeaderTitle,
  resolveStreamById,
  resolveAssetUrl,
  preferLiveStreamFrames = false,
  proofImagePath,
}: ToolLiveStreamPreviewProps) {
  const { t } = useTypedTranslation();
  const isTimelinePreview = useIsTimelineToolPreview();
  const isArtifactBody = useIsToolPreviewBody();
  const title = rawTitle ?? t('liveStream.preview.defaultTitle');

  const shouldLogPreview = useMemo(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    return (
      (window as unknown as { __AGLIT_DEBUG_TOOL_LIVE_STREAM_PREVIEW__?: boolean })
        .__AGLIT_DEBUG_TOOL_LIVE_STREAM_PREVIEW__ === true
    );
  }, []);

  const logPreview = useCallback(
    (message: string, payload?: Record<string, unknown>) => {
      if (!shouldLogPreview) {
        return;
      }
      const serialized = payload ? ` ${JSON.stringify(payload)}` : '';
      log.info(`[ToolLiveStreamPreview] ${message}${serialized}`);
      if (typeof window !== 'undefined') {
        console.log(`[ToolLiveStreamPreview] ${message}`, payload ?? {});
      }
    },
    [shouldLogPreview]
  );
  const logTerminalPreviewDebug = useCallback(
    (message: string, payload?: Record<string, unknown>) => {
      if (
        typeof window === 'undefined' ||
        (window as unknown as { __AGLIT_DEBUG_TERMINAL_PREVIEW__?: boolean })
          .__AGLIT_DEBUG_TERMINAL_PREVIEW__ !== true
      ) {
        return;
      }
      console.info(`[ToolTerminalPreviewDebug:${streamId ?? 'unknown'}] ${message}`, payload ?? {});
    },
    [streamId]
  );

  const resolvedSessionIdFromResolver = useMemo(() => {
    if (!streamId || !resolveStreamById) {
      return null;
    }
    const resolved = resolveStreamById(streamId);
    return typeof resolved?.sessionId === 'string' && resolved.sessionId.trim().length > 0
      ? resolved.sessionId
      : null;
  }, [resolveStreamById, streamId]);

  const preferredSessionId = streamSessionId ?? resolvedSessionIdFromResolver ?? null;

  // Reactively subscribe to stream changes so preview updates without requiring a remount/click.
  const liveStreamEntry = useLiveStreamStore(
    useCallback(
      state => {
        if (!streamId) {
          return null;
        }
        return selectBestToolLiveStreamPreviewStream(state.streams, streamId, preferredSessionId);
      },
      [preferredSessionId, streamId]
    )
  );
  const isFilePreviewStream = Boolean(liveStreamEntry && isFileStream(liveStreamEntry));
  const terminalChunkSnapshot = useLiveStreamStore(
    useCallback(
      state => {
        if (!streamId) {
          return null;
        }
        if (preferredSessionId) {
          return state.terminalChunks[preferredSessionId]?.[streamId] ?? null;
        }

        let bestMatch: {
          chunk: string;
          revision: number;
          timestamp: number;
          sequence?: number;
        } | null = null;
        let bestTimestamp = -1;
        for (const sessionChunks of Object.values(state.terminalChunks)) {
          const candidate = sessionChunks?.[streamId];
          if (!candidate) {
            continue;
          }
          if (candidate.timestamp >= bestTimestamp) {
            bestTimestamp = candidate.timestamp;
            bestMatch = candidate;
          }
        }
        return bestMatch;
      },
      [preferredSessionId, streamId]
    )
  );

  // Reset cached preview state when switching streams.
  // In public chat, stream hydration can temporarily return null/empty frames between updates;
  // we keep the last stable frame to avoid flicker/blanking.
  const [stableTerminalFramePath, setStableTerminalFramePath] = useState<string | null>(null);
  const [stableVisualFrameSrc, setStableVisualFrameSrc] = useState<string | null>(null);
  const [stableVisualAssetId, setStableVisualAssetId] = useState<string | null>(null);

  useEffect(() => {
    logPreview('props', {
      streamId: streamId ?? null,
      streamSessionId: streamSessionId ?? null,
      preferredSessionId,
      hasFrameSrc: Boolean(frameSrc),
      preferLiveStreamFrames,
      hasResolver: Boolean(resolveStreamById),
      hasReactiveStream: Boolean(liveStreamEntry),
    });
  }, [
    frameSrc,
    liveStreamEntry,
    logPreview,
    preferLiveStreamFrames,
    preferredSessionId,
    resolveStreamById,
    streamId,
    streamSessionId,
  ]);

  useEffect(() => {
    const frameCount = liveStreamEntry?.frames?.length ?? 0;
    const latestVisualPath =
      liveStreamEntry?.frames
        ?.slice()
        .reverse()
        .find(frame => frame?.type === 'visual' && 'path' in frame)?.path ?? null;
    logPreview('reactive-stream-update', {
      streamId: streamId ?? null,
      streamSessionId: streamSessionId ?? null,
      preferredSessionId,
      frameCount,
      latestVisualPath,
      status: liveStreamEntry?.status ?? null,
    });
  }, [liveStreamEntry, logPreview, preferredSessionId, streamId, streamSessionId]);

  useEffect(() => {
    setStableTerminalFramePath(null);
    setStableVisualFrameSrc(null);
    setStableVisualAssetId(null);
    setArchivedTerminalContent(null);
    setArchivedTerminalLoading(false);
  }, [streamId, preferredSessionId]);

  // Resolve frame from live stream (reactive store entry first, then resolver fallback).
  const resolvedFrame = useMemo(() => {
    const hasStreamTarget = Boolean(streamId);
    const shouldReadFromStream = hasStreamTarget && (preferLiveStreamFrames || !frameSrc);

    if (shouldReadFromStream) {
      const stream =
        liveStreamEntry ?? (resolveStreamById && streamId ? resolveStreamById(streamId) : null);
      const streamIsFile = Boolean(stream && isFileStream(stream));
      if (stream?.frames?.length) {
        // Look for visual frame first (most recent)
        for (let i = stream.frames.length - 1; i >= 0; i--) {
          const frame = stream.frames[i];
          if (frame?.type === 'visual' && 'path' in frame && frame.path) {
            const src = resolveAssetUrl ? resolveAssetUrl(frame.path) : frame.path;
            return { type: 'visual' as const, src, terminalPath: null, assetId: frame.path };
          }
        }

        if (!streamIsFile) {
          // Both ANSI and plain terminal frames are text, regardless of extension.
          for (let i = stream.frames.length - 1; i >= 0; i--) {
            const frame = stream.frames[i];
            if (frame?.type === 'terminal' && frame.path) {
              return { type: 'terminal' as const, src: null, terminalPath: frame.path };
            }
          }
        }
      }
    }

    if (fallbackFrame && 'path' in fallbackFrame && fallbackFrame.path) {
      if (isTerminalTranscriptPath(fallbackFrame.path)) {
        return { type: 'terminal' as const, src: null, terminalPath: fallbackFrame.path };
      }
      const src = resolveAssetUrl ? resolveAssetUrl(fallbackFrame.path) : fallbackFrame.path;
      return {
        type: 'visual' as const,
        src,
        terminalPath: null,
        assetId: fallbackFrame.path,
      };
    }

    if (frameSrc) {
      if (isTerminalTranscriptPath(frameSrc)) {
        return { type: 'terminal' as const, src: null, terminalPath: frameSrc };
      }
      return { type: 'visual' as const, src: frameSrc, terminalPath: null, assetId: null };
    }

    return null;
  }, [
    frameSrc,
    fallbackFrame,
    streamId,
    resolveStreamById,
    resolveAssetUrl,
    preferLiveStreamFrames,
    liveStreamEntry,
  ]);

  useEffect(() => {
    logPreview('resolved-frame', {
      streamId: streamId ?? null,
      type: resolvedFrame?.type ?? null,
      src: resolvedFrame && 'src' in resolvedFrame ? resolvedFrame.src : null,
      terminalPath:
        resolvedFrame && 'terminalPath' in resolvedFrame ? resolvedFrame.terminalPath : null,
    });
  }, [resolvedFrame, logPreview, streamId]);

  const effectiveFrameSrc = resolvedFrame?.type === 'visual' ? resolvedFrame.src : null;
  const effectiveFrameAssetId = resolvedFrame?.type === 'visual' ? resolvedFrame.assetId : null;
  const terminalFramePath = resolvedFrame?.type === 'terminal' ? resolvedFrame.terminalPath : null;

  // Cache last known good frame pointers to avoid flicker when resolveStreamById briefly returns
  // null or a stream with empty frames during hydration.
  useEffect(() => {
    if (terminalFramePath) {
      setStableTerminalFramePath(terminalFramePath);
    }
  }, [terminalFramePath]);

  useEffect(() => {
    if (effectiveFrameSrc) {
      setStableVisualFrameSrc(effectiveFrameSrc);
    }
  }, [effectiveFrameSrc]);

  useEffect(() => {
    if (effectiveFrameAssetId) {
      setStableVisualAssetId(effectiveFrameAssetId);
    }
  }, [effectiveFrameAssetId]);

  useEffect(() => {
    logPreview('display-frame', {
      streamId: streamId ?? null,
      effectiveFrameSrc,
      effectiveFrameAssetId,
      stableVisualFrameSrc,
      stableVisualAssetId,
      displayFrameSrc: effectiveFrameSrc ?? stableVisualFrameSrc,
      terminalPath: terminalFramePath ?? stableTerminalFramePath,
    });
  }, [
    effectiveFrameSrc,
    effectiveFrameAssetId,
    stableVisualFrameSrc,
    stableVisualAssetId,
    terminalFramePath,
    stableTerminalFramePath,
    logPreview,
    streamId,
  ]);

  const displayFrameSrc = effectiveFrameSrc ?? stableVisualFrameSrc;
  const displayFrameAssetId = effectiveFrameAssetId ?? stableVisualAssetId;
  const displayTerminalFramePath = isFilePreviewStream
    ? null
    : (terminalFramePath ?? stableTerminalFramePath);
  const explicitTerminalSessionId =
    normalizeTerminalIdentifier(terminalSessionId) ??
    normalizeTerminalIdentifier(liveStreamEntry?.windowId) ??
    null;
  const sharedTerminalPreviewEvent = useMemo(() => {
    const entry =
      liveStreamEntry ?? (streamId && resolveStreamById ? resolveStreamById(streamId) : null);
    if (!entry || !isTerminalStream(entry)) {
      return null;
    }

    const normalizedSessionId =
      normalizeTerminalIdentifier(entry.sessionId) ??
      normalizeTerminalIdentifier(preferredSessionId);
    const normalizedWindowId =
      explicitTerminalSessionId ?? normalizeTerminalIdentifier(entry.windowId);

    return {
      ...entry,
      ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {}),
      ...(normalizedWindowId ? { windowId: normalizedWindowId } : {}),
      ...(entry.employeeId ? { employeeId: entry.employeeId } : {}),
    };
  }, [explicitTerminalSessionId, liveStreamEntry, preferredSessionId, resolveStreamById, streamId]);

  // Thumbnails consume published chunks and saved output. Only an explicitly
  // opened interactive terminal should subscribe to its protected PTY endpoint.

  const terminalUrl = displayTerminalFramePath
    ? resolveAssetUrl
      ? resolveAssetUrl(displayTerminalFramePath) || null
      : displayTerminalFramePath
    : null;

  // Archived ANSI frames are a replay fallback; live PTY/store content remains primary.
  const [archivedTerminalContent, setArchivedTerminalContent] = useState<string | null>(null);
  const [archivedTerminalLoading, setArchivedTerminalLoading] = useState(false);
  const [hasLoadedImage, setHasLoadedImage] = useState(false);
  const [failedFrameSrc, setFailedFrameSrc] = useState<string | null>(null);

  useEffect(() => {
    setHasLoadedImage(false);
    setFailedFrameSrc(null);
  }, [streamId, preferredSessionId]);

  useEffect(() => {
    if (!displayTerminalFramePath && !archivedTerminalContent) {
      return;
    }
    logTerminalPreviewDebug('display-source', {
      displayTerminalFramePath,
      terminalUrl,
      hasArchivedTerminalContent: archivedTerminalContent !== null,
      archivedTerminalContentLength: archivedTerminalContent?.length ?? 0,
      archivedTerminalLoading,
      explicitTerminalSessionId,
      hasVisualFrame: Boolean(displayFrameSrc),
    });
  }, [
    archivedTerminalContent,
    archivedTerminalLoading,
    displayFrameSrc,
    displayTerminalFramePath,
    explicitTerminalSessionId,
    logTerminalPreviewDebug,
    terminalUrl,
  ]);

  useEffect(() => {
    if (!displayTerminalFramePath) {
      // Stream may be temporarily unavailable; keep last content to avoid flicker.
      setArchivedTerminalLoading(false);
      return;
    }

    if (!terminalUrl) {
      setArchivedTerminalLoading(false);
      // Keep last content to avoid flicker.
      return;
    }

    const controller = new AbortController();
    setArchivedTerminalLoading(true);
    fetchTextWithSignedHeaders(terminalUrl, controller.signal)
      .then(content => {
        if (controller.signal.aborted) {
          return;
        }
        // Avoid flicker/blanking: keep prior content if the latest frame is empty (can happen while
        // the .ansi asset is still being written), or if it contains only control codes (renders blank).
        // Also don't clear on transient fetch issues.
        setArchivedTerminalContent(prev => {
          const normalized = capTerminalContentForVariant(
            typeof content === 'string' ? content : '',
            'compact'
          );
          if (!hasVisibleTerminalText(normalized)) {
            return prev && hasVisibleTerminalText(prev) ? prev : null;
          }
          return normalized;
        });
        logTerminalPreviewDebug('fetch-success', {
          path: displayTerminalFramePath,
          contentLength: content.length,
          hasVisibleText: hasVisibleTerminalText(content),
        });
        setArchivedTerminalLoading(false);
      })
      .catch(err => {
        if ((err as any)?.name === 'AbortError') {
          return;
        }
        console.warn('[ToolLiveStreamPreview] Failed to load terminal content:', err);
        logTerminalPreviewDebug('fetch-error', {
          path: displayTerminalFramePath,
          error: err instanceof Error ? err.message : String(err),
        });
        // Keep the last successfully loaded terminal content to prevent the preview from going blank.
        setArchivedTerminalLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [displayTerminalFramePath, terminalUrl, logTerminalPreviewDebug]);

  const liveTerminalChunk =
    typeof terminalChunkSnapshot?.chunk === 'string' && terminalChunkSnapshot.chunk.length > 0
      ? terminalChunkSnapshot.chunk
      : null;
  const liveTerminalChunkRevision =
    typeof terminalChunkSnapshot?.revision === 'number' ? terminalChunkSnapshot.revision : 0;
  const terminalPreviewState = resolveTerminalPreviewContent({
    archivedContent:
      archivedTerminalContent !== null && archivedTerminalContent.length > 0
        ? archivedTerminalContent
        : null,
    directContent:
      typeof terminalContent === 'string' && hasVisibleTerminalText(terminalContent)
        ? capTerminalContentForVariant(terminalContent, 'compact')
        : null,
    liveChunk: liveTerminalChunk,
    liveChunkRevision: liveTerminalChunkRevision,
  });
  const hasTerminalContent =
    Boolean(displayTerminalFramePath) ||
    Boolean(sharedTerminalPreviewEvent) ||
    terminalPreviewState.hasRenderableContent;

  const emptyLabel =
    typeof rawEmptyLabel === 'string'
      ? rawEmptyLabel
      : rawEmptyLabel === null
        ? null
        : t('liveStream.preview.noFrameYet');

  const headerClassName = headerVariant === 'compact' ? 'text-[10px]' : '';
  const parsedStreamLabels = useMemo(() => {
    const primary = typeof streamLabel === 'string' ? streamLabel.trim() : '';
    const explicitSecondary = typeof streamSubLabel === 'string' ? streamSubLabel.trim() : '';
    if (!primary) {
      return {
        primary: null as string | null,
        secondary: explicitSecondary || null,
      };
    }
    if (explicitSecondary) {
      return { primary, secondary: explicitSecondary };
    }
    const lineBreakIndex = primary.indexOf('\n');
    if (lineBreakIndex >= 0) {
      const firstLine = primary.slice(0, lineBreakIndex).trim();
      const secondLine = primary.slice(lineBreakIndex + 1).trim();
      return {
        primary: firstLine || null,
        secondary: secondLine || null,
      };
    }
    return { primary, secondary: null };
  }, [streamLabel, streamSubLabel]);

  const iPhoneEmptyPreview = useMemo(() => {
    const metadataValues = [
      liveStreamEntry?.type,
      liveStreamEntry?.alias,
      liveStreamEntry?.displayName,
      liveStreamEntry?.appName,
      liveStreamEntry?.windowName,
      liveStreamEntry?.tabName,
      streamId,
      parsedStreamLabels.primary,
      parsedStreamLabels.secondary,
    ];
    const isIPhoneStream = metadataValues.some(
      value => typeof value === 'string' && /\biphone\b/i.test(value)
    );
    if (!isIPhoneStream) {
      return null;
    }
    return {
      primary:
        parsedStreamLabels.primary ??
        liveStreamEntry?.displayName ??
        liveStreamEntry?.windowName ??
        liveStreamEntry?.tabName ??
        'iPhone',
      secondary:
        parsedStreamLabels.secondary ??
        liveStreamEntry?.appName ??
        liveStreamEntry?.windowName ??
        null,
    };
  }, [
    liveStreamEntry?.alias,
    liveStreamEntry?.appName,
    liveStreamEntry?.displayName,
    liveStreamEntry?.tabName,
    liveStreamEntry?.type,
    liveStreamEntry?.windowName,
    parsedStreamLabels.primary,
    parsedStreamLabels.secondary,
    streamId,
  ]);
  const trimmedActionLabel = typeof actionLabel === 'string' ? actionLabel.trim() : '';
  const previewTitle = isTimelinePreview
    ? trimmedActionLabel || title
    : parsedStreamLabels.primary && parsedStreamLabels.primary !== title
      ? `${title} · ${parsedStreamLabels.primary}`
      : title;
  const headerIcon = streamIcon ? (
    <ToolPillIcon
      src={streamIcon}
      sizeClassName="h-3.5 w-3.5"
      fallback={<MonitorPlay size={12} />}
    />
  ) : (
    <MonitorPlay size={12} />
  );
  const loadedFrameSrc =
    displayFrameSrc && failedFrameSrc !== displayFrameSrc ? displayFrameSrc : null;
  const visualTargetKey = streamId && preferredSessionId
    ? JSON.stringify([preferredSessionId, streamId, liveStreamEntry?.employeeId, liveStreamEntry?.registeredDeviceId])
    : undefined;
  const proofImageSrc = useMemo(() => {
    if (!proofImagePath || failedFrameSrc === proofImagePath) {
      return null;
    }
    return resolveAssetUrl ? resolveAssetUrl(proofImagePath) : proofImagePath;
  }, [proofImagePath, resolveAssetUrl, failedFrameSrc]);

  const visualStreamType = liveStreamEntry
    ? getVisualStreamType(liveStreamEntry.appId ?? '', liveStreamEntry.type)
    : null;
  const openVisualTarget = () => {
    const targetSessionId = liveStreamEntry?.sessionId ?? preferredSessionId;
    if (!liveStreamEntry || !targetSessionId || !['browser', 'app', 'desktop'].includes(visualStreamType ?? '')) return false;
    const event = new CustomEvent(`aglit-session-event-${targetSessionId}`, {
      cancelable: true,
      detail: { type: 'live_stream_thumbnail_open', streamId: liveStreamEntry.streamId },
    });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const activateSavedTarget = liveStreamEntry &&
    (visualStreamType === 'browser' || visualStreamType === 'app')
    ? async () => {
        const focused = await focusLiveStreamPreviewTarget({
          stream: liveStreamEntry,
          employeeId: liveStreamEntry.employeeId,
          sessionId: liveStreamEntry.sessionId ?? preferredSessionId,
          deviceId: liveStreamEntry.registeredDeviceId,
        });
        if (!focused) throw new Error('Saved target is unavailable.');
      }
    : undefined;

  if (isFilePreviewStream && liveStreamEntry?.frames?.some(frame => frame?.type === 'file')) {
    return (
      <Suspense fallback={null}>
        <FileLiveStreamWindow event={liveStreamEntry} variant="preview" showControls={false}
          hideWindowHeader borderless fitPreviewToContent compact />
      </Suspense>
    );
  }

  // Keep stream subscriptions and receipt hydration mounted while empty.
  if (!loadedFrameSrc && !proofImageSrc && !terminalPreviewState.hasRenderableContent) {
    return emptyFallback ?? null;
  }

  return (
    <div className={`space-y-2 text-black ${className}`}
      data-tool-preview-loading={Boolean(loadedFrameSrc || proofImageSrc) && !hasLoadedImage || undefined}>
      {!hideHeader && !isArtifactBody ? (
        <div className={headerClassName}>
          <ToolPreviewHeader
            icon={headerIcon}
            title={previewTitle}
            status={
              trimmedActionLabel ? (
                <span className="text-[10px] font-normal text-neutral-400">
                  ({trimmedActionLabel})
                </span>
              ) : undefined
            }
          />
        </div>
      ) : null}
      <div
        className={`relative ${
          isTimelinePreview
            ? hasTerminalContent
              ? 'h-24'
              : 'h-[120px]'
            : hasTerminalContent
              ? 'h-32'
              : 'h-40'
        } overflow-hidden rounded-lg border border-black/10 ${
          hasTerminalContent || iPhoneEmptyPreview ? 'bg-black' : 'bg-zinc-100'
        }`}
      >
        {terminalPreviewState.primaryContent !== null ? (
          <div className="h-full min-h-0 w-full">
            <div
              className="relative h-full overflow-hidden bg-black py-1.5"
              style={maxHeight ? { maxHeight } : undefined}
            >
              <TerminalStreamView
                content={terminalPreviewState.primaryContent}
                chunk={terminalPreviewState.incrementalChunk}
                chunkRevision={terminalPreviewState.incrementalChunkRevision}
                className="h-full w-full"
                variant="compact"
                title={
                  terminalHeaderTitle ||
                  liveStreamEntry?.displayName ||
                  streamLabel ||
                  t('liveStream.preview.terminalTitle')
                }
                autoScroll={true}
                disableScroll
                autoFocusTerminal={false}
                hideFromAccessibility
              />
              {archivedTerminalLoading ? (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/30 backdrop-blur-[1px]">
                  <div className="flex items-center gap-2 rounded-md border border-slate-700/60 bg-slate-900/70 px-2.5 py-1.5 text-xs text-slate-200">
                    <Loader2 size={14} className="animate-spin text-slate-200/80" />
                    <span>{t('liveStream.preview.updating')}</span>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : loadedFrameSrc ? (
          <div className={`relative h-full w-full overflow-hidden bg-zinc-100 [&>button]:h-full [&>button]:w-full ${liveStreamEntry?.targetAvailability === 'unavailable' ? 'grayscale opacity-50' : ''}`}>
            {liveStreamEntry?.targetAvailability === 'available' ? <span role="status" aria-label="Live" title="Live" className="pointer-events-none absolute right-2 top-2 z-20 h-2 w-2 rounded-full bg-emerald-400 ring-2 ring-slate-950/70" /> : null}
            <ExpandableSecureImage
              key={visualTargetKey ?? loadedFrameSrc}
              src={loadedFrameSrc}
              assetId={displayFrameAssetId ?? undefined}
              retainPreviousImageFor={visualTargetKey}
              alt={t('liveStream.preview.imageAlt')}
              dialogTitle={title}
              onActivate={activateSavedTarget}
              onOpen={openVisualTarget}
              className="h-full w-full select-none object-contain"
              style={maxHeight ? { maxHeight } : undefined}
              draggable={false}
              onLoad={() => {
                setHasLoadedImage(true);
                logPreview('image-loaded', {
                  streamId: streamId ?? null,
                  src: loadedFrameSrc,
                });
              }}
              onError={() => {
                setFailedFrameSrc(loadedFrameSrc);
                setHasLoadedImage(false);
                logPreview('image-error', {
                  streamId: streamId ?? null,
                  src: loadedFrameSrc,
                });
              }}
            />
            {overlay ? (
              <div
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
                style={{
                  left: `${overlay.xPercent * 100}%`,
                  top: `${overlay.yPercent * 100}%`,
                }}
              >
                <span className="block h-5 w-5 rounded-full border-2 border-amber-400/80 bg-amber-400/30 shadow-[0_0_12px_rgba(251,191,36,0.65)]" />
                <span className="pointer-events-none absolute inset-0 -m-2 animate-ping rounded-full border border-amber-300/40" />
              </div>
            ) : null}
          </div>
        ) : proofImageSrc ? (
          <ExpandableSecureImage
            src={proofImageSrc}
            alt={t('liveStream.preview.imageAlt')}
            dialogTitle={title}
            onOpen={openVisualTarget}
            onActivate={activateSavedTarget}
            containerClassName={liveStreamEntry?.targetAvailability === 'unavailable' ? 'grayscale opacity-50' : undefined}
            className="h-full w-full select-none object-contain"
            style={maxHeight ? { maxHeight } : undefined}
            draggable={false}
            onLoad={() => {
              setHasLoadedImage(true);
            }}
            onError={() => {
              setFailedFrameSrc(proofImagePath ?? null);
              setHasLoadedImage(false);
            }}
          />
        ) : hasTerminalContent ? (
          <div className="w-full">
            {archivedTerminalLoading ? (
              <div className="flex items-center justify-center gap-2 py-8">
                <Loader2 size={16} className="animate-spin text-slate-400" />
                <span className="text-sm text-slate-400">
                  {t('liveStream.preview.loadingTerminalContent')}
                </span>
              </div>
            ) : (
              <div className="px-4 py-4">
                <div className="flex items-center gap-2 mb-2">
                  <Terminal size={16} className="text-emerald-400" />
                  <span className="text-sm font-medium text-slate-200">
                    {streamLabel || t('liveStream.preview.terminalTitle')}
                  </span>
                </div>
                <p className="text-xs text-slate-400">
                  {t('liveStream.preview.terminalConnected')}
                </p>
              </div>
            )}
          </div>
        ) : iPhoneEmptyPreview ? (
          <div className="flex min-h-[8rem] w-full items-center justify-center gap-4 px-4 py-6 text-slate-200">
            <div className="flex h-20 w-12 shrink-0 items-center justify-center rounded-[1.4rem] border border-sky-300/50 bg-sky-400/10 shadow-[0_0_24px_rgba(56,189,248,0.18)]">
              <Smartphone size={34} className="text-sky-200" aria-hidden="true" />
            </div>
            <div className="min-w-0 text-left">
              <div className="truncate text-sm font-medium text-slate-100">
                {iPhoneEmptyPreview.primary}
              </div>
              {iPhoneEmptyPreview.secondary ? (
                <div className="truncate text-xs text-slate-400">
                  {iPhoneEmptyPreview.secondary}
                </div>
              ) : null}
            </div>
          </div>
        ) : emptyLabel ? (
          <div className="px-4 py-6 text-center text-sm text-slate-400/80">{emptyLabel}</div>
        ) : null}
      </div>
      {footer && !loadedFrameSrc && !proofImageSrc && !hasTerminalContent ? (
        <StreamFooter className="bg-white py-2 text-black">{footer}</StreamFooter>
      ) : null}
    </div>
  );
});
