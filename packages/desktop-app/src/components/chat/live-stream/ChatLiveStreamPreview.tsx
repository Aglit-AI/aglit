import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { StreamAnnotationBoundingBox, StreamAnnotationLabel } from '@aglit-ai/types';
import { ArrowDown, ArrowUp } from 'lucide-react';

import { mapLiveStreamEntryToScreenCard } from '../../../services/live-stream/presentation';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import {
  computeNormalizedAnnotationBox,
  extractAnnotationMetadata,
} from '../../../utils/annotationMetadata';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import type { SessionScreenCard } from '../../ToolActivityPanel';
import { CodePreview } from './CodePreview';
import { TerminalStreamView } from './TerminalStreamView';
import {
  type RecordingCandidateBase,
  buildRecordingMetadata,
  isRecordingCandidateRelevant,
  normalizeStreamKind,
  sanitizeIdentifier,
  toNonEmptyString,
} from './recordingMetadataUtils';
import { useTerminalStream } from './useTerminalStream';

interface LiveStreamPreviewProps {
  sessionId: string;
  streamId: string;
  initialCard?: SessionScreenCard | null;
  onOpen?: (streamId?: string) => void;
  onClose?: (streamId?: string) => void;
  onMinimize?: (streamId?: string) => void;
  appearance?: 'default' | 'compact';
  showInteractButton?: boolean;
  onMoveForward?: (streamId?: string) => void;
  onMoveBackward?: (streamId?: string) => void;
  canMoveForward?: boolean;
  canMoveBackward?: boolean;
  skipStoreUpdate?: boolean;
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

const streamTypeToKind = (streamType?: string | null): SessionScreenCard['kind'] => {
  switch (streamType) {
    case 'browser':
      return 'browser';
    case 'desktop':
      return 'desktop';
    case 'app':
      return 'app';
    case 'terminal':
      return 'terminal';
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

const normalizeTerminalText = (value: string | null | undefined): string => {
  const stripped = stripTruncationNotice(value);
  return stripped.trim().length > 0 ? stripped : '';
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

export function ChatLiveStreamPreview({
  sessionId,
  streamId,
  initialCard = null,
  onOpen,
  onClose,
  onMinimize,
  appearance = 'default',
  showInteractButton = false,
  onMoveForward,
  onMoveBackward,
  canMoveForward = false,
  canMoveBackward = false,
  skipStoreUpdate = false,
}: LiveStreamPreviewProps) {
  const previewHeightPx = appearance === 'compact' ? 220 : 320;
  const previewFooterHeightPx = appearance === 'compact' ? 28 : 36;
  const previewBodyHeightPx = Math.max(
    appearance === 'compact' ? 160 : 240,
    previewHeightPx - previewFooterHeightPx
  );
  const liveEntry = useSessionStreamingStore(
    useCallback(state => state.liveStreams[sessionId]?.[streamId] ?? null, [sessionId, streamId])
  );
  const deferredLiveEntry = useDeferredValue(liveEntry);
  const liveCard = useMemo(
    () => (deferredLiveEntry ? mapLiveStreamEntryToScreenCard(deferredLiveEntry) : null),
    [deferredLiveEntry]
  );

  const fallbackCard: SessionScreenCard = useMemo(() => {
    const status = streamStatusToCardStatus(deferredLiveEntry?.status ?? 'running');
    const kind = streamTypeToKind(deferredLiveEntry?.appId ?? null);

    if (initialCard) {
      // Use initialCard as base but update status and other live fields
      return {
        ...initialCard,
        status,
        isLive: deferredLiveEntry?.status === 'running',
        lastUpdatedAt: deferredLiveEntry?.updatedAt ?? initialCard.lastUpdatedAt,
      };
    }

    return {
      id: streamId,
      streamId,
      sessionId,
      title: deferredLiveEntry?.title ?? 'Live Stream',
      kind,
      status,
      timestamp: new Date(deferredLiveEntry?.updatedAt ?? Date.now()),
      description: null,
      media: liveCard?.media,
      isLive: deferredLiveEntry?.status === 'running',
      lastUpdatedAt: deferredLiveEntry?.updatedAt,
      interaction: deferredLiveEntry?.interaction ?? null,
      recording: deferredLiveEntry?.recording ?? null,
      recordingPath: deferredLiveEntry?.recordingPath ?? undefined,
      thumbnailPath: deferredLiveEntry?.thumbnailPath ?? undefined,
    } as SessionScreenCard;
  }, [initialCard, deferredLiveEntry, liveCard?.media, sessionId, streamId]);

  const displayCard = liveCard ?? fallbackCard;
  const effectiveMedia = displayCard.media ?? null;
  const textMedia = effectiveMedia && effectiveMedia.kind === 'text' ? effectiveMedia : null;

  // Only allow video for screen recordings, NOT for desktop/app/browser streams
  const isDesktopAppBrowserStream =
    displayCard.kind === 'desktop' || displayCard.kind === 'app' || displayCard.kind === 'browser';
  const videoMedia =
    effectiveMedia && effectiveMedia.kind === 'video' && !isDesktopAppBrowserStream
      ? effectiveMedia
      : null;

  // Treat desktop/app/browser video media as images (show frames instead)
  const imageMedia =
    effectiveMedia &&
    (effectiveMedia.kind === 'image' ||
      (effectiveMedia.kind === 'video' && isDesktopAppBrowserStream))
      ? effectiveMedia
      : null;
  const isVideo = Boolean(videoMedia);
  const isText = Boolean(textMedia);
  const mediaMetadata =
    (effectiveMedia && 'metadata' in effectiveMedia
      ? (effectiveMedia.metadata as Record<string, unknown> | null)
      : null) ?? null;
  const isAnnotation =
    displayCard.kind === 'image' && Boolean(imageMedia) && Boolean(mediaMetadata?.annotationId);
  const filePreviewUri = useMemo(() => {
    if (displayCard.kind !== 'file' || !mediaMetadata) {
      return null;
    }
    const candidates: Array<string | null | undefined> = [];
    const previewUriCandidate = mediaMetadata['previewUri'];
    if (typeof previewUriCandidate === 'string' && previewUriCandidate.trim().length > 0) {
      candidates.push(previewUriCandidate);
    }
    const sessionAssetUriCandidate = mediaMetadata['sessionAssetUri'];
    if (
      typeof sessionAssetUriCandidate === 'string' &&
      sessionAssetUriCandidate.trim().length > 0
    ) {
      candidates.push(sessionAssetUriCandidate);
    }
    const sharedPathCandidate = mediaMetadata['sharedPath'];
    if (typeof sharedPathCandidate === 'string' && sharedPathCandidate.trim().length > 0) {
      candidates.push(sharedPathCandidate);
    }
    if (candidates.length === 0) {
      return null;
    }
    const resolved = resolveSessionAssetSrc(candidates);
    return (
      resolved ??
      candidates.find(candidate => typeof candidate === 'string' && candidate.length > 0) ??
      null
    );
  }, [displayCard.kind, mediaMetadata]);
  const filePreviewMimeType =
    displayCard.kind === 'file' && mediaMetadata && typeof mediaMetadata['mimeType'] === 'string'
      ? (mediaMetadata['mimeType'] as string)
      : null;
  const filePreviewDisplayName =
    displayCard.kind === 'file' && mediaMetadata && typeof mediaMetadata['fileName'] === 'string'
      ? (mediaMetadata['fileName'] as string) || displayCard.title
      : displayCard.title;
  const preferFilePreviewEmbed = Boolean(
    displayCard.kind === 'file' &&
      filePreviewUri &&
      mediaMetadata &&
      mediaMetadata['preferPreviewEmbed'] === true
  );
  const liveMediaMetadata =
    liveEntry && 'media' in liveEntry && liveEntry?.media && 'metadata' in liveEntry.media
      ? ((liveEntry.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
      : null;
  // Entry-level metadata from the live stream store (contains toolReason, statusMessage, lastAction from annotations)
  const liveEntryMetadata =
    liveEntry && 'metadata' in liveEntry && liveEntry.metadata
      ? (liveEntry.metadata as Record<string, unknown>)
      : null;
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
    // Entry metadata first (has annotation data like toolReason, statusMessage, lastAction)
    push(liveEntryMetadata);
    push(mediaMetadata);
    push(liveMediaMetadata);
    return hasEntries ? merged : null;
  }, [liveEntryMetadata, liveMediaMetadata, mediaMetadata]);
  const terminalMetadata = (textMedia?.metadata ??
    mediaMetadata ??
    liveMediaMetadata ??
    null) as Record<string, unknown> | null;
  const combinedMetadataRecord =
    combinedMetadata && typeof combinedMetadata === 'object'
      ? (combinedMetadata as Record<string, unknown>)
      : null;
  const lastActionMetadata =
    combinedMetadataRecord &&
    typeof combinedMetadataRecord.lastAction === 'object' &&
    combinedMetadataRecord.lastAction !== null
      ? (combinedMetadataRecord.lastAction as Record<string, unknown>)
      : null;
  const lastActionDescription =
    lastActionMetadata && typeof lastActionMetadata.description === 'string'
      ? lastActionMetadata.description
      : null;
  const lastActionReason =
    lastActionMetadata && typeof lastActionMetadata.toolReason === 'string'
      ? lastActionMetadata.toolReason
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
  const metadataTerminalSessionId =
    terminalMetadata && typeof terminalMetadata['terminalSessionId'] === 'string'
      ? (terminalMetadata['terminalSessionId'] as string)
      : null;
  const liveEntryTerminalSessionId =
    liveEntry?.media?.kind === 'text' &&
    typeof (liveEntry.media.metadata as Record<string, unknown> | null)?.terminalSessionId ===
      'string'
      ? ((liveEntry.media.metadata as Record<string, unknown>).terminalSessionId as string)
      : null;
  const terminalSessionId = metadataTerminalSessionId ?? liveEntryTerminalSessionId ?? null;

  const hasTerminalBacklogPath = Boolean(
    terminalMetadata &&
      typeof terminalMetadata['terminalBacklogPath'] === 'string' &&
      terminalMetadata['terminalBacklogPath'].trim().length > 0
  );

  const metadataTerminalSnapshot =
    isTerminal && terminalMetadata && typeof terminalMetadata['terminalSnapshot'] === 'string'
      ? normalizeTerminalText(terminalMetadata['terminalSnapshot'] as string)
      : '';
  const persistedTerminalContent =
    isTerminal && typeof textMedia?.text === 'string'
      ? normalizeTerminalText(textMedia.text)
      : metadataTerminalSnapshot;
  const isLiveTerminalAvailable = Boolean(
    isTerminal &&
      // Enable terminal stream if we have a liveEntry OR if we have persisted content
      // (text media, metadata snapshot, or backlog path). This ensures terminals work even when
      // loading sessions from mobile before store is hydrated.
      (liveEntry ||
        persistedTerminalContent ||
        metadataTerminalSnapshot ||
        hasTerminalBacklogPath) &&
      // Treat anything except an explicit error as "live" so snapshot replays don't disable the stream
      (!liveEntry || liveEntry.status !== 'error')
  );

  const {
    content: terminalPreviewContent,
    lastChunk: terminalPreviewChunk,
    lastChunkRevision: terminalPreviewChunkRevision,
  } = useTerminalStream({
    sessionId,
    streamId,
    terminalSessionId,
    metadata: terminalMetadata,
    enabled: Boolean(isLiveTerminalAvailable),
  });
  const resolvedTerminalPreview = normalizeTerminalText(
    terminalPreviewContent || persistedTerminalContent
  );
  const textPreview = textMedia ? normalizeTerminalText(textMedia.text ?? '') : null;
  const streamKey = streamId;
  const mediaKey =
    liveEntry?.updatedAt ?? displayCard.lastUpdatedAt ?? displayCard.timestamp.getTime();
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
        const existingScore = existing ? (existing.updatedAt ?? 0) : -Infinity;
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
        return b.turnIndex - a.turnIndex;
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
  const streamFinished =
    displayCard.status === 'error' || (displayCard.status === 'done' && !displayCard.isLive);

  const [assetError, setAssetError] = useState(false);
  const [imageOverrideSrc, setImageOverrideSrc] = useState<string | null>(null);
  const [lastGoodImageSrc, setLastGoodImageSrc] = useState<string | null>(null);
  const [assetRetryCount, setAssetRetryCount] = useState(0);
  const [videoRetryCount, setVideoRetryCount] = useState(0);
  const [videoCacheBuster, setVideoCacheBuster] = useState<number | null>(null);
  const [pollAttempts, setPollAttempts] = useState(0);
  const mediaRetryTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const videoRetryTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const recordingPollIntervalRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    setAssetError(false);
    setImageOverrideSrc(null);
    setAssetRetryCount(0);
    setVideoRetryCount(0);
    setVideoCacheBuster(null);
    setPollAttempts(0);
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
    // Poll for video when stream has finished and no recording is available yet
    // Poll every 5 seconds up to 5 times (25 seconds max)
    const shouldPoll = streamFinished && !recordingAvailable && pollAttempts < 5;

    if (!shouldPoll) {
      if (recordingPollIntervalRef.current) {
        clearInterval(recordingPollIntervalRef.current);
        recordingPollIntervalRef.current = null;
      }
      return;
    }

    // Poll by updating cache buster which will add query param to video src
    const poll = () => {
      setPollAttempts(prev => prev + 1);
      setVideoCacheBuster(Date.now());
    };

    poll();
    const interval = setInterval(poll, 5000);
    recordingPollIntervalRef.current = interval;

    return () => {
      clearInterval(interval);
      recordingPollIntervalRef.current = null;
    };
  }, [recordingAvailable, streamFinished, pollAttempts]);

  const primaryRecording = recordingOptions.length > 0 ? recordingOptions[0] : null;
  const primaryRecordingIsVideo = useMemo(
    () => isVideoAssetSource(primaryRecording?.src ?? primaryRecording?.id ?? null),
    [primaryRecording?.id, primaryRecording?.src]
  );
  const recordingToggleAvailable = Boolean(
    recordingAvailable && primaryRecording && primaryRecordingIsVideo
  );
  const isRecordingViewActive = Boolean(recordingToggleAvailable && streamFinished);

  const annotationMetadata = useMemo<StreamAnnotationLabel | null>(() => {
    const metadataCandidates = [imageMedia?.metadata, combinedMetadataRecord];
    for (const candidate of metadataCandidates) {
      const resolved = extractAnnotationMetadata(candidate ?? null);
      if (resolved) {
        return resolved;
      }
    }
    return null;
  }, [combinedMetadataRecord, imageMedia?.metadata]);

  const annotationBox = useMemo(
    () => computeNormalizedAnnotationBox(annotationMetadata),
    [annotationMetadata]
  );
  const hasAnnotationOverlay = Boolean(annotationMetadata && annotationBox);

  const clickPoint = useMemo(() => {
    if (annotationMetadata && typeof annotationMetadata === 'object') {
      const bbox =
        (annotationMetadata as Partial<{ normalizedBoundingBox?: StreamAnnotationBoundingBox }>)
          .normalizedBoundingBox ??
        (annotationMetadata as Partial<{ boundingBox?: StreamAnnotationBoundingBox }>).boundingBox;
      if (bbox) {
        const centerX =
          (bbox.topLeft.x + bbox.topRight.x + bbox.bottomLeft.x + bbox.bottomRight.x) / 4;
        const centerY =
          (bbox.topLeft.y + bbox.topRight.y + bbox.bottomLeft.y + bbox.bottomRight.y) / 4;
        return {
          x: Math.min(Math.max(centerX, 0), 1),
          y: Math.min(Math.max(centerY, 0), 1),
        };
      }
    }
    const sources: Array<Record<string, any> | null | undefined> = [
      mediaMetadata as any,
      (imageMedia?.metadata as any) ?? null,
    ];
    for (const source of sources) {
      if (!source || typeof source !== 'object') continue;
      const coords = source.coordinates;
      const bounds =
        source.windowBounds ??
        source.bounds ??
        (source.pageOverview &&
        source.pageOverview.page &&
        typeof source.pageOverview.page.viewport === 'object'
          ? source.pageOverview.page.viewport
          : null);
      if (
        coords &&
        typeof coords.x === 'number' &&
        typeof coords.y === 'number' &&
        bounds &&
        typeof bounds.width === 'number' &&
        typeof bounds.height === 'number' &&
        bounds.width > 0 &&
        bounds.height > 0
      ) {
        return {
          x: Math.min(Math.max(coords.x / bounds.width, 0), 1),
          y: Math.min(Math.max(coords.y / bounds.height, 0), 1),
        };
      }
    }
    return null;
  }, [annotationMetadata, imageMedia?.metadata, mediaMetadata]);

  const annotationWrapperRef = useRef<HTMLDivElement | null>(null);
  const annotationImageRef = useRef<HTMLImageElement | null>(null);
  const [annotationLayout, setAnnotationLayout] = useState<{
    containerWidth: number;
    containerHeight: number;
    imageWidth: number;
    imageHeight: number;
    offsetX: number;
    offsetY: number;
  }>({
    containerWidth: 0,
    containerHeight: 0,
    imageWidth: 0,
    imageHeight: 0,
    offsetX: 0,
    offsetY: 0,
  });

  const measureAnnotationLayout = useCallback(() => {
    const container = annotationWrapperRef.current;
    const image = annotationImageRef.current;
    if (!container || !image) {
      setAnnotationLayout(prev => ({ ...prev }));
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const imageRect = image.getBoundingClientRect();
    setAnnotationLayout({
      containerWidth: containerRect.width,
      containerHeight: containerRect.height,
      imageWidth: imageRect.width,
      imageHeight: imageRect.height,
      offsetX: imageRect.left - containerRect.left,
      offsetY: imageRect.top - containerRect.top,
    });
  }, []);

  useLayoutEffect(() => {
    measureAnnotationLayout();
    const observer = new ResizeObserver(() => {
      measureAnnotationLayout();
    });
    if (annotationWrapperRef.current) {
      observer.observe(annotationWrapperRef.current);
    }
    if (annotationImageRef.current) {
      observer.observe(annotationImageRef.current);
    }
    return () => observer.disconnect();
  }, [measureAnnotationLayout, imageMedia?.src, annotationMetadata]);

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
      // Prefer previewFramePath which contains the last/latest frame
      mediaMetadata && typeof mediaMetadata === 'object'
        ? (mediaMetadata.previewFramePath as string | undefined)
        : undefined,
      displayCard.thumbnailPath,
      mediaMetadata && typeof mediaMetadata === 'object'
        ? (mediaMetadata.thumbnailPath as string | undefined)
        : undefined,
      imageMedia?.metadata && typeof imageMedia.metadata === 'object'
        ? ((imageMedia.metadata as Record<string, unknown>).thumbnailPath as string | undefined)
        : undefined,
      imageMedia?.metadata && typeof imageMedia.metadata === 'object'
        ? ((imageMedia.metadata as Record<string, unknown>).previewFramePath as string | undefined)
        : undefined,
    ];

    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        const resolved = resolveSessionAssetSrc([candidate]);
        return resolved ?? candidate;
      }
    }
    return null;
  }, [displayCard.thumbnailPath, imageMedia?.metadata, mediaMetadata, primaryRecording?.thumbnail]);

  const recordingPreviewSrc = useMemo(() => {
    const first =
      primaryRecording && typeof primaryRecording.thumbnail === 'string'
        ? primaryRecording.thumbnail
        : undefined;
    const second =
      primaryRecording && typeof primaryRecording.src === 'string'
        ? primaryRecording.src
        : undefined;
    const candidates = [first, second, fallbackThumbnailSrc];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate;
      }
    }
    return null;
  }, [fallbackThumbnailSrc, primaryRecording?.src, primaryRecording?.thumbnail]);

  const resolvedImageSrc = useMemo(() => {
    // Use media.path which contains the last/preview frame
    return imageOverrideSrc ?? imageMedia?.src ?? null;
  }, [imageMedia?.src, imageOverrideSrc]);

  // Show last good image if current image fails to load
  const imageSrcToShow = useMemo(
    () => (assetError && lastGoodImageSrc ? lastGoodImageSrc : resolvedImageSrc),
    [assetError, lastGoodImageSrc, resolvedImageSrc]
  );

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

  // Memoize annotation text with ref to prevent flickering
  const lastAnnotationTextRef = useRef<string | null>(null);
  const annotationText = useMemo(() => {
    let currentText: string | null = null;
    if (annotationMetadata) {
      if (
        typeof annotationMetadata.text === 'string' &&
        annotationMetadata.text.trim().length > 0
      ) {
        currentText = annotationMetadata.text.trim();
      } else if (
        typeof annotationMetadata.label === 'string' &&
        annotationMetadata.label.trim().length > 0
      ) {
        currentText = annotationMetadata.label.trim();
      }
    }

    if (currentText) {
      lastAnnotationTextRef.current = currentText;
      return currentText;
    }
    // Return last valid value if current is null/empty to prevent flickering
    return lastAnnotationTextRef.current ?? '';
  }, [annotationMetadata]);

  const renderMediaShell = useCallback(
    (
      child: ReactNode,
      options?: { scrollable?: boolean; className?: string; bodyHeight?: number }
    ) => (
      <div className={`relative flex-1 min-h-0 w-full p-1 ${options?.className ?? ''}`}>
        <div
          className={
            options?.scrollable
              ? 'h-full w-full overflow-auto rounded-xl bg-[#030915]'
              : 'flex h-full w-full items-center justify-center rounded-xl bg-[#030915]'
          }
        >
          <div
            className={
              options?.scrollable
                ? 'h-full w-full'
                : 'flex h-full w-full items-center justify-center'
            }
          >
            {child}
          </div>
        </div>
      </div>
    ),
    []
  );

  // Entry-level metadata from the live stream store (contains toolReason, statusMessage from annotations)
  const entryMetadata = deferredLiveEntry?.metadata ?? null;

  const streamStatusMessage = useMemo(() => {
    if (typeof displayCard.description === 'string' && displayCard.description.trim()) {
      return displayCard.description.trim();
    }
    // Check entry-level metadata first (where annotations are stored), then media metadata
    const metadataSources: Array<Record<string, unknown> | null> = [
      entryMetadata,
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
      if (typeof metadata.toolReason === 'string' && metadata.toolReason.trim()) {
        return metadata.toolReason.trim();
      }
    }
    return null;
  }, [displayCard.description, entryMetadata, imageMedia?.metadata, mediaMetadata]);

  const renderAssetPlaceholder = useCallback(
    (message?: string) => {
      const trimmed = message && message.trim().length > 0 ? message.trim() : null;
      const showDefault = !trimmed;
      return renderMediaShell(
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center">
          <span className="text-sm font-medium text-slate-200">
            {showDefault ? 'Stream preview unavailable.' : trimmed}
          </span>
          {showDefault ? (
            <span className="text-xs text-slate-500">
              Open the stream fullscreen to review the recorded session.
            </span>
          ) : null}
        </div>
      );
    },
    [renderMediaShell]
  );

  const handleImageLoad = useCallback((src: string) => {
    // Store last successfully loaded image
    setLastGoodImageSrc(src);
    setAssetError(false);
  }, []);

  const handleImageError = useCallback(() => {
    const currentSrc = resolvedImageSrc;

    // If we have a last good image, don't show error - just silently keep the old frame
    if (lastGoodImageSrc) {
      if (imageOverrideSrc !== lastGoodImageSrc) {
        setImageOverrideSrc(lastGoodImageSrc);
      }
      setAssetError(false);
      return;
    }

    // No last good image yet - try fallback thumbnail
    if (imageOverrideSrc === null && fallbackThumbnailSrc && fallbackThumbnailSrc !== currentSrc) {
      setImageOverrideSrc(fallbackThumbnailSrc);
      setAssetRetryCount(0);
      setAssetError(false);
      return;
    }

    // Try retrying the same src with cache buster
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

    // All retries failed and no last good image - show error
    setAssetError(true);
  }, [assetRetryCount, fallbackThumbnailSrc, imageOverrideSrc, resolvedImageSrc, lastGoodImageSrc]);

  const handleVideoError = useCallback(() => {
    // If we're still polling for video (stream finished but no recording yet), keep retrying
    if (streamFinished && !recordingAvailable && pollAttempts < 5) {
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
  }, [streamFinished, recordingAvailable, pollAttempts]);

  const openStream = useCallback(() => {
    if (!canOpenStream) {
      return;
    }
    onOpen?.(streamKey);
  }, [canOpenStream, onOpen, streamKey]);

  const handleOpen = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    openStream();
  };

  const handleBodyClick = (event: MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    openStream();
  };

  const handleBodyKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!canOpenStream) {
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openStream();
    }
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
    if (!hasAnnotationOverlay) {
      return;
    }
    setShouldFlash(true);
    const timeout = setTimeout(() => setShouldFlash(false), 900);
    return () => clearTimeout(timeout);
  }, [hasAnnotationOverlay, annotationId, mediaKey]);

  const previewDescriptionRaw =
    typeof displayCard.description === 'string' ? displayCard.description : null;
  const previewDescriptionCurrent =
    previewDescriptionRaw && previewDescriptionRaw.trim().length > 0
      ? previewDescriptionRaw.trim()
      : null;

  // Memoize the last valid preview description to prevent flickering
  // when the value temporarily becomes null during tool transitions
  const lastPreviewDescriptionRef = useRef<string | null>(null);
  const previewDescription = useMemo(() => {
    if (previewDescriptionCurrent) {
      lastPreviewDescriptionRef.current = previewDescriptionCurrent;
      return previewDescriptionCurrent;
    }
    // Return last valid value if current is null
    return lastPreviewDescriptionRef.current;
  }, [previewDescriptionCurrent]);

  const containerRadiusClass = appearance === 'compact' ? 'rounded-xl' : 'rounded-2xl';
  const headerRadiusClass = appearance === 'compact' ? 'rounded-t-xl' : 'rounded-t-2xl';
  const footerRadiusClass = appearance === 'compact' ? 'rounded-b-xl' : 'rounded-b-2xl';
  const rootClasses =
    appearance === 'compact'
      ? `relative ${containerRadiusClass} border border-slate-800/70 bg-slate-950/85 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden`
      : `relative ${containerRadiusClass} border border-[#2b3038] bg-[#1c1f24] shadow-xl overflow-hidden`;
  const previewHeightClass =
    appearance === 'compact' ? 'h-[220px] min-h-[220px]' : 'h-[320px] min-h-[320px]';
  const renderFooter = useCallback(
    (text?: string | null) => (
      <div
        className={`flex items-center border-t border-slate-800/80 bg-slate-900/60 px-3 text-xs text-slate-200 shrink-0 ${footerRadiusClass}`}
        style={{ height: `${previewFooterHeightPx}px` }}
      >
        <span
          className="block w-full truncate leading-tight"
          title={text && text.trim().length > 0 ? text.trim() : undefined}
        >
          {text && text.trim().length > 0 ? text.trim() : '\u00A0'}
        </span>
      </div>
    ),
    [previewFooterHeightPx]
  );
  // Memoize terminal footer text with ref to prevent flickering
  const lastTerminalFooterTextRef = useRef<string | null>(null);
  const terminalFooterText = useMemo(() => {
    // For terminal streams, show "Command: {reason}" format instead of joining with description
    let currentText: string | null = null;
    if (previewDescription) {
      currentText = previewDescription;
    } else if (lastActionReason && lastActionReason.trim().length > 0) {
      currentText = `Command: ${lastActionReason.trim()}`;
    } else if (lastActionDescription && lastActionDescription.trim().length > 0) {
      // Fallback to description only if no reason available
      currentText = lastActionDescription.trim();
    }

    if (currentText) {
      lastTerminalFooterTextRef.current = currentText;
      return currentText;
    }
    // Return last valid value if current is null to prevent flickering
    return lastTerminalFooterTextRef.current;
  }, [lastActionDescription, lastActionReason, previewDescription]);
  const interactiveWrapperClass = canOpenStream
    ? 'cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60'
    : '';
  const bodyWrapperClassName = ['relative w-full overflow-hidden', interactiveWrapperClass]
    .filter(Boolean)
    .join(' ');
  const bodyInteractionProps = canOpenStream
    ? {
        onClick: handleBodyClick,
        onKeyDown: handleBodyKeyDown,
        role: 'button' as const,
        tabIndex: 0,
        'aria-label': 'Expand stream preview',
      }
    : undefined;
  const expandOverlay = null;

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
      {onMoveForward || onMoveBackward ? (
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

  // TODO(aglit-ai): Revisit annotation overlay sizing/opacity and route clicks to the
  // corresponding tool dialog pill (requested UX tweak; currently just opens the stream).
  const renderAnnotationButton = () => {
    if (!annotationBox || !hasAnnotationOverlay) {
      return null;
    }
    const layout = annotationLayout;
    const hasValidLayout = layout.imageWidth > 0 && layout.imageHeight > 0;
    const containerWidth = layout.containerWidth || 0;
    const containerHeight = layout.containerHeight || 0;
    const defaultStyle = {
      left: `${annotationBox.minX * 100}%`,
      top: `${annotationBox.minY * 100}%`,
      width: `${annotationBox.width * 100}%`,
      height: `${annotationBox.height * 100}%`,
    };
    const layoutStyle =
      hasValidLayout && containerWidth > 0 && containerHeight > 0
        ? {
            left: `${layout.offsetX + annotationBox.minX * layout.imageWidth}px`,
            top: `${layout.offsetY + annotationBox.minY * layout.imageHeight}px`,
            width: `${annotationBox.width * layout.imageWidth}px`,
            height: `${annotationBox.height * layout.imageHeight}px`,
          }
        : defaultStyle;
    return (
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
          ...layoutStyle,
          zIndex: 30,
        }}
      >
        <span className="pointer-events-none absolute -top-7 left-0 rounded bg-amber-400 px-2 py-0.5 text-[11px] font-semibold text-slate-900 shadow-lg">
          {annotationLabel}
        </span>
      </button>
    );
  };

  const renderClickMarker = () => {
    const useAnnotation = annotationBox && hasAnnotationOverlay;
    const centerX = useAnnotation ? annotationBox.minX + annotationBox.width / 2 : clickPoint?.x;
    const centerY = useAnnotation ? annotationBox.minY + annotationBox.height / 2 : clickPoint?.y;
    if (centerX === undefined || centerY === undefined || centerX === null || centerY === null) {
      return null;
    }
    const layout = annotationLayout;
    const hasValidLayout = layout.imageWidth > 0 && layout.imageHeight > 0;
    const markerStyle = hasValidLayout
      ? {
          left: `${layout.offsetX + centerX * layout.imageWidth}px`,
          top: `${layout.offsetY + centerY * layout.imageHeight}px`,
        }
      : {
          left: `${centerX * 100}%`,
          top: `${centerY * 100}%`,
        };
    return (
      <div
        className="pointer-events-none absolute w-4 h-4 -translate-x-1/2 -translate-y-1/2"
        style={markerStyle}
      >
        <div className="absolute inset-0 animate-ping rounded-full bg-sky-400/80" />
        <div className="absolute inset-0 rounded-full bg-sky-500/60 ring-2 ring-white/80" />
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="h-1.5 w-1.5 rounded-full bg-sky-900 ring-2 ring-white/80" />
        </div>
      </div>
    );
  };

  return (
    <div
      className={`${rootClasses} min-h-0 shrink-0 transition-all duration-300 ease-out transform ${
        isEntering ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-2 scale-[0.98]'
      }`}
    >
      <div className="relative">
        {isAnnotation && imageMedia && annotationBox ? (
          <div
            className={`w-full ${containerRadiusClass} border border-slate-800/70 bg-slate-950 ${previewHeightClass} flex flex-col overflow-hidden`}
          >
            <div
              className={`flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-2 shrink-0 ${headerRadiusClass}`}
            >
              <div className="flex items-center gap-1.5">
                {renderWindowControlButtons()}
                <span className="truncate-start ml-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
                  <span>{displayCard.title}</span>
                </span>
              </div>
            </div>
            <div
              className={`relative w-full overflow-auto bg-black p-2 ${interactiveWrapperClass}`.trim()}
              style={{ height: `${previewBodyHeightPx}px` }}
              data-stream-preview-body="true"
              {...(bodyInteractionProps ?? {})}
            >
              {(() => {
                const resolvedSrc =
                  resolveSessionAssetSrc([imageMedia.src]) ?? imageMedia.src ?? '';
                return renderMediaShell(
                  <div
                    className="relative flex h-full w-full items-center justify-center"
                    ref={annotationWrapperRef}
                  >
                    <img
                      key={mediaKey}
                      src={resolvedSrc}
                      alt={annotationLabel}
                      className="max-h-full max-w-full object-contain"
                      ref={annotationImageRef}
                    />
                    {renderClickMarker()}
                    {renderAnnotationButton()}
                  </div>
                );
              })()}
              {expandOverlay}
            </div>
            {renderFooter(annotationText ?? previewDescription)}
          </div>
        ) : isTerminal ? (
          <div
            className={`w-full ${containerRadiusClass} border border-slate-800/70 bg-slate-950 ${previewHeightClass} flex flex-col overflow-hidden`}
          >
            <div
              className={`flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-2 shrink-0 ${headerRadiusClass}`}
            >
              <div className="flex items-center gap-1.5">
                {renderWindowControlButtons()}
                <span className="truncate-start ml-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
                  <span>{displayCard.title}</span>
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
            <div
              className={`${bodyWrapperClassName} flex items-center justify-center bg-black/70`}
              style={{ height: `${previewBodyHeightPx}px` }}
              data-stream-preview-body="true"
              {...(bodyInteractionProps ?? {})}
            >
              <TerminalStreamView
                content={resolvedTerminalPreview}
                chunk={terminalPreviewChunk}
                chunkRevision={terminalPreviewChunkRevision}
                className="h-full w-full"
                autoScroll={false}
                variant="compact"
                title="Terminal"
                showHeader={false}
                streamId={streamId}
              />
              {expandOverlay}
            </div>
            {renderFooter(terminalFooterText)}
          </div>
        ) : (
          <div
            className={`w-full ${containerRadiusClass} border border-slate-800/70 bg-slate-950 ${previewHeightClass} flex flex-col ${displayCard.kind === 'file' ? '' : 'overflow-hidden'}`}
          >
            <div
              className={`flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-2 shrink-0 ${headerRadiusClass}`}
            >
              <div className="flex items-center gap-1.5">
                {renderWindowControlButtons()}
                <span className="truncate-start ml-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
                  <span>{displayCard.title}</span>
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
            <div
              className={`${bodyWrapperClassName} flex items-center justify-center bg-black/70`}
              style={{ height: `${previewBodyHeightPx}px` }}
              data-stream-preview-body="true"
              {...(bodyInteractionProps ?? {})}
            >
              {(() => {
                // Show "Generating" message if stream finished but no recording yet
                // (but not for file/terminal streams, which don't have video recordings)
                // Also don't show for desktop/app/browser with frame-based playback (imageSrcToShow means frames exist)
                const isNonVideoStream =
                  displayCard.kind === 'file' || displayCard.kind === 'terminal';
                const isFrameBasedStream =
                  (displayCard.kind === 'desktop' ||
                    displayCard.kind === 'app' ||
                    displayCard.kind === 'browser') &&
                  imageSrcToShow;
                if (
                  streamFinished &&
                  !recordingAvailable &&
                  !isNonVideoStream &&
                  !isFrameBasedStream
                ) {
                  return renderAssetPlaceholder('Generating desktop replay…');
                }
                if (displayCard.kind === 'file' && filePreviewUri && preferFilePreviewEmbed) {
                  const normalizedMime = (filePreviewMimeType || '').toLowerCase();
                  if (normalizedMime.startsWith('image/')) {
                    // Use checkered background for images that may have transparency (PNG, WebP, GIF)
                    const mayHaveTransparency =
                      normalizedMime === 'image/png' ||
                      normalizedMime === 'image/webp' ||
                      normalizedMime === 'image/gif';
                    const checkeredBg = mayHaveTransparency
                      ? 'bg-[length:20px_20px] bg-[linear-gradient(45deg,#1e293b_25%,transparent_25%),linear-gradient(-45deg,#1e293b_25%,transparent_25%),linear-gradient(45deg,transparent_75%,#1e293b_75%),linear-gradient(-45deg,transparent_75%,#1e293b_75%)] bg-[position:0_0,0_10px,10px_-10px,-10px_0px]'
                      : '';
                    return renderMediaShell(
                      <div
                        className={`relative flex h-full w-full items-center justify-center rounded-lg ${checkeredBg}`}
                      >
                        <img
                          src={filePreviewUri}
                          alt={filePreviewDisplayName}
                          className="max-h-full max-w-full rounded-lg object-contain transition-opacity duration-150"
                          onError={handleImageError}
                          onLoad={() => handleImageLoad(filePreviewUri)}
                        />
                      </div>
                    );
                  }
                  if (normalizedMime.startsWith('video/')) {
                    return renderMediaShell(
                      <video
                        src={filePreviewUri}
                        className="h-full w-full rounded-lg object-contain"
                        controls
                      />
                    );
                  }
                  if (normalizedMime === 'application/pdf') {
                    return renderMediaShell(
                      <iframe
                        src={filePreviewUri}
                        title={filePreviewDisplayName}
                        className="h-full w-full rounded-lg border-0"
                      />
                    );
                  }
                  return renderMediaShell(
                    <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-4 text-center text-sm text-slate-200">
                      <span>Preview available for {filePreviewDisplayName}.</span>
                      <a
                        href={filePreviewUri}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-full border border-slate-700/70 bg-slate-800/70 px-4 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800/90"
                      >
                        Open File
                      </a>
                    </div>
                  );
                }
                if (
                  displayCard.kind === 'file' &&
                  filePreviewUri &&
                  !preferFilePreviewEmbed &&
                  !isText
                ) {
                  return renderMediaShell(
                    <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-4 text-center text-sm text-slate-200">
                      <span>Preview ready for {filePreviewDisplayName}.</span>
                      <a
                        href={filePreviewUri}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-full border border-slate-700/70 bg-slate-800/70 px-4 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800/90"
                      >
                        Download
                      </a>
                    </div>
                  );
                }
                // Frame-based playback - show the image thumbnail or last good frame
                // Show image if we have a current frame OR a last good frame to hold
                if (imageSrcToShow || lastGoodImageSrc) {
                  const srcToDisplay = imageSrcToShow || lastGoodImageSrc;
                  return renderMediaShell(
                    <div
                      className="relative flex h-full w-full items-center justify-center"
                      ref={annotationWrapperRef}
                    >
                      <img
                        key={streamKey}
                        src={srcToDisplay!}
                        alt={imageMedia?.label ?? 'Desktop stream preview'}
                        className="max-h-full max-w-full rounded-lg object-contain"
                        onError={handleImageError}
                        onLoad={() => handleImageLoad(srcToDisplay!)}
                        ref={annotationImageRef}
                      />
                      {renderClickMarker()}
                    </div>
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
              {expandOverlay}
            </div>
            {renderFooter(isTerminal ? terminalFooterText : previewDescription)}
          </div>
        )}
      </div>
    </div>
  );
}
