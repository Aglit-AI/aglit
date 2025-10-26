import { type MouseEvent, useEffect, useMemo, useRef, useState } from 'react';

import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import type { SessionScreenCard } from '../../ToolActivityPanel';
import { mapLiveStreamEntryToScreenCard } from '../session-dialog/streamUtils';
import { TerminalStreamView } from './TerminalStreamView';
import { useTerminalStream } from './useTerminalStream';

type CompactVariant = 'regular' | 'short';

interface LiveStreamPreviewProps {
  stream: SessionScreenCard;
  onOpen?: (streamId?: string) => void;
  onClose?: (streamId?: string) => void;
  onMinimize?: (streamId?: string) => void;
  appearance?: 'default' | 'compact';
  compactVariant?: CompactVariant;
}

export function SessionLiveStreamPreview({
  stream,
  onOpen,
  onClose,
  onMinimize,
  appearance = 'default',
  compactVariant = 'regular',
}: LiveStreamPreviewProps) {
  const liveStreams = useSessionStreamingStore(state => state.liveStreams);
  const rawStreamId = stream.streamId ?? stream.id;

  const resolvedSessionId = useMemo(() => {
    const candidates: Array<string | null | undefined> = [rawStreamId, stream.id];
    for (const candidate of candidates) {
      if (typeof candidate !== 'string') {
        continue;
      }
      const trimmed = candidate.trim();
      if (!trimmed) {
        continue;
      }
      if (trimmed.includes(':')) {
        const [prefix] = trimmed.split(':');
        if (prefix && prefix.trim().length > 0) {
          return prefix.trim();
        }
      } else if (trimmed.length > 0) {
        return trimmed;
      }
    }
    return null;
  }, [rawStreamId, stream.id]);

  const owningSessionId = useMemo(() => {
    if (!rawStreamId) {
      return null;
    }
    const [sessionId] = rawStreamId.split(':');
    return sessionId ?? null;
  }, [rawStreamId]);

  const liveEntry = useMemo(() => {
    if (!owningSessionId) {
      return null;
    }
    return liveStreams[owningSessionId]?.[rawStreamId] ?? null;
  }, [liveStreams, owningSessionId, rawStreamId]);

  const fallbackMedia = useMemo(() => {
    if (!liveEntry) {
      return null;
    }
    const fallbackCard = mapLiveStreamEntryToScreenCard(liveEntry);
    return fallbackCard?.media ?? null;
  }, [liveEntry]);

  const effectiveMedia = stream.media ?? fallbackMedia ?? null;
  const textMedia = effectiveMedia && effectiveMedia.kind === 'text' ? effectiveMedia : null;
  const videoMedia = effectiveMedia && effectiveMedia.kind === 'video' ? effectiveMedia : null;
  const imageMedia = effectiveMedia && effectiveMedia.kind === 'image' ? effectiveMedia : null;
  const isVideo = Boolean(videoMedia);
  const isText = Boolean(textMedia);
  const isAnnotation = stream.kind === 'annotation' && Boolean(imageMedia);
  const terminalMetadata = (textMedia?.metadata ??
    effectiveMedia?.metadata ??
    stream.media?.metadata ??
    null) as Record<string, unknown> | null;
  const metadataSessionId =
    terminalMetadata && typeof terminalMetadata['sessionId'] === 'string'
      ? (terminalMetadata['sessionId'] as string)
      : null;
  const isTerminal =
    isText &&
    (textMedia?.format === 'ansi' ||
      stream.kind === 'terminal' ||
      rawStreamId.includes(':terminal'));
  const terminalSessionId =
    terminalMetadata && typeof terminalMetadata['terminalSessionId'] === 'string'
      ? (terminalMetadata['terminalSessionId'] as string)
      : null;

  const persistedTerminalContent = isTerminal && textMedia ? textMedia.text : '';
  const isLiveTerminalAvailable = Boolean(isTerminal && liveEntry && resolvedSessionId);

  const { content: terminalPreviewContent } = useTerminalStream({
    sessionId: resolvedSessionId ?? rawStreamId,
    streamId: rawStreamId,
    title: stream.title,
    terminalSessionId,
    metadata: terminalMetadata,
    initialContent: persistedTerminalContent,
    enabled: Boolean(isLiveTerminalAvailable),
  });
  const resolvedTerminalPreview = terminalPreviewContent || persistedTerminalContent;
  const textPreview = textMedia ? textMedia.text.split('\n').slice(-8).join('\n') : null;
  const streamKey = rawStreamId ?? '';
  const mediaKey = stream.lastUpdatedAt ?? stream.timestamp.getTime();
  const isInteractive = typeof onOpen === 'function';

  const recordingAvailable = Boolean(stream.recordingPath);
  const recordingUrl = useMemo(() => {
    if (!stream.recordingPath) return null;
    const resolved = resolveSessionAssetSrc([stream.recordingPath]);
    return resolved ?? stream.recordingPath;
  }, [stream.recordingPath]);
  const streamFinished = stream.status === 'done' || stream.status === 'error';
  const [showRecording, setShowRecording] = useState(() => recordingAvailable && streamFinished);
  const replayToggleRef = useRef(false);

  useEffect(() => {
    if (!recordingAvailable) {
      replayToggleRef.current = false;
      setShowRecording(false);
      return;
    }
    if (streamFinished) {
      if (!replayToggleRef.current) {
        setShowRecording(true);
      }
    } else {
      replayToggleRef.current = false;
      setShowRecording(false);
    }
  }, [recordingAvailable, streamFinished]);

  const recordingToggleAvailable = Boolean(recordingAvailable && recordingUrl);
  const isRecordingViewActive = Boolean(recordingToggleAvailable && showRecording);

  const annotationMetadata = useMemo(() => {
    if (!isAnnotation || !imageMedia?.metadata) {
      return null;
    }
    const meta = imageMedia.metadata as Record<string, any>;
    if (meta.annotation && typeof meta.annotation === 'object') {
      return meta.annotation as Record<string, any>;
    }
    if (
      meta.normalizedBoundingBox ||
      meta.boundingBox ||
      typeof meta.label === 'string' ||
      typeof meta.text === 'string'
    ) {
      return meta;
    }
    return null;
  }, [imageMedia?.metadata, isAnnotation]);

  const annotationBox = useMemo(() => {
    if (!annotationMetadata?.normalizedBoundingBox) {
      return null;
    }
    const poly = annotationMetadata.normalizedBoundingBox as Record<
      string,
      { x: number; y: number }
    >;
    const topLeft = poly.topLeft;
    const topRight = poly.topRight;
    const bottomRight = poly.bottomRight;
    const bottomLeft = poly.bottomLeft;
    if (!topLeft || !topRight || !bottomRight || !bottomLeft) {
      return null;
    }
    const minX = Math.min(topLeft.x, bottomLeft.x);
    const maxX = Math.max(topRight.x, bottomRight.x);
    const minY = Math.min(topLeft.y, topRight.y);
    const maxY = Math.max(bottomLeft.y, bottomRight.y);
    const width = Math.max(maxX - minX, 0);
    const height = Math.max(maxY - minY, 0);
    if (width <= 0 || height <= 0) {
      return null;
    }
    return { minX, minY, width, height };
  }, [annotationMetadata]);

  const annotationLabel = useMemo(() => {
    if (annotationMetadata && typeof annotationMetadata.label === 'string') {
      const trimmed = annotationMetadata.label.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
    const labelCandidates = [imageMedia?.label, stream.title, stream.description];
    for (const candidate of labelCandidates) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
    }
    return 'Annotation';
  }, [annotationMetadata, imageMedia?.label, stream.description, stream.title]);

  const annotationText = useMemo(() => {
    if (!annotationMetadata) {
      return '';
    }
    if (typeof annotationMetadata.text === 'string' && annotationMetadata.text.trim().length > 0) {
      return annotationMetadata.text.trim();
    }
    if (
      typeof annotationMetadata.label === 'string' &&
      annotationMetadata.label.trim().length > 0
    ) {
      return annotationMetadata.label.trim();
    }
    return '';
  }, [annotationMetadata]);

  const handleOpen = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (!isInteractive) {
      return;
    }
    onOpen?.(streamKey);
  };

  const handleClose = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onClose?.(streamKey);
  };

  const handleMinimize = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onMinimize?.(streamKey);
  };

  const [isEntering, setIsEntering] = useState(false);
  const [shouldFlash, setShouldFlash] = useState(false);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setIsEntering(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!isAnnotation) {
      return;
    }
    setShouldFlash(true);
    const timeout = setTimeout(() => setShouldFlash(false), 900);
    return () => clearTimeout(timeout);
  }, [isAnnotation, annotationMetadata?.annotationId, mediaKey]);

  const rootClasses =
    appearance === 'compact'
      ? 'relative rounded-xl border border-slate-800/70 bg-slate-950/85 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl'
      : 'relative rounded-2xl border border-[#2b3038] bg-[#1c1f24] shadow-xl';
  const previewHeightClass =
    appearance === 'compact'
      ? compactVariant === 'short'
        ? 'h-[150px] min-h-[150px]'
        : 'h-[200px] min-h-[200px]'
      : 'h-[260px] min-h-[260px]';

  return (
    <div
      className={`${rootClasses} transition-all duration-300 ease-out transform ${
        isEntering ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-2 scale-[0.98]'
      }`}
    >
      <div className="relative">
        {isAnnotation && imageMedia && annotationBox ? (
          <div
            className={`w-full rounded-2xl border border-slate-800/70 bg-slate-950 ${previewHeightClass} flex flex-col`}
          >
            <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-2 shrink-0">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Close stream"
                  onClick={handleClose}
                  className="h-2.5 w-2.5 rounded-full bg-[#ff5f56] transition-transform hover:scale-110 active:scale-95"
                  title="Close"
                />
                <button
                  type="button"
                  aria-label="Minimize stream"
                  onClick={handleMinimize}
                  className="h-2.5 w-2.5 rounded-full bg-[#ffbd2e] transition-transform hover:scale-110 active:scale-95"
                  title="Minimize"
                />
                <button
                  type="button"
                  aria-label="Expand stream"
                  onClick={handleOpen}
                  className="h-2.5 w-2.5 rounded-full bg-[#27c93f] transition-transform hover:scale-110 active:scale-95"
                  title="Expand"
                />
                <span className="ml-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
                  {stream.title}
                </span>
              </div>
            </div>
            <div className="relative w-full flex-1 overflow-auto bg-black p-2">
              <img
                key={mediaKey}
                src={imageMedia.src}
                alt={annotationLabel}
                className="block w-full h-auto object-contain"
              />
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  if (isInteractive) {
                    onOpen?.(streamKey);
                  }
                }}
                className={`absolute border-[3px] border-amber-400/90 bg-amber-400/10 transition-all duration-700 ease-out ${
                  shouldFlash ? 'animate-pulse' : ''
                } focus:outline-none focus:ring-2 focus:ring-amber-400/60`}
                style={{
                  left: `${annotationBox.minX * 100}%`,
                  top: `${annotationBox.minY * 100}%`,
                  width: `${annotationBox.width * 100}%`,
                  height: `${annotationBox.height * 100}%`,
                }}
              >
                <span className="pointer-events-none absolute -top-7 left-0 rounded bg-amber-400 px-2 py-0.5 text-[11px] font-semibold text-slate-900 shadow-lg">
                  {annotationLabel}
                </span>
              </button>
            </div>
            {annotationText ? (
              <div className="border-t border-slate-800/80 bg-slate-900/60 px-3 py-2 text-xs text-slate-200 shrink-0">
                {annotationText}
              </div>
            ) : null}
          </div>
        ) : isTerminal ? (
          <div
            className={`w-full rounded-2xl border border-slate-800/70 bg-slate-950 ${previewHeightClass} flex flex-col`}
          >
            <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-2 shrink-0">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Close stream"
                  onClick={handleClose}
                  className="h-2.5 w-2.5 rounded-full bg-[#ff5f56] transition-transform hover:scale-110 active:scale-95"
                  title="Close"
                />
                <button
                  type="button"
                  aria-label="Minimize stream"
                  onClick={handleMinimize}
                  className="h-2.5 w-2.5 rounded-full bg-[#ffbd2e] transition-transform hover:scale-110 active:scale-95"
                  title="Minimize"
                />
                <button
                  type="button"
                  aria-label="Expand stream"
                  onClick={handleOpen}
                  className="h-2.5 w-2.5 rounded-full bg-[#27c93f] transition-transform hover:scale-110 active:scale-95"
                  title="Expand"
                />
                <span className="ml-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
                  {stream.title} Stream
                </span>
              </div>
              <div className="flex items-center gap-2">
                {isInteractive && stream.isLive ? (
                  <button
                    type="button"
                    onClick={handleOpen}
                    className="rounded-full border border-slate-700/70 bg-slate-800/70 px-3 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                  >
                    Interact
                  </button>
                ) : null}
              </div>
            </div>
            <div className="flex-1 overflow-auto">
              <TerminalStreamView
                content={resolvedTerminalPreview}
                className="h-full w-full"
                autoScroll={false}
                variant="compact"
                title="Terminal Stream"
                showHeader={false}
              />
            </div>
            {stream.description && stream.status !== 'running' ? (
              <div className="border-t border-slate-800/80 bg-slate-900/60 px-3 py-2 text-xs text-slate-200 shrink-0">
                {stream.description}
              </div>
            ) : null}
          </div>
        ) : (
          <div
            className={`w-full rounded-2xl border border-slate-800/70 bg-slate-950 ${previewHeightClass} flex flex-col`}
          >
            <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-2 shrink-0">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Close stream"
                  onClick={handleClose}
                  className="h-2.5 w-2.5 rounded-full bg-[#ff5f56] transition-transform hover:scale-110 active:scale-95"
                  title="Close"
                />
                <button
                  type="button"
                  aria-label="Minimize stream"
                  onClick={handleMinimize}
                  className="h-2.5 w-2.5 rounded-full bg-[#ffbd2e] transition-transform hover:scale-110 active:scale-95"
                  title="Minimize"
                />
                <button
                  type="button"
                  aria-label="Expand stream"
                  onClick={handleOpen}
                  className="h-2.5 w-2.5 rounded-full bg-[#27c93f] transition-transform hover:scale-110 active:scale-95"
                  title="Expand"
                />
                <span className="ml-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
                  {stream.title} Stream
                </span>
              </div>
              <div className="flex items-center gap-2">
                {isInteractive && stream.isLive ? (
                  <button
                    type="button"
                    onClick={handleOpen}
                    className="rounded-full border border-slate-700/70 bg-slate-800/70 px-3 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                  >
                    Interact
                  </button>
                ) : null}
                {recordingToggleAvailable ? (
                  <button
                    type="button"
                    onClick={() => {
                      replayToggleRef.current = true;
                      setShowRecording(prev => !prev);
                    }}
                    className="rounded-full border border-slate-700/70 bg-slate-800/70 px-3 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                  >
                    {isRecordingViewActive ? 'View Live' : 'View Replay'}
                  </button>
                ) : null}
              </div>
            </div>
            <div className="relative flex-1 w-full overflow-auto p-2">
              {recordingToggleAvailable && isRecordingViewActive ? (
                <div className="relative w-full">
                  <video
                    key={`recording-${mediaKey}`}
                    className="w-full h-auto object-contain"
                    src={recordingUrl ?? undefined}
                    controls
                    preload="metadata"
                  >
                    <source src={recordingUrl ?? undefined} type="video/webm" />
                    Your browser does not support video playback.
                  </video>
                  <div className="absolute top-2 left-2 rounded-md bg-slate-900/90 px-2 py-1 text-xs font-medium text-slate-200 border border-slate-700/60">
                    Recording Ended
                  </div>
                </div>
              ) : videoMedia ? (
                <video
                  key={mediaKey}
                  className="w-full h-auto object-contain"
                  src={videoMedia.src}
                  autoPlay
                  muted
                  loop
                  playsInline
                >
                  <source src={videoMedia.src} type={videoMedia.mimeType} />
                  Your browser does not support live video playback.
                </video>
              ) : imageMedia ? (
                <img
                  key={mediaKey}
                  src={imageMedia.src}
                  alt={imageMedia.label ?? 'Browser stream preview'}
                  className="w-full h-auto object-contain"
                />
              ) : isText ? (
                <div className="w-full text-left">
                  <pre className="w-full text-xs text-slate-200 whitespace-pre-wrap break-words">
                    <code>{textPreview}</code>
                  </pre>
                </div>
              ) : (
                <div className="flex w-full items-center justify-center bg-slate-950/80 text-[13px] text-slate-400 py-8">
                  Live preview unavailable.
                </div>
              )}
            </div>
            {stream.description && stream.status !== 'running' ? (
              <div className="border-t border-slate-800/80 bg-slate-900/60 px-3 py-2 text-xs text-slate-200 shrink-0">
                {stream.description}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
