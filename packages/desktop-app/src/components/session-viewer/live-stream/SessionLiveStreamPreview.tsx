import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { ArrowDown, ArrowUp } from 'lucide-react';

import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import type { SessionScreenCard } from '../../ToolActivityPanel';
import { mapLiveStreamEntryToScreenCard } from '../../../services/live-stream/presentation';
import { CodePreview } from './CodePreview';
import { TerminalStreamView } from './TerminalStreamView';
import { useTerminalStream } from './useTerminalStream';
import {
  buildRecordingMetadata,
  isRecordingCandidateRelevant,
  normalizeStreamKind,
  sanitizeIdentifier,
  toNonEmptyString,
  type RecordingCandidateBase,
} from './recordingMetadataUtils';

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

interface LiveStreamPreviewProps {
  sessionId: string;
  streamId: string;
  initialCard?: SessionScreenCard | null;
  onOpen?: (streamId?: string) => void;
  onClose?: (streamId?: string) => void;
  onMinimize?: (streamId?: string) => void;
  appearance?: 'default' | 'compact';
  showInteractButton?: boolean;
  skipStoreUpdate?: boolean;
  onMoveForward?: (streamId?: string) => void;
  onMoveBackward?: (streamId?: string) => void;
  canMoveForward?: boolean;
  canMoveBackward?: boolean;
}

const streamStatusToCardStatus = (
  status: 'running' | 'ended' | 'error'
): SessionScreenCard['status'] => {
  switch (status) {
    case 'running':
      return 'running';
    case 'error':
      return 'error';
    case 'ended':
    default:
      return 'done';
  }
};

const streamTypeToKind = (
  streamType?: string | null
): SessionScreenCard['kind'] => {
  switch (streamType) {
    case 'browser':
      return 'browser';
    case 'desktop':
      return 'desktop';
    case 'app':
      return 'app';
    case 'terminal':
      return 'terminal';
    case 'image_annotation':
      return 'image_annotation';
    case 'file':
      return 'file';
    case 'image':
      return 'image';
    case 'video':
      return 'video';
    default:
      return 'other';
  }
};

const stripTruncationNotice = (value: string | null | undefined): string => {
  if (!value) {
    return '';
  }
  const markerIndex = value.indexOf('... [Output truncated');
  if (markerIndex === -1) {
    return value;
  }
  return value.slice(0, markerIndex).trimEnd();
};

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

const isVideoAssetSource = (value?: string | null): boolean => {
  if (!value || typeof value !== 'string') {
    return false;
  }
  const [base] = value.split('?');
  const normalized = base.toLowerCase();
  return (
    normalized.endsWith('.mp4') ||
    normalized.endsWith('.mov') ||
    normalized.endsWith('.m4v') ||
    normalized.endsWith('.webm') ||
    normalized.endsWith('.mkv')
  );
};

type RecordingCandidate = RecordingCandidateBase;

interface RecordingOption extends RecordingCandidate {
  id: string;
  src: string;
  thumbnail: string | null;
  updatedAt?: number;
  durationMs?: number;
  turnIndex?: number | null;
}

export function SessionLiveStreamPreview({
  sessionId,
  streamId,
  initialCard = null,
  onOpen,
  onClose,
  onMinimize,
  appearance = 'default',
  showInteractButton = false,
  skipStoreUpdate = false,
  onMoveForward,
  onMoveBackward,
  canMoveForward = false,
  canMoveBackward = false,
}: LiveStreamPreviewProps) {
  const liveStreams = useSessionStreamingStore(state => state.liveStreams);
  const liveEntry = useMemo(() => liveStreams[sessionId]?.[streamId] ?? null, [liveStreams, sessionId, streamId]);
  const liveCard = useMemo(() => (liveEntry ? mapLiveStreamEntryToScreenCard(liveEntry) : null), [liveEntry]);

  const fallbackCard: SessionScreenCard = useMemo(() => {
    if (initialCard) {
      return initialCard;
    }

    const status = streamStatusToCardStatus(liveEntry?.status ?? 'running');
    const kind = streamTypeToKind(liveEntry?.streamType ?? null);
    return {
      id: streamId,
      streamId,
      sessionId,
      title: liveEntry?.title ?? 'Live Stream',
      kind,
      status,
      timestamp: new Date(liveEntry?.updatedAt ?? Date.now()),
      description: null,
      media: liveCard?.media,
      isLive: liveEntry?.status === 'running',
      lastUpdatedAt: liveEntry?.updatedAt,
      interaction: liveEntry?.interaction ?? null,
      recording: liveEntry?.recording ?? null,
      recordingPath: liveEntry?.recordingPath ?? undefined,
      thumbnailPath: liveEntry?.thumbnailPath ?? undefined,
    } as SessionScreenCard;
  }, [initialCard, liveEntry, liveCard?.media, sessionId, streamId]);

  const displayCard = liveCard ?? fallbackCard;
  const effectiveMedia = displayCard.media ?? null;
  const textMedia = effectiveMedia && effectiveMedia.kind === 'text' ? effectiveMedia : null;
  const videoMedia = effectiveMedia && effectiveMedia.kind === 'video' ? effectiveMedia : null;
  const imageMedia = effectiveMedia && effectiveMedia.kind === 'image' ? effectiveMedia : null;
  const isVideo = Boolean(videoMedia);
  const isText = Boolean(textMedia);
  const isAnnotation = displayCard.kind === 'image_annotation' && Boolean(imageMedia);
  const mediaMetadata = (effectiveMedia && 'metadata' in effectiveMedia
    ? (effectiveMedia.metadata as Record<string, unknown> | null)
    : null) ?? null;
  const liveMediaMetadata = (liveEntry && 'media' in liveEntry && liveEntry?.media && 'metadata' in liveEntry.media
    ? ((liveEntry.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
    : null);
  const combinedMetadata = useMemo(() => {
    const merged: Record<string, unknown> = {};
    let hasEntries = false;
    const push = (source: unknown) => {
      if (!source || typeof source !== 'object' || Array.isArray(source)) {
        return;
      }
      hasEntries = true;
      Object.entries(source as Record<string, unknown>).forEach(([key, value]) => {
        if (value !== undefined && merged[key] === undefined) {
          merged[key] = value;
        }
      });
    };
    push(mediaMetadata);
    push(liveMediaMetadata);
    return hasEntries ? merged : null;
  }, [liveMediaMetadata, mediaMetadata]);
  const terminalMetadata = (textMedia?.metadata ?? mediaMetadata ?? liveMediaMetadata ?? null) as
    | Record<string, unknown>
    | null;
  const combinedMetadataRecord =
    combinedMetadata && typeof combinedMetadata === 'object'
      ? (combinedMetadata as Record<string, unknown>)
      : null;
  const normalizedTargetStreamId =
    typeof streamId === 'string' && streamId.trim().length > 0 ? streamId.trim() : null;
  const sanitizedTargetStreamId = sanitizeIdentifier(normalizedTargetStreamId);
  const targetStreamKind = normalizeStreamKind(displayCard.kind) ?? 'other';
  const targetBundleId =
    toNonEmptyString(combinedMetadataRecord?.desktopAppleBundleId) ??
    toNonEmptyString(combinedMetadataRecord?.appBundleId) ??
    toNonEmptyString(combinedMetadataRecord?.bundleId) ??
    null;
  const isTerminal =
    isText &&
    (textMedia?.format === 'ansi' ||
      displayCard.kind === 'terminal' ||
      streamId.toLowerCase().includes('terminal'));
  const terminalSessionId =
    terminalMetadata && typeof terminalMetadata['terminalSessionId'] === 'string'
      ? (terminalMetadata['terminalSessionId'] as string)
      : null;

  const persistedTerminalContent =
    isTerminal && textMedia ? stripTruncationNotice(textMedia.text ?? '') : '';
  const isLiveTerminalAvailable = Boolean(isTerminal && liveEntry && liveEntry.status === 'running');

  const { content: terminalPreviewContent, lastChunk: terminalPreviewChunk } = useTerminalStream({
    sessionId,
    streamId,
    title: displayCard.title,
    terminalSessionId,
    metadata: terminalMetadata,
    initialContent: persistedTerminalContent,
    enabled: Boolean(isLiveTerminalAvailable),
    skipStoreUpdate,
  });
  const resolvedTerminalPreview = stripTruncationNotice(
    terminalPreviewContent || persistedTerminalContent
  );
  const textPreview = textMedia
    ? stripTruncationNotice(textMedia.text ?? '')
    : null;
  const streamKey = streamId;
  const mediaKey = liveEntry?.updatedAt ?? displayCard.lastUpdatedAt ?? displayCard.timestamp.getTime();
  const canOpenStream = typeof onOpen === 'function';
  const canShowInteractButton = showInteractButton && canOpenStream;

  const streamRecording = liveEntry?.recording ?? displayCard.recording ?? null;
  const recordingCandidates = useMemo(() => {
    const candidates: RecordingCandidate[] = [];
    const baseMetadataRecord =
      mediaMetadata && typeof mediaMetadata === 'object'
        ? (mediaMetadata as Record<string, unknown>)
        : null;
    const mergedMetadataRecord =
      combinedMetadata && typeof combinedMetadata === 'object'
        ? (combinedMetadata as Record<string, unknown>)
        : baseMetadataRecord;

    const defaultRecordingMetadata = buildRecordingMetadata(null, mergedMetadataRecord, {
      streamId,
      streamSanitizedId: sanitizedTargetStreamId,
      streamKind: displayCard.kind,
      streamLabel: displayCard.title ?? null,
      bundleId:
        toNonEmptyString(combinedMetadataRecord?.desktopAppleBundleId) ??
        toNonEmptyString(combinedMetadataRecord?.appBundleId) ??
        toNonEmptyString(combinedMetadataRecord?.bundleId) ??
        null,
      windowIndex: null,
      windowNumber: null,
    });

    const pushCandidate = (
      path?: string | null,
      thumbnail?: string | null,
      updatedAt?: number,
      durationMs?: number,
      overrideMetadata?: Record<string, unknown> | null
    ) => {
      if (!path || typeof path !== 'string' || path.trim().length === 0) {
        return;
      }
      const metadata = buildRecordingMetadata(
        overrideMetadata,
        mergedMetadataRecord,
        defaultRecordingMetadata
      );
      candidates.push({
        path,
        thumbnail: thumbnail ?? null,
        updatedAt,
        durationMs,
        ...metadata,
      });
    };

    if (streamRecording?.current?.src) {
      pushCandidate(
        streamRecording.current.src,
        streamRecording.current.thumbnail ?? null,
        streamRecording.current.updatedAt,
        streamRecording.current.durationMs,
        null
      );
    } else {
      pushCandidate(
        liveEntry?.recordingPath ?? displayCard.recordingPath ?? null,
        liveEntry?.thumbnailPath ?? displayCard.thumbnailPath ?? null,
        liveEntry?.updatedAt ?? displayCard.lastUpdatedAt,
        undefined,
        null
      );
    }

    if (Array.isArray(streamRecording?.history)) {
      for (const asset of streamRecording!.history) {
        pushCandidate(asset.src, asset.thumbnail ?? null, asset.updatedAt, asset.durationMs, null);
      }
    }

    if (baseMetadataRecord) {
      pushCandidate(
        typeof baseMetadataRecord.recordingPath === 'string'
          ? (baseMetadataRecord.recordingPath as string)
          : undefined,
        typeof baseMetadataRecord.thumbnailPath === 'string'
          ? (baseMetadataRecord.thumbnailPath as string)
          : undefined,
        typeof baseMetadataRecord.recordingUpdatedAt === 'number'
          ? (baseMetadataRecord.recordingUpdatedAt as number)
          : undefined,
        typeof baseMetadataRecord.recordingDurationMs === 'number'
          ? (baseMetadataRecord.recordingDurationMs as number)
          : typeof baseMetadataRecord.durationMs === 'number'
            ? (baseMetadataRecord.durationMs as number)
            : typeof baseMetadataRecord.durationSeconds === 'number'
              ? (baseMetadataRecord.durationSeconds as number) * 1000
              : undefined,
        baseMetadataRecord
      );
    }

    if (baseMetadataRecord && Array.isArray(baseMetadataRecord.recordingHistory)) {
      for (const entry of baseMetadataRecord.recordingHistory as Array<Record<string, unknown>>) {
        pushCandidate(
          typeof entry?.recordingPath === 'string' ? (entry.recordingPath as string) : undefined,
          typeof entry?.thumbnailPath === 'string' ? (entry.thumbnailPath as string) : undefined,
          typeof entry?.updatedAt === 'number' ? (entry.updatedAt as number) : undefined,
          typeof entry?.durationMs === 'number'
            ? (entry.durationMs as number)
            : typeof entry?.durationSeconds === 'number'
              ? (entry.durationSeconds as number) * 1000
              : undefined,
          entry
        );
      }
    }

    return candidates;
  }, [
    combinedMetadata,
    combinedMetadataRecord,
    displayCard.kind,
    displayCard.lastUpdatedAt,
    displayCard.recordingPath,
    displayCard.thumbnailPath,
    displayCard.title,
    liveEntry?.recordingPath,
    liveEntry?.thumbnailPath,
    liveEntry?.updatedAt,
    mediaMetadata,
    streamId,
    sanitizedTargetStreamId,
    streamRecording?.current,
    streamRecording?.history,
  ]);

  const recordingOptions = useMemo(() => {
    const candidateOptions: RecordingOption[] = [];

    for (const candidate of recordingCandidates) {
      if (!candidate.path) {
        continue;
      }
      if (
        !isRecordingCandidateRelevant(
          candidate,
          normalizedTargetStreamId,
          targetStreamKind,
          targetBundleId,
          sanitizedTargetStreamId
        )
      ) {
        continue;
      }

      const resolvedSrc = resolveSessionAssetSrc([candidate.path]) ?? candidate.path;
      const resolvedThumb = candidate.thumbnail
        ? (resolveSessionAssetSrc([candidate.thumbnail]) ?? candidate.thumbnail)
        : null;

      candidateOptions.push({
        id: candidate.path,
        src: resolvedSrc,
        thumbnail: resolvedThumb,
        updatedAt: candidate.updatedAt,
        durationMs: candidate.durationMs,
        path: candidate.path,
        streamId: candidate.streamId,
        streamKind: candidate.streamKind,
        streamLabel: candidate.streamLabel,
        bundleId: candidate.bundleId,
        windowIndex: candidate.windowIndex,
        windowNumber: candidate.windowNumber,
        streamSanitizedId: candidate.streamSanitizedId,
        turnIndex: candidate.turnIndex ?? null,
      });
    }

    const pathSeen = new Set<string>();
    const turnSelections = new Map<number, RecordingOption>();
    const deduped: RecordingOption[] = [];

    for (const option of candidateOptions) {
      if (!option.path || pathSeen.has(option.path)) {
        continue;
      }

      if (typeof option.turnIndex === 'number') {
        const existing = turnSelections.get(option.turnIndex);
        const existingScore = existing ? existing.updatedAt ?? 0 : -Infinity;
        const candidateScore = option.updatedAt ?? 0;
        const preferCandidate =
          candidateScore > existingScore ||
          (candidateScore === existingScore && option.path.includes(sanitizedTargetStreamId ?? ''));

        if (preferCandidate) {
          turnSelections.set(option.turnIndex, option);
        }
      } else if (!pathSeen.has(option.path)) {
        pathSeen.add(option.path);
        deduped.push(option);
      }
    }

    turnSelections.forEach(option => {
      if (option.path && !pathSeen.has(option.path)) {
        pathSeen.add(option.path);
        deduped.push(option);
      }
    });

    deduped.sort((a, b) => {
      if (
        typeof a.turnIndex === 'number' &&
        typeof b.turnIndex === 'number' &&
        a.turnIndex !== b.turnIndex
      ) {
        return a.turnIndex - b.turnIndex;
      }
      const aTime = a.updatedAt ?? 0;
      const bTime = b.updatedAt ?? 0;
      return bTime - aTime;
    });

    return deduped;
  }, [
    normalizedTargetStreamId,
    recordingCandidates,
    sanitizedTargetStreamId,
    targetBundleId,
    targetStreamKind,
  ]);

  const recordingAvailable = recordingOptions.length > 0;
  const recordingPending = useMemo(() => {
    if (streamRecording?.pending === true) {
      return true;
    }
    const metadataSource = mediaMetadata ?? liveMediaMetadata;
    if (metadataSource && typeof metadataSource === 'object') {
      const pendingValue = (metadataSource as Record<string, unknown>).recordingPending;
      if (pendingValue === true || pendingValue === 'true') {
        return true;
      }
    }
    return false;
  }, [liveMediaMetadata, mediaMetadata, streamRecording?.pending]);
  const streamFinished =
    displayCard.status === 'done' ||
    displayCard.status === 'error' ||
    displayCard.isLive === false;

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
  }, [streamKey, mediaKey, recordingOptions]);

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

  const primaryRecording =
    recordingOptions.length > 0
      ? recordingOptions[recordingOptions.length - 1]
      : null;
  const primaryRecordingIsVideo = useMemo(
    () => isVideoAssetSource(primaryRecording?.src ?? primaryRecording?.id ?? null),
    [primaryRecording?.id, primaryRecording?.src]
  );
  const recordingToggleAvailable = Boolean(recordingAvailable && primaryRecording && primaryRecordingIsVideo);
  const isRecordingViewActive = Boolean(recordingToggleAvailable && streamFinished);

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
      displayCard.thumbnailPath,
      mediaMetadata && typeof mediaMetadata === 'object'
        ? (mediaMetadata.thumbnailPath as string | undefined)
        : undefined,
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
    displayCard.thumbnailPath,
    imageMedia?.metadata,
    mediaMetadata,
    primaryRecording?.thumbnail,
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
    const labelCandidates = [imageMedia?.label, displayCard.title, displayCard.description];
    for (const candidate of labelCandidates) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
    }
    return 'Annotation';
  }, [annotationMetadata, displayCard.description, displayCard.title, imageMedia?.label]);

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
    (child: ReactNode, options?: { scrollable?: boolean; className?: string }) => (
      <div className={`relative flex-1 min-h-0 w-full p-1 ${options?.className ?? ''}`}>
        <div
          className={
            options?.scrollable
              ? 'h-full w-full overflow-auto rounded-xl bg-blue-950'
              : 'flex h-full w-full items-center justify-center overflow-hidden rounded-xl bg-blue-950'
          }
        >
          <div
            className={
              options?.scrollable
                ? 'h-full w-full'
                : 'flex w-full items-center justify-center'
            }
          >
            {child}
          </div>
        </div>
      </div>
    ),
    []
  );

  const streamStatusMessage = useMemo(() => {
    if (typeof displayCard.description === 'string' && displayCard.description.trim()) {
      return displayCard.description.trim();
    }
    const metadataSources: Array<Record<string, unknown> | null> = [
      mediaMetadata,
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
  }, [displayCard.description, imageMedia?.metadata, mediaMetadata]);

  const renderAssetPlaceholder = useCallback(
    (message?: string) =>
      renderMediaShell(
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center">
          <span className="text-sm font-medium text-slate-200">Stream preview unavailable.</span>
          {message ? <span className="text-xs text-slate-400">{message}</span> : null}
          <span className="text-xs text-slate-500">
            Open the stream fullscreen to review the recorded session.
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
    if (!canOpenStream) {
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

  const handleMoveForward = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (!canMoveForward) {
      return;
    }
    onMoveForward?.(streamKey);
  };

  const handleMoveBackward = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (!canMoveBackward) {
      return;
    }
    onMoveBackward?.(streamKey);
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
        ? 'h-[180px] min-h-[180px]' : 'h-[260px] min-h-[260px]';

  const renderWindowControlButtons = () => (
    <>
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
      {(onMoveForward || onMoveBackward) ? (
        <span className="ml-2 flex items-center gap-1.5">
          {onMoveForward ? (
            <button
              type="button"
              aria-label="Move stream earlier"
              onClick={handleMoveForward}
              disabled={!canMoveForward}
              className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-slate-700/70 bg-slate-900/70 text-slate-200 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
              title="Move earlier"
            >
              <ArrowUp className="h-3 w-3" />
            </button>
          ) : null}
          {onMoveBackward ? (
            <button
              type="button"
              aria-label="Move stream later"
              onClick={handleMoveBackward}
              disabled={!canMoveBackward}
              className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-slate-700/70 bg-slate-900/70 text-slate-200 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
              title="Move later"
            >
              <ArrowDown className="h-3 w-3" />
            </button>
          ) : null}
        </span>
      ) : null}
    </>
  );

  return (
    <div
      className={`${rootClasses} min-h-0 shrink-0 transition-all duration-300 ease-out transform ${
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
                {renderWindowControlButtons()}
                <span className="ml-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
                  {displayCard.title}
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
                  if (canOpenStream) {
                    onOpen?.(streamId);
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
                {renderWindowControlButtons()}
                <span className="ml-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
                  {displayCard.title} Stream
                </span>
              </div>
              <div className="flex items-center gap-2">
                {canShowInteractButton && displayCard.isLive ? (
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
            <div className="flex-1 min-h-0 overflow-hidden">
              <TerminalStreamView
                content={resolvedTerminalPreview}
                chunk={terminalPreviewChunk}
                className="h-full w-full"
                autoScroll={false}
                variant="compact"
                title="Terminal"
                showHeader={false}
                streamId={streamId}
              />
            </div>
            {displayCard.description && displayCard.status !== 'running' ? (
              <div className="border-t border-slate-800/80 bg-slate-900/60 px-3 py-2 text-xs text-slate-200 shrink-0">
                {displayCard.description}
              </div>
            ) : null}
          </div>
        ) : (
          <div
            className={`w-full rounded-2xl border border-slate-800/70 bg-slate-950 ${previewHeightClass} flex flex-col min-h-0 ${displayCard.kind === 'file' ? '' : 'overflow-hidden'}`}
          >
            <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-2 shrink-0">
              <div className="flex items-center gap-1.5">
                {renderWindowControlButtons()}
                <span className="ml-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
                  {displayCard.title} Stream
                </span>
              </div>
              <div className="flex items-center gap-2">
                {canShowInteractButton && displayCard.isLive ? (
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
                const recordingTurnLabel =
                  typeof primaryRecording?.turnIndex === 'number'
                    ? `Turn ${primaryRecording.turnIndex + 1}`
                    : null;
                return (
                  <div className="relative w-full flex-1 box-border p-1 min-h-0">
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
                      {recordingPending ? (
                        <div className="pointer-events-none absolute left-3 top-3 rounded-md border border-slate-700/60 bg-slate-900/90 px-2 py-1 text-xs font-semibold uppercase tracking-[0.18em] text-slate-200">
                          Generating Replay…
                        </div>
                      ) : null}
                      {recordingTurnLabel ? (
                        <div className="pointer-events-none absolute right-3 top-3 rounded-md bg-slate-900/85 px-2 py-1 text-[11px] font-semibold text-slate-200">
                          {recordingTurnLabel}
                        </div>
                      ) : null}
                      {recordingDuration ? (
                        <div className="pointer-events-none absolute right-3 bottom-3 rounded-md bg-slate-900/80 px-2 py-1 text-[10px] font-medium text-slate-200">
                          {recordingDuration}
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              }

              if (videoMedia && liveVideoSrc && !assetError) {
                return (
                  <div className="relative w-full flex-1 box-border p-1 min-h-0">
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
                if (displayCard.kind === 'file') {
                  return (
                    <div className="relative flex-1 min-h-0 w-full p-1 flex flex-col">
                      <CodePreview
                        value={textPreview}
                        language={textMedia?.format ?? undefined}
                        className="flex-1 min-h-0 rounded-xl"
                        scrollable
                        textSize="xxs"
                      />
                    </div>
                  );
                }
                // Render plain text status messages as centered text
                if (textMedia?.format === 'plain') {
                  return renderMediaShell(
                    <div className="flex h-full w-full items-center justify-center p-4 text-center">
                      <span className="text-sm font-medium text-slate-200">{textPreview}</span>
                    </div>
                  );
                }
                // Render ANSI terminal output via TerminalStreamView
                return renderMediaShell(
                  <TerminalStreamView
                    content={textPreview}
                    className="h-full w-full"
                    variant="compact"
                    showHeader={false}
                    streamId={`${streamId}-preview`}
                    interactive={false}
                  />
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
            {displayCard.description && displayCard.status !== 'running' ? (
              <div className="border-t border-slate-800/80 bg-slate-900/60 px-3 py-2 text-xs text-slate-200 shrink-0">
                {displayCard.description}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
