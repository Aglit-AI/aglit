import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import type { SessionScreenCard } from '../../ToolActivityPanel';
import { mapLiveStreamEntryToScreenCard } from '../session-dialog/streamUtils';
import { TerminalStreamView } from './TerminalStreamView';
import { useTerminalStream } from './useTerminalStream';

interface BoundingBoxCorner {
  x: number;
  y: number;
  [key: string]: unknown;
}

interface NormalizedBoundingBoxRecord {
  topLeft?: BoundingBoxCorner;
  topRight?: BoundingBoxCorner;
  bottomRight?: BoundingBoxCorner;
  bottomLeft?: BoundingBoxCorner;
  [key: string]: unknown;
}

interface AnnotationMetadataRecord {
  annotation?: AnnotationMetadataRecord;
  normalizedBoundingBox?: unknown;
  boundingBox?: unknown;
  label?: unknown;
  text?: unknown;
  annotationId?: unknown;
  statusMessage?: unknown;
  reason?: unknown;
  thumbnailPath?: unknown;
  [key: string]: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isBoundingBoxCorner = (value: unknown): value is BoundingBoxCorner => {
  if (!isRecord(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return typeof candidate.x === 'number' && typeof candidate.y === 'number';
};

const isNormalizedBoundingBox = (value: unknown): value is NormalizedBoundingBoxRecord => {
  if (!isRecord(value)) {
    return false;
  }
  const candidate = value as NormalizedBoundingBoxRecord;
  return (
    isBoundingBoxCorner(candidate.topLeft) &&
    isBoundingBoxCorner(candidate.topRight) &&
    isBoundingBoxCorner(candidate.bottomRight) &&
    isBoundingBoxCorner(candidate.bottomLeft)
  );
};

const selectAnnotationMetadata = (value: unknown): AnnotationMetadataRecord | null => {
  if (!isRecord(value)) {
    return null;
  }

  const candidate = value as AnnotationMetadataRecord;
  if (candidate.annotation && isRecord(candidate.annotation)) {
    return candidate.annotation;
  }

  if (
    'normalizedBoundingBox' in candidate ||
    'boundingBox' in candidate ||
    'label' in candidate ||
    'text' in candidate
  ) {
    return candidate;
  }

  return null;
};

type CompactVariant = 'regular' | 'short';

interface LiveStreamPreviewProps {
  stream: SessionScreenCard;
  onOpen?: (streamId?: string) => void;
  onClose?: (streamId?: string) => void;
  onMinimize?: (streamId?: string) => void;
  appearance?: 'default' | 'compact';
  compactVariant?: CompactVariant;
  showInteractButton?: boolean;
  skipStoreUpdate?: boolean;
}

const formatRecordingDuration = (durationMs?: number): string | null => {
  if (!durationMs || !Number.isFinite(durationMs) || durationMs < 1000) {
    return null;
  }
  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return `${hours}h ${remainingMinutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds.toString().padStart(2, '0')}s`;
  }
  return `${seconds}s`;
};

export function SessionLiveStreamPreview({
  stream,
  onOpen,
  onClose,
  onMinimize,
  appearance = 'default',
  compactVariant = 'regular',
  showInteractButton = false,
  skipStoreUpdate = false,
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

    const targetStreamId = rawStreamId || stream.streamId || stream.id || null;
    if (!targetStreamId) {
      return null;
    }

    const sessionStreams = liveStreams[owningSessionId];
    if (!sessionStreams) {
      return null;
    }

    const exactMatch = sessionStreams[targetStreamId];
    if (exactMatch) {
      return exactMatch;
    }

    const sanitize = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '').toLowerCase();

    const normalizedTarget = sanitize(targetStreamId.includes(':')
      ? targetStreamId.slice(targetStreamId.indexOf(':') + 1)
      : targetStreamId);

    for (const [entryStreamId, entry] of Object.entries(sessionStreams)) {
      const normalizedEntry = sanitize(
        entryStreamId.includes(':')
          ? entryStreamId.slice(entryStreamId.indexOf(':') + 1)
          : entryStreamId
      );
      if (normalizedEntry === normalizedTarget) {
        return entry;
      }
    }

    return null;
  }, [liveStreams, owningSessionId, rawStreamId, stream.id, stream.streamId]);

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

  const explicitAgentId = useMemo(() => {
    if (typeof stream.agentId === 'string' && stream.agentId.trim().length > 0) {
      return stream.agentId.trim();
    }
    const metaAgent =
      terminalMetadata && typeof terminalMetadata['agentId'] === 'string'
        ? (terminalMetadata['agentId'] as string).trim()
        : null;
    if (metaAgent) {
      return metaAgent;
    }
    if (metadataSessionId && liveEntry) {
      const entryAgent = liveEntry.agentId;
      if (entryAgent && entryAgent.trim().length > 0) {
        return entryAgent.trim();
      }
    }
    return null;
  }, [liveEntry, metadataSessionId, stream.agentId, terminalMetadata]);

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
    skipStoreUpdate,
    agentId: explicitAgentId ?? undefined,
  });
  const resolvedTerminalPreview = terminalPreviewContent || persistedTerminalContent;
  const textPreview = textMedia ? textMedia.text.split('\n').slice(-8).join('\n') : null;
  const streamKey = rawStreamId ?? '';
  const mediaKey = stream.lastUpdatedAt ?? stream.timestamp.getTime();
  const isInteractive = showInteractButton && typeof onOpen === 'function';

  const recordingCandidates = useMemo(() => {
    const candidates: Array<{
      path?: string | null;
      thumbnail?: string | null;
      updatedAt?: number;
      durationMs?: number;
    }> = [];
    const pushCandidate = (
      path?: string | null,
      thumbnail?: string | null,
      updatedAt?: number,
      durationMs?: number
    ) => {
      if (!path || typeof path !== 'string' || path.trim().length === 0) {
        return;
      }
      candidates.push({ path, thumbnail, updatedAt, durationMs });
    };

    pushCandidate(stream.recordingPath, stream.thumbnailPath, stream.lastUpdatedAt);

    const mediaMeta =
      stream.media && typeof stream.media === 'object' && stream.media?.metadata
        ? (stream.media.metadata as Record<string, unknown> | null)
        : null;

    if (mediaMeta) {
      pushCandidate(
        typeof mediaMeta.recordingPath === 'string' ? mediaMeta.recordingPath : undefined,
        typeof mediaMeta.thumbnailPath === 'string' ? mediaMeta.thumbnailPath : undefined,
        typeof mediaMeta.recordingUpdatedAt === 'number'
          ? (mediaMeta.recordingUpdatedAt as number)
          : undefined,
        typeof mediaMeta.recordingDurationMs === 'number'
          ? (mediaMeta.recordingDurationMs as number)
          : typeof mediaMeta.durationMs === 'number'
            ? (mediaMeta.durationMs as number)
            : typeof mediaMeta.durationSeconds === 'number'
              ? (mediaMeta.durationSeconds as number) * 1000
              : undefined
      );

      if (Array.isArray(mediaMeta.recordingHistory)) {
        for (const entry of mediaMeta.recordingHistory as Array<Record<string, unknown>>) {
          pushCandidate(
            typeof entry?.recordingPath === 'string' ? (entry.recordingPath as string) : undefined,
            typeof entry?.thumbnailPath === 'string' ? (entry.thumbnailPath as string) : undefined,
            typeof entry?.updatedAt === 'number' ? (entry.updatedAt as number) : undefined,
            typeof entry?.durationMs === 'number'
              ? (entry.durationMs as number)
              : typeof entry?.durationSeconds === 'number'
                ? (entry.durationSeconds as number) * 1000
                : undefined
          );
        }
      }
    }

    return candidates;
  }, [stream.recordingPath, stream.thumbnailPath, stream.media?.metadata, stream.lastUpdatedAt]);

  const recordingOptions = useMemo(() => {
    const seen = new Set<string>();
    const options: Array<{
      id: string;
      src: string;
      thumbnail?: string | null;
      updatedAt?: number;
      durationMs?: number;
    }> = [];

    for (const candidate of recordingCandidates) {
      if (!candidate.path || seen.has(candidate.path)) {
        continue;
      }
      seen.add(candidate.path);
      const resolvedSrc = resolveSessionAssetSrc([candidate.path]) ?? candidate.path;
      const resolvedThumb = candidate.thumbnail
        ? (resolveSessionAssetSrc([candidate.thumbnail]) ?? candidate.thumbnail)
        : null;
      options.push({
        id: candidate.path,
        src: resolvedSrc,
        thumbnail: resolvedThumb,
        updatedAt: candidate.updatedAt,
        durationMs: candidate.durationMs,
      });
    }

    options.sort((a, b) => {
      const aTime = a.updatedAt ?? 0;
      const bTime = b.updatedAt ?? 0;
      return bTime - aTime;
    });

    return options;
  }, [recordingCandidates]);

  const recordingAvailable = recordingOptions.length > 0;
  const recordingPending = useMemo(() => {
    const metadataSource =
      stream.media && typeof stream.media === 'object' && stream.media !== null
        ? ((stream.media as { metadata?: unknown }).metadata ?? null)
        : null;
    if (metadataSource && typeof metadataSource === 'object') {
      const pendingValue = (metadataSource as Record<string, unknown>).recordingPending;
      if (pendingValue === true || pendingValue === 'true') {
        return true;
      }
    }
    return false;
  }, [stream.media]);
  const streamFinished = stream.status === 'done' || stream.status === 'error';
  const [showRecording, setShowRecording] = useState(() => recordingAvailable && streamFinished);
  const replayToggleRef = useRef(false);

  const [assetError, setAssetError] = useState(false);
  const [imageOverrideSrc, setImageOverrideSrc] = useState<string | null>(null);
  const [assetRetryCount, setAssetRetryCount] = useState(0);
  const [videoRetryCount, setVideoRetryCount] = useState(0);
  const [videoCacheBuster, setVideoCacheBuster] = useState<number | null>(null);
  const mediaRetryTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const videoRetryTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const recordingPollIntervalRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    setAssetError(false);
    setImageOverrideSrc(null);
    setAssetRetryCount(0);
    setVideoRetryCount(0);
    setVideoCacheBuster(null);
    if (mediaRetryTimeoutRef.current) {
      clearTimeout(mediaRetryTimeoutRef.current);
      mediaRetryTimeoutRef.current = null;
    }
    if (videoRetryTimeoutRef.current) {
      clearTimeout(videoRetryTimeoutRef.current);
      videoRetryTimeoutRef.current = null;
    }
    if (recordingPollIntervalRef.current) {
      clearInterval(recordingPollIntervalRef.current);
      recordingPollIntervalRef.current = null;
    }
  }, [streamKey, mediaKey, recordingOptions, showRecording]);

  useEffect(() => {
    return () => {
      if (mediaRetryTimeoutRef.current) {
        clearTimeout(mediaRetryTimeoutRef.current);
        mediaRetryTimeoutRef.current = null;
      }
      if (videoRetryTimeoutRef.current) {
        clearTimeout(videoRetryTimeoutRef.current);
        videoRetryTimeoutRef.current = null;
      }
      if (recordingPollIntervalRef.current) {
        clearInterval(recordingPollIntervalRef.current);
        recordingPollIntervalRef.current = null;
      }
    };
  }, []);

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

  useEffect(() => {
    if (!recordingPending || !streamFinished) {
      if (recordingPollIntervalRef.current) {
        clearInterval(recordingPollIntervalRef.current);
        recordingPollIntervalRef.current = null;
      }
      return;
    }

    const poll = () => {
      setVideoCacheBuster(Date.now());
    };

    poll();
    const interval = setInterval(poll, 2500);
    recordingPollIntervalRef.current = interval;

    return () => {
      clearInterval(interval);
      recordingPollIntervalRef.current = null;
    };
  }, [recordingPending, streamFinished]);

  const primaryRecording = recordingOptions[0] ?? null;
  const recordingToggleAvailable = Boolean(recordingAvailable && primaryRecording);
  const isRecordingViewActive = Boolean(recordingToggleAvailable && showRecording);

  const annotationMetadata = useMemo<AnnotationMetadataRecord | null>(() => {
    if (!isAnnotation || !imageMedia?.metadata) {
      return null;
    }
    return selectAnnotationMetadata(imageMedia.metadata);
  }, [imageMedia?.metadata, isAnnotation]);

  const annotationBox = useMemo(() => {
    if (!annotationMetadata) {
      return null;
    }
    const boxSource =
      annotationMetadata.normalizedBoundingBox ?? annotationMetadata.boundingBox ?? null;
    if (!isNormalizedBoundingBox(boxSource)) {
      return null;
    }
    const { topLeft, topRight, bottomRight, bottomLeft } = boxSource;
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

  const annotationId = useMemo(() => {
    if (!annotationMetadata) {
      return null;
    }
    return typeof annotationMetadata.annotationId === 'string'
      ? annotationMetadata.annotationId
      : null;
  }, [annotationMetadata]);

  const fallbackThumbnailSrc = useMemo(() => {
    const candidates: Array<string | null | undefined> = [
      primaryRecording?.thumbnail,
      stream.thumbnailPath,
      stream.media?.metadata &&
      typeof stream.media.metadata === 'object' &&
      stream.media.metadata &&
      'thumbnailPath' in stream.media.metadata
        ? (stream.media.metadata.thumbnailPath as string)
        : null,
      imageMedia?.metadata && typeof imageMedia.metadata === 'object'
        ? ((imageMedia.metadata as Record<string, unknown>).thumbnailPath as string | undefined)
        : undefined,
    ];

    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        const resolved = resolveSessionAssetSrc([candidate]);
        return resolved ?? candidate;
      }
    }
    return null;
  }, [
    imageMedia?.metadata,
    primaryRecording?.thumbnail,
    stream.media?.metadata,
    stream.thumbnailPath,
  ]);

  const resolvedImageSrc = imageOverrideSrc ?? (imageMedia ? imageMedia.src : null);

  const recordingSrc = useMemo(() => {
    const src = primaryRecording?.src ?? null;
    if (!src) {
      return null;
    }
    if (videoCacheBuster) {
      const joiner = src.includes('?') ? '&' : '?';
      return `${src}${joiner}retry=${videoCacheBuster}`;
    }
    return src;
  }, [primaryRecording?.src, videoCacheBuster]);

  const liveVideoSrc = useMemo(() => {
    const src = videoMedia?.src;
    if (!src) return null;
    if (videoCacheBuster) {
      const joiner = src.includes('?') ? '&' : '?';
      return `${src}${joiner}retry=${videoCacheBuster}`;
    }
    return src;
  }, [videoMedia?.src, videoCacheBuster]);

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

  const renderMediaShell = useCallback(
    (child: ReactNode, options?: { scrollable?: boolean }) => (
      <div className="relative flex-1 min-h-0 w-full p-2">
        <div
          className={
            options?.scrollable
              ? 'h-full w-full overflow-auto rounded-xl bg-slate-900/80'
              : 'flex h-full w-full items-center justify-center overflow-hidden rounded-xl bg-slate-900/80'
          }
        >
          <div className="flex w-full items-center justify-center p-1">{child}</div>
        </div>
      </div>
    ),
    []
  );

  const streamStatusMessage = useMemo(() => {
    if (typeof stream.description === 'string' && stream.description.trim()) {
      return stream.description.trim();
    }
    const metadataSources: Array<Record<string, unknown> | null> = [
      stream.media && typeof stream.media === 'object' && stream.media && 'metadata' in stream.media
        ? (stream.media.metadata as Record<string, unknown>)
        : null,
      imageMedia?.metadata && typeof imageMedia.metadata === 'object'
        ? (imageMedia.metadata as Record<string, unknown>)
        : null,
    ];

    for (const metadata of metadataSources) {
      if (!metadata) continue;
      if (typeof metadata.statusMessage === 'string' && metadata.statusMessage.trim()) {
        return metadata.statusMessage.trim();
      }
      if (typeof metadata.reason === 'string' && metadata.reason.trim()) {
        return metadata.reason.trim();
      }
    }
    return null;
  }, [imageMedia?.metadata, stream.description, stream.media]);

  const renderAssetPlaceholder = useCallback(
    (message?: string) =>
      renderMediaShell(
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center">
          <span className="text-sm font-medium text-slate-200">Stream preview unavailable.</span>
          {message ? <span className="text-xs text-slate-400">{message}</span> : null}
          <span className="text-xs text-slate-500">
            Check the session recordings to review the captured replay.
          </span>
        </div>
      ),
    [renderMediaShell]
  );

  const handleImageError = useCallback(() => {
    const currentSrc = resolvedImageSrc;
    if (imageOverrideSrc === null && fallbackThumbnailSrc && fallbackThumbnailSrc !== currentSrc) {
      setImageOverrideSrc(fallbackThumbnailSrc);
      setAssetRetryCount(0);
      setAssetError(false);
      return;
    }
    if (currentSrc && assetRetryCount < 2) {
      const joiner = currentSrc.includes('?') ? '&' : '?';
      const nextSrc = `${currentSrc}${joiner}retry=${Date.now()}`;
      if (mediaRetryTimeoutRef.current) {
        clearTimeout(mediaRetryTimeoutRef.current);
      }
      mediaRetryTimeoutRef.current = setTimeout(() => {
        setImageOverrideSrc(nextSrc);
      }, 600);
      setAssetRetryCount(prev => prev + 1);
      setAssetError(false);
      return;
    }
    setAssetError(true);
  }, [assetRetryCount, fallbackThumbnailSrc, imageOverrideSrc, resolvedImageSrc]);

  const handleVideoError = useCallback(() => {
    if (recordingPending) {
      if (videoRetryTimeoutRef.current) {
        clearTimeout(videoRetryTimeoutRef.current);
      }
      videoRetryTimeoutRef.current = setTimeout(() => {
        setVideoCacheBuster(Date.now());
      }, 1500);
      setAssetError(false);
      return;
    }

    setVideoRetryCount(prev => {
      if (prev < 2) {
        if (videoRetryTimeoutRef.current) {
          clearTimeout(videoRetryTimeoutRef.current);
        }
        videoRetryTimeoutRef.current = setTimeout(() => {
          setVideoCacheBuster(Date.now());
        }, 700);
        setAssetError(false);
        return prev + 1;
      }
      setAssetError(true);
      return prev;
    });
  }, [recordingPending]);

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
  }, [isAnnotation, annotationId, mediaKey]);

  const rootClasses =
    appearance === 'compact'
      ? 'relative rounded-xl border border-slate-800/70 bg-slate-950/85 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden'
      : 'relative rounded-2xl border border-[#2b3038] bg-[#1c1f24] shadow-xl overflow-hidden';
  const previewHeightClass =
    appearance === 'compact'
      ? compactVariant === 'short'
        ? 'h-[150px] min-h-[150px]'
        : 'h-[200px] min-h-[200px]'
      : 'h-[260px] min-h-[260px]';

  return (
    <div
      className={`${rootClasses} min-h-0 transition-all duration-300 ease-out transform ${
        isEntering ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-2 scale-[0.98]'
      }`}
    >
      <div className="relative">
        {isAnnotation && imageMedia && annotationBox ? (
          <div
            className={`w-full rounded-2xl border border-slate-800/70 bg-slate-950 ${previewHeightClass} flex flex-col min-h-0 overflow-hidden`}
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
            className={`w-full rounded-2xl border border-slate-800/70 bg-slate-950 ${previewHeightClass} flex flex-col min-h-0 overflow-hidden`}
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
                title="Terminal"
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
            className={`w-full rounded-2xl border border-slate-800/70 bg-slate-950 ${previewHeightClass} flex flex-col min-h-0 overflow-hidden`}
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
            {(() => {
              if (recordingPending) {
                return renderAssetPlaceholder('Generating desktop replay…');
              }
              if (recordingToggleAvailable && isRecordingViewActive) {
                if (!recordingSrc) {
                  return renderAssetPlaceholder(streamStatusMessage ?? undefined);
                }
                if (assetError) {
                  return renderAssetPlaceholder(streamStatusMessage ?? undefined);
                }
                const recordingDuration = formatRecordingDuration(primaryRecording?.durationMs);
                return (
                  <div className="relative w-full flex-1 box-border p-2 min-h-0">
                    <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-xl bg-black">
                      <video
                        key={`recording-${mediaKey}-${videoCacheBuster ?? 'stable'}`}
                        className="h-full w-full select-none object-contain"
                        style={{ maxHeight: '100%', maxWidth: '100%' }}
                        src={recordingSrc}
                        controls
                        preload="metadata"
                        onError={handleVideoError}
                      >
                        <source src={recordingSrc} type="video/webm" />
                        Your browser does not support video playback.
                      </video>
                      <div className="pointer-events-none absolute left-3 top-3 rounded-md border border-slate-700/60 bg-slate-900/90 px-2 py-1 text-xs font-semibold uppercase tracking-[0.18em] text-slate-200">
                        {recordingPending
                          ? 'Generating Replay…'
                          : stream.kind === 'desktop'
                            ? 'Desktop Stream Ended'
                            : 'App Closed'}
                      </div>
                      {recordingDuration ? (
                        <div className="pointer-events-none absolute right-3 top-3 rounded-md bg-slate-900/85 px-2 py-1 text-[11px] font-medium text-slate-200">
                          {recordingDuration}
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              }

              if (videoMedia && liveVideoSrc && !assetError) {
                return (
                  <div className="relative w-full flex-1 box-border p-2 min-h-0">
                    <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-xl bg-black">
                      <video
                        key={`${mediaKey}-${videoCacheBuster ?? 'stable'}`}
                        className="h-full w-full select-none object-contain"
                        style={{ maxHeight: '100%', maxWidth: '100%' }}
                        src={liveVideoSrc}
                        autoPlay
                        muted
                        loop
                        playsInline
                        onError={handleVideoError}
                      >
                        <source src={liveVideoSrc} type={videoMedia.mimeType} />
                        Your browser does not support live video playback.
                      </video>
                    </div>
                  </div>
                );
              }

              if (resolvedImageSrc && !assetError) {
                return renderMediaShell(
                  <img
                    key={`${mediaKey}-${assetRetryCount}`}
                    src={resolvedImageSrc}
                    alt={imageMedia?.label ?? 'Browser stream preview'}
                    className="max-h-full w-auto max-w-full rounded-lg object-contain"
                    onError={handleImageError}
                  />
                );
              }

              if (isText && textPreview) {
                return renderMediaShell(
                  <div className="w-full px-2 py-1 text-left">
                    <pre className="w-full whitespace-pre-wrap break-words text-xs text-slate-200">
                      <code>{textPreview}</code>
                    </pre>
                  </div>,
                  { scrollable: true }
                );
              }

              if (assetError || (!videoMedia && !imageMedia && !isText)) {
                return renderAssetPlaceholder(streamStatusMessage ?? undefined);
              }

              return renderMediaShell(
                <div className="flex h-full w-full items-center justify-center px-4 py-8 text-center text-sm text-slate-400">
                  Live preview unavailable.
                </div>
              );
            })()}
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
