import { useTypedTranslation } from '@/i18n';

import { type ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { LiveStream, WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import log from 'electron-log/renderer';
import { Loader2, Terminal } from 'lucide-react';

import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { SecureImage } from '../../shared/SecureMedia';
import { StreamFooter } from '../../shared/StreamFooter';
import { TerminalStreamView } from './TerminalStreamView';
import { capTerminalContentForVariant } from './terminalContentLimits';
import { useTerminalStream } from './useTerminalStream';

export type ClickOverlay = { xPercent: number; yPercent: number };

// ANSI/terminal cleaning patterns (control chars); rule disabled intentionally.
// eslint-disable-next-line no-control-regex
const OSC_SEQUENCE_REGEX = /\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
// eslint-disable-next-line no-control-regex
const CSI_SEQUENCE_REGEX = /\u001b\[[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const ESC_SEQUENCE_REGEX = /\u001b[@-Z\\-_]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/g;

const hasVisibleTerminalText = (value: string): boolean => {
  if (!value) return false;
  // Strip ANSI CSI sequences, OSC sequences, and low ASCII control characters.
  // This helps detect frames that "exist" but render blank (e.g., clear-screen only).
  const withoutOsc = value.replace(OSC_SEQUENCE_REGEX, '');
  const withoutCsi = withoutOsc.replace(CSI_SEQUENCE_REGEX, '');
  const withoutEsc = withoutCsi.replace(ESC_SEQUENCE_REGEX, '');
  const withoutControls = withoutEsc.replace(CONTROL_CHARS_REGEX, '');
  return withoutControls.trim().length > 0;
};

interface ToolLiveStreamPreviewProps {
  title?: string;
  frameSrc?: string | null;
  overlay?: ClickOverlay | null;
  streamLabel?: string | null;
  streamSubLabel?: string | null;
  streamIcon?: string | null;
  emptyLabel?: string | null;
  className?: string;
  footer?: ReactNode;
  hideHeader?: boolean;
  headerVariant?: 'default' | 'compact';
  /** Max height for the image (e.g. '120px', '8rem'). If set, constrains the preview size. */
  maxHeight?: string;
  /** Stream ID for resolving frames when frameSrc is not provided */
  streamId?: string | null;
  /** Session ID hint for disambiguating repeated stream IDs across sessions */
  streamSessionId?: string | null;
  /** Function to resolve stream by ID */
  resolveStreamById?: (id: string) => LiveStream | null;
  /** Function to resolve asset URLs */
  resolveAssetUrl?: (path: string) => string;
  /**
   * Prefer live stream frames over an initial frameSrc snapshot when both are available.
   * Useful for embedded previews that should continue updating in real time.
   */
  preferLiveStreamFrames?: boolean;
}

export const ToolLiveStreamPreview = memo(function ToolLiveStreamPreview({
  title: rawTitle,
  frameSrc,
  overlay,
  streamLabel,
  streamSubLabel,
  streamIcon,
  emptyLabel: rawEmptyLabel,
  className = '',
  footer,
  hideHeader = false,
  headerVariant = 'default',
  maxHeight,
  streamId,
  streamSessionId,
  resolveStreamById,
  resolveAssetUrl,
  preferLiveStreamFrames = false,
}: ToolLiveStreamPreviewProps) {
  const { t } = useTypedTranslation();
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
        if (preferredSessionId) {
          const sessionMatch = state.streams[preferredSessionId]?.[streamId];
          if (sessionMatch) {
            return sessionMatch;
          }
        }

        let bestMatch: LiveStream | null = null;
        let bestScore = -1;
        for (const sessionStreams of Object.values(state.streams)) {
          const stream = sessionStreams?.[streamId];
          if (!stream) {
            continue;
          }
          const frames = Array.isArray(stream.frames) ? stream.frames : [];
          const lastFrameTs =
            frames.length > 0 && typeof frames[frames.length - 1]?.timestamp === 'number'
              ? (frames[frames.length - 1]?.timestamp as number)
              : 0;
          let score = Math.max(
            typeof stream.updatedAt === 'number' ? stream.updatedAt : 0,
            typeof stream.timestamp === 'number' ? stream.timestamp : 0,
            lastFrameTs
          );
          if (stream.status === 'running') {
            score += 2_000_000_000_000;
          }
          if (score >= bestScore) {
            bestScore = score;
            bestMatch = stream;
          }
        }
        return bestMatch;
      },
      [preferredSessionId, streamId]
    )
  );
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
    setTerminalContent(null);
    setTerminalLoading(false);
  }, [streamId, preferredSessionId]);

  // Resolve frame from live stream (reactive store entry first, then resolver fallback).
  const resolvedFrame = useMemo(() => {
    const hasStreamTarget = Boolean(streamId);
    const shouldReadFromStream = hasStreamTarget && (preferLiveStreamFrames || !frameSrc);

    if (shouldReadFromStream) {
      const stream =
        liveStreamEntry ?? (resolveStreamById && streamId ? resolveStreamById(streamId) : null);
      if (stream?.frames?.length) {
        // Look for visual frame first (most recent)
        for (let i = stream.frames.length - 1; i >= 0; i--) {
          const frame = stream.frames[i];
          if (frame?.type === 'visual' && 'path' in frame && frame.path) {
            const src = resolveAssetUrl ? resolveAssetUrl(frame.path) : frame.path;
            return { type: 'visual' as const, src, terminalPath: null, assetId: frame.path };
          }
        }

        // Check for non-.ansi terminal frames (might be screenshots)
        for (let i = stream.frames.length - 1; i >= 0; i--) {
          const frame = stream.frames[i];
          if ('path' in frame && frame.path && !frame.path.toLowerCase().endsWith('.ansi')) {
            const src = resolveAssetUrl ? resolveAssetUrl(frame.path) : frame.path;
            return { type: 'visual' as const, src, terminalPath: null, assetId: frame.path };
          }
        }

        // Find the most recent terminal frame with .ansi content
        for (let i = stream.frames.length - 1; i >= 0; i--) {
          const frame = stream.frames[i];
          if (frame?.type === 'terminal' && 'path' in frame && frame.path) {
            return { type: 'terminal' as const, src: null, terminalPath: frame.path };
          }
        }
      }
    }

    if (frameSrc) {
      return { type: 'visual' as const, src: frameSrc, terminalPath: null, assetId: null };
    }

    return null;
  }, [
    frameSrc,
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
  const displayTerminalFramePath = terminalFramePath ?? stableTerminalFramePath;
  const shouldUseDirectTerminalStream = Boolean(
    streamId &&
    !displayFrameSrc &&
    (liveStreamEntry?.appId === WELL_KNOWN_APP_IDS.TERMINAL ||
      /^terminal[-:]/i.test(streamId) ||
      !displayTerminalFramePath)
  );
  const directTerminalStream = useTerminalStream({
    sessionId: preferredSessionId ?? '',
    streamId: streamId ?? '',
    terminalSessionId: streamId ?? null,
    enabled: shouldUseDirectTerminalStream,
    agentId: liveStreamEntry?.agentId ?? null,
  });

  const terminalUrl = displayTerminalFramePath
    ? resolveAssetUrl
      ? resolveAssetUrl(displayTerminalFramePath) || null
      : displayTerminalFramePath
    : null;

  // Load terminal ANSI content
  const [terminalContent, setTerminalContent] = useState<string | null>(null);
  const [terminalLoading, setTerminalLoading] = useState(false);
  const [isImageLoading, setIsImageLoading] = useState(false);
  const [hasLoadedImage, setHasLoadedImage] = useState(false);
  const lastDisplayedFrameSrcRef = useRef<string | null>(null);

  useEffect(() => {
    setHasLoadedImage(false);
    setIsImageLoading(false);
    lastDisplayedFrameSrcRef.current = null;
  }, [streamId, preferredSessionId]);

  useEffect(() => {
    if (!displayFrameSrc) {
      setIsImageLoading(false);
      return;
    }
    if (displayFrameSrc !== lastDisplayedFrameSrcRef.current) {
      lastDisplayedFrameSrcRef.current = displayFrameSrc;
      setIsImageLoading(!hasLoadedImage);
    }
  }, [displayFrameSrc, hasLoadedImage]);

  useEffect(() => {
    if (!displayTerminalFramePath && !terminalContent) {
      return;
    }
    logTerminalPreviewDebug('display-source', {
      displayTerminalFramePath,
      terminalUrl,
      hasTerminalContent: terminalContent !== null,
      terminalContentLength: terminalContent?.length ?? 0,
      terminalLoading,
      hasVisualFrame: Boolean(displayFrameSrc),
    });
  }, [
    displayTerminalFramePath,
    terminalUrl,
    terminalContent,
    terminalLoading,
    displayFrameSrc,
    logTerminalPreviewDebug,
  ]);

  useEffect(() => {
    if (!displayTerminalFramePath) {
      // Stream may be temporarily unavailable; keep last content to avoid flicker.
      setTerminalLoading(false);
      return;
    }

    if (!terminalUrl) {
      setTerminalLoading(false);
      // Keep last content to avoid flicker.
      return;
    }

    const controller = new AbortController();
    setTerminalLoading(true);
    fetch(terminalUrl, { signal: controller.signal })
      .then(res => {
        if (!res.ok) throw new Error(`Failed to load terminal content: ${res.status}`);
        return res.text();
      })
      .then(content => {
        if (controller.signal.aborted) {
          return;
        }
        // Avoid flicker/blanking: keep prior content if the latest frame is empty (can happen while
        // the .ansi asset is still being written), or if it contains only control codes (renders blank).
        // Also don't clear on transient fetch issues.
        setTerminalContent(prev => {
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
        setTerminalLoading(false);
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
        setTerminalLoading(false);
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
  const directTerminalContent =
    typeof directTerminalStream.content === 'string' && directTerminalStream.content.length > 0
      ? capTerminalContentForVariant(directTerminalStream.content, 'compact')
      : null;
  const fallbackTerminalContent =
    terminalContent !== null && terminalContent.length > 0
      ? terminalContent
      : directTerminalContent !== null
        ? directTerminalContent
        : liveTerminalChunk && hasVisibleTerminalText(liveTerminalChunk)
          ? capTerminalContentForVariant(liveTerminalChunk, 'compact')
          : null;
  const hasTerminalContent =
    Boolean(displayTerminalFramePath) ||
    fallbackTerminalContent !== null ||
    liveTerminalChunk !== null;

  const emptyLabel =
    typeof rawEmptyLabel === 'string'
      ? rawEmptyLabel
      : rawEmptyLabel === null
        ? null
        : t('liveStream.preview.noFrameYet');

  const headerClassName =
    headerVariant === 'compact' ? 'px-3 py-1.5 text-[10px]' : 'px-4 py-2 text-[11px]';
  const streamLabelTextClass = headerVariant === 'compact' ? 'text-[10px]' : 'text-[11px]';
  const streamSubLabelTextClass = headerVariant === 'compact' ? 'text-[9px]' : 'text-[10px]';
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

  return (
    <div className={`rounded-xl border border-slate-700/70 bg-slate-900/70 ${className}`}>
      {!hideHeader ? (
        <div
          className={`flex items-center justify-between border-b border-slate-700/60 uppercase tracking-wide text-blue-200/70 ${headerClassName}`}
        >
          <span>{title}</span>
          {parsedStreamLabels.primary ? (
            <span
              className={`flex max-w-[68%] gap-1 normal-case tracking-normal text-slate-300/80 ${
                parsedStreamLabels.secondary ? 'items-start' : 'items-center'
              } ${streamLabelTextClass}`}
            >
              {streamIcon ? (
                <img
                  src={streamIcon}
                  alt=""
                  className={`h-3.5 w-3.5 shrink-0 object-contain ${
                    parsedStreamLabels.secondary ? 'mt-0.5' : ''
                  }`}
                />
              ) : null}
              <span
                className={`min-w-0 ${
                  parsedStreamLabels.secondary ? 'flex flex-col leading-tight' : 'truncate'
                }`}
              >
                <span className="truncate">{parsedStreamLabels.primary}</span>
                {parsedStreamLabels.secondary ? (
                  <span className={`truncate text-slate-400/80 ${streamSubLabelTextClass}`}>
                    {parsedStreamLabels.secondary}
                  </span>
                ) : null}
              </span>
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="relative bg-slate-950">
        {displayFrameSrc ? (
          <div className="relative w-full overflow-hidden bg-black">
            <SecureImage
              src={displayFrameSrc}
              assetId={displayFrameAssetId ?? undefined}
              alt={t('liveStream.preview.imageAlt')}
              className="h-auto w-full select-none object-contain"
              style={maxHeight ? { maxHeight } : undefined}
              draggable={false}
              onLoad={() => {
                setHasLoadedImage(true);
                setIsImageLoading(false);
                logPreview('image-loaded', {
                  streamId: streamId ?? null,
                  src: displayFrameSrc,
                });
              }}
              onError={() => {
                setHasLoadedImage(true);
                setIsImageLoading(false);
                logPreview('image-error', {
                  streamId: streamId ?? null,
                  src: displayFrameSrc,
                });
              }}
            />
            {isImageLoading && !hasLoadedImage ? (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/50">
                <div className="flex items-center gap-2 rounded-md border border-slate-700/70 bg-slate-900/85 px-2.5 py-1.5 text-xs text-slate-200">
                  <Loader2 size={14} className="animate-spin text-slate-200/85" />
                  <span>{t('liveStream.preview.loadingFrame')}</span>
                </div>
              </div>
            ) : null}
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
        ) : hasTerminalContent ? (
          <div className="w-full">
            {terminalLoading && terminalContent === null ? (
              <div className="flex items-center justify-center gap-2 py-8">
                <Loader2 size={16} className="animate-spin text-slate-400" />
                <span className="text-sm text-slate-400">
                  {t('liveStream.preview.loadingTerminalContent')}
                </span>
              </div>
            ) : fallbackTerminalContent !== null ? (
              <div className="relative h-48 min-h-[12rem]">
                <TerminalStreamView
                  content={fallbackTerminalContent}
                  chunk={
                    terminalContent !== null || directTerminalContent !== null
                      ? liveTerminalChunk
                      : null
                  }
                  chunkRevision={
                    terminalContent !== null || directTerminalContent !== null
                      ? liveTerminalChunkRevision
                      : 0
                  }
                  variant="compact"
                  title={streamLabel || t('liveStream.preview.terminalTitle')}
                  showHeader={!hideHeader}
                  autoScroll={true}
                />
                {terminalLoading ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/30 backdrop-blur-[1px]">
                    <div className="flex items-center gap-2 rounded-md border border-slate-700/60 bg-slate-900/70 px-2.5 py-1.5 text-xs text-slate-200">
                      <Loader2 size={14} className="animate-spin text-slate-200/80" />
                      <span>{t('liveStream.preview.updating')}</span>
                    </div>
                  </div>
                ) : null}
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
        ) : emptyLabel ? (
          <div className="px-4 py-6 text-center text-sm text-slate-400/80">{emptyLabel}</div>
        ) : null}
      </div>
      {footer ? <StreamFooter className="py-2 bg-slate-900/95">{footer}</StreamFooter> : null}
    </div>
  );
});
