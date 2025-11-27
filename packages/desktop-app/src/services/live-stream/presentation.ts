import { resolveSessionAssetSrc } from '../../utils/sessionAssetUtils';
import type { LiveStreamEntry } from '../../stores/sessionStreamingStore';
import type { SessionScreenCard, SessionScreenMedia } from '../../components/ToolActivityPanel';
import type { StreamInteractionDefinition } from '../../types/streamInteractionTypes';
import type {
  StreamMetadata,
  DesktopStreamMetadata,
  AppStreamMetadata,
  FileStreamMetadata,
} from '@aglit-ai/types/dist/live-stream-types';

type LiveStreamRecordingAsset = {
  src: string;
  thumbnail?: string | null;
  updatedAt?: number;
  durationMs?: number;
};

type LiveStreamRecordingInfo = {
  current?: LiveStreamRecordingAsset | null;
  history?: LiveStreamRecordingAsset[];
  pending?: boolean;
};

type LiveStreamEntryWithRecording = LiveStreamEntry & {
  recording?: LiveStreamRecordingInfo | null;
};

export const mapLiveStreamMedia = (
  media: LiveStreamEntry['media']
): SessionScreenMedia | undefined => {
  if (!media) {
    return undefined;
  }

  if (media.kind === 'text') {
    return {
      kind: 'text',
      text: media.text ?? '',
      label: media.label ?? undefined,
      format: media.format,
      metadata: media.metadata ?? null,
    };
  }

  if (media.kind === 'image') {
    const src = media.path
      ? (resolveSessionAssetSrc([media.path]) ?? media.path)
      : (media.path ?? '');
    return {
      kind: 'image',
      src,
      mimeType: media.mimeType ?? 'image/png',
      label: media.label ?? undefined,
      metadata: media.metadata ?? null,
    };
  }

  if (media.kind === 'video') {
    const src = media.path
      ? (resolveSessionAssetSrc([media.path]) ?? media.path)
      : (media.path ?? '');
    return {
      kind: 'video',
      src,
      mimeType: media.mimeType ?? 'video/mp4',
      label: media.label ?? undefined,
      metadata: media.metadata ?? null,
    };
  }

  return undefined;
};

const statusToScreenStatus = (
  status?: LiveStreamEntry['status'] | string
): SessionScreenCard['status'] => {
  const normalized = typeof status === 'string' ? status.toLowerCase() : status;
  switch (normalized) {
    case 'running':
    case 'pending':
    case 'queued':
    case 'starting':
      return 'running';
    case 'error':
      return 'error';
    default:
      return 'done';
  }
};

import type { LiveStreamType } from '@aglit-ai/types';

// Exhaustive list - TypeScript will error if we miss any LiveStreamType values
const ALLOWED_STREAM_TYPES = new Set<LiveStreamType>([
  'browser',
  'app',
  'desktop',
  'terminal',
  'file',
  'image',
  'video',
] as const satisfies readonly LiveStreamType[]);

const SCREEN_CAPTURE_ERROR_PATTERNS = [
  'screenshot capture failed',
  'screen capture failed',
  'window capture failed',
  'failed to capture window',
  'failed to capture display',
  'thumbnail is empty',
  'could not create image from window',
  'could not create image from display',
];

const isCaptureFailureMessage = (value?: string | null): boolean => {
  if (!value || typeof value !== 'string') {
    return false;
  }
  const normalized = value.toLowerCase();
  return SCREEN_CAPTURE_ERROR_PATTERNS.some(pattern => normalized.includes(pattern));
};

const DEFAULT_TITLE_BY_TYPE: Record<LiveStreamEntry['streamType'], string> = {
  browser: 'Browser',
  app: 'App',
  desktop: 'Desktop',
  terminal: 'Terminal',
  file: 'File',
  image: 'Image',
  video: 'Video',
};

const FRAME_FILENAME_PATTERN = /^frame-[0-9]+/i;
const IMAGE_TITLE_PATTERN = /\.(png|jpe?g|gif|webp)$/i;

const DESKTOP_DISPLAY_REGEX = /display[:#\s-]*(\d+)/i;
const streamIdContainsToolToken = (value?: string | null): boolean => {
  if (!value || typeof value !== 'string') {
    return false;
  }
  const normalized = value.toLowerCase();
  return (
    normalized.includes(':tool:') ||
    normalized.includes('_tool_') ||
    normalized.includes('-tool-') ||
    normalized.includes('/tool')
  );
};
const lastWorkingMediaByStream = new Map<string, SessionScreenMedia>();

const coerceDesktopOrdinal = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const normalized = Math.trunc(value);
    return normalized > 0 ? normalized : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
    const match = trimmed.match(DESKTOP_DISPLAY_REGEX);
    if (match && match[1]) {
      const ordinal = Number.parseInt(match[1], 10);
      return Number.isFinite(ordinal) && ordinal > 0 ? ordinal : null;
    }
  }
  return null;
};

const buildDesktopLabelFromList = (values: unknown[]): string | null => {
  if (!values || values.length === 0) {
    return null;
  }

  const ordinals = values
    .map(value => coerceDesktopOrdinal(value))
    .filter((value): value is number => typeof value === 'number');

  if (ordinals.length > 0) {
    const unique = Array.from(new Set(ordinals));
    if (unique.length === 1) {
      return `Desktop #${unique[0]}`;
    }
    return `Desktop ${unique.map(value => `#${value}`).join(', ')}`;
  }

  const textLabels = values
    .map(value => (typeof value === 'string' ? value.trim() : ''))
    .filter(label => label.length > 0);

  if (textLabels.length > 0) {
    if (textLabels.length === 1) {
      return `Desktop ${textLabels[0]}`;
    }
    return `Desktop ${textLabels.join(', ')}`;
  }

  return null;
};

const lastDesktopLabelByStream = new Map<string, string>();

const deriveDesktopLabelFromMetadata = (
  metadata: Record<string, unknown> | null,
  streamId?: string
): string | null => {
  if (metadata) {
    const explicitLabelValue = metadata['desktopStreamLabel'];
    const explicitLabel = typeof explicitLabelValue === 'string' ? explicitLabelValue.trim() : '';
    if (explicitLabel) {
      return explicitLabel;
    }

    const desktopStreamDisplayIds = metadata['desktopStreamDisplayIds'];
    const displayIdsFallback = metadata['displayIds'];
    const desktopIds = Array.isArray(desktopStreamDisplayIds)
      ? (desktopStreamDisplayIds as unknown[])
      : Array.isArray(displayIdsFallback as unknown[])
        ? (displayIdsFallback as unknown[])
        : null;

    if (desktopIds && desktopIds.length > 0) {
      const label = buildDesktopLabelFromList(desktopIds);
      if (label) {
        return label;
      }
    }

    const ordinal =
      coerceDesktopOrdinal(metadata['displayId']) ??
      coerceDesktopOrdinal(metadata['display']) ??
      coerceDesktopOrdinal(metadata['screenId']) ??
      (desktopIds && desktopIds.length > 0 ? coerceDesktopOrdinal(desktopIds[0]) : null);

    if (ordinal !== null) {
      return `Desktop #${ordinal}`;
    }
  }

  // Try to extract display number from streamId (e.g., "desktop-1" or "display:1")
  if (streamId) {
    const displayMatch = streamId.match(/(?:desktop|display)[:\-_]?(\d+)/i);
    if (displayMatch && displayMatch[1]) {
      const num = parseInt(displayMatch[1], 10);
      if (!isNaN(num) && num > 0) {
        return `Desktop #${num}`;
      }
    }
  }

  return null;
};

/**
 * Format a stream label for app streams in the format "App Name: Window Title"
 */
const formatAppStreamLabel = (
  appName?: string | null,
  windowTitle?: string | null,
  bundleId?: string | null
): string => {
  const app = appName?.trim() || null;
  const window = windowTitle?.trim() || null;

  // When we have both app and window, always prefix window with app name
  if (app && window) {
    return `${app}: ${window}`;
  }

  // If only app name, use it; otherwise fallback to window title or bundle id
  return app || window || bundleId || 'App';
};

/**
 * Derive app stream label from metadata
 */
const deriveAppLabelFromMetadata = (metadata: Record<string, unknown> | null): string | null => {
  if (!metadata) {
    return null;
  }

  const appName = metadata['appName'] as string | undefined;
  const windowTitle = metadata['windowTitle'] as string | undefined;
  const bundleId =
    (metadata['bundleId'] as string | undefined) || (metadata['appBundleId'] as string | undefined);

  const label = formatAppStreamLabel(appName, windowTitle, bundleId);
  return label !== 'App' ? label : null;
};

const FILE_TITLE_MAX_SEGMENTS = 1;

const formatStreamTitle = (
  title: string,
  streamType: LiveStreamEntry['streamType'],
  metadata: Record<string, unknown> | null
): string => {
  if (streamType !== 'file') {
    return title;
  }
  const filePath = extractFilePathFromMetadata(metadata) ?? title;
  return shortenFileDisplayPath(filePath);
};

const extractFilePathFromMetadata = (metadata: Record<string, unknown> | null): string | null => {
  if (!metadata) {
    return null;
  }
  const rawFilePath = metadata['filePath'];
  if (typeof rawFilePath === 'string' && rawFilePath.trim().length > 0) {
    return rawFilePath;
  }
  const recordingPath = metadata['recordingPath'];
  if (typeof recordingPath === 'string' && recordingPath.trim().length > 0) {
    return recordingPath;
  }
  return null;
};

const shortenFileDisplayPath = (value: string): string => {
  if (!value) {
    return 'File';
  }
  const normalized = value.replace(/\\/g, '/');
  let segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) {
    return normalized;
  }

  const sessionsIndex = segments.findIndex(segment => segment.toLowerCase() === 'sessions');
  if (sessionsIndex !== -1 && sessionsIndex + 2 < segments.length) {
    segments = segments.slice(sessionsIndex + 2);
  }

  if (segments.length === 0) {
    return '…';
  }

  const tail = segments.slice(-FILE_TITLE_MAX_SEGMENTS);
  return tail.length === 1 ? `…/${tail[0]}` : `…/${tail.join('/')}`;
};

const extractLatestAnnotationTimestampFromMetadata = (
  metadata: Record<string, unknown> | null | undefined
): number | null => {
  if (!metadata) {
    return null;
  }

  const isNumericTimestamp = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);

  const candidates: number[] = [];

  const lastAction =
    metadata && typeof metadata.lastAction === 'object' && metadata.lastAction !== null
      ? (metadata.lastAction as Record<string, unknown>)
      : null;
  const lastActionTimestamp = lastAction?.timestamp;
  if (isNumericTimestamp(lastActionTimestamp)) {
    candidates.push(lastActionTimestamp);
  }

  if (Array.isArray(metadata.actionHistory)) {
    for (const action of metadata.actionHistory as Array<Record<string, unknown>>) {
      const candidate = action?.timestamp;
      if (isNumericTimestamp(candidate)) {
        candidates.push(candidate);
      }
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  return Math.max(...candidates);
};

export const mapLiveStreamEntryToScreenCard = (
  entry: LiveStreamEntry
): SessionScreenCard | null => {
  if (!entry.streamId) {
    return null;
  }

  const entryWithRecording = entry as LiveStreamEntryWithRecording;
  const recordingInfo = entryWithRecording.recording ?? null;
  const rawMediaMetadata =
    entry.media && typeof entry.media === 'object' && 'metadata' in entry.media
      ? ((entry.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
      : null;
  const rawMediaMetadataRecord =
    rawMediaMetadata && typeof rawMediaMetadata === 'object'
      ? (rawMediaMetadata as Record<string, unknown>)
      : null;
  const entryMetadataRecord =
    entry.metadata && typeof entry.metadata === 'object'
      ? (entry.metadata as Record<string, unknown>)
      : rawMediaMetadataRecord;

  // Skip tool streams entirely - these are tool results, not actual live streams
  // Terminal and image streams created by tools (e.g., view_terminal, terminal_type)
  // should not be displayed as live streams - only the actual terminal sessions should show
  const metadataAction =
    typeof entryMetadataRecord?.action === 'string' ? entryMetadataRecord.action.toLowerCase() : '';
  const metadataSubtype =
    typeof entryMetadataRecord?.streamSubtype === 'string'
      ? entryMetadataRecord.streamSubtype.toLowerCase()
      : '';
  const metadataOrigin =
    typeof entryMetadataRecord?.streamOrigin === 'string'
      ? entryMetadataRecord.streamOrigin.toLowerCase()
      : '';

  const toolStreamDetected =
    streamIdContainsToolToken(entry.streamId) ||
    metadataSubtype === 'tool_result' ||
    metadataOrigin === 'tool' ||
    metadataAction.startsWith('visual_analysis') ||
    metadataAction.startsWith('view_') ||
    metadataAction.includes('tool_result') ||
    metadataAction.includes('terminal_type');

  if (toolStreamDetected) {
    return null;
  }

  if (!ALLOWED_STREAM_TYPES.has(entry.streamType)) {
    return null;
  }

  const mediaKind =
    entry.media && typeof entry.media === 'object' && 'kind' in entry.media
      ? ((entry.media as { kind?: string }).kind ?? undefined)
      : undefined;

  const currentRecording = recordingInfo?.current ?? null;
  const recordingHistory: LiveStreamRecordingAsset[] =
    recordingInfo?.history?.filter((asset): asset is LiveStreamRecordingAsset =>
      Boolean(asset && typeof asset.src === 'string' && asset.src.trim().length > 0)
    ) ?? [];
  const hasRecordingAsset = Boolean(
    (currentRecording && currentRecording.src && currentRecording.src.trim().length > 0) ||
      recordingHistory.some(asset => asset.src && asset.src.trim().length > 0) ||
      (entry.recordingPath && entry.recordingPath.trim().length > 0)
  );

  const isBrowserLikeStream =
    entry.streamType === 'browser' || entry.streamType === 'desktop' || entry.streamType === 'app';

  if (isBrowserLikeStream && entry.status !== 'running') {
    const hasNonTextMedia = Boolean(entry.media && mediaKind && mediaKind !== 'text');
    const hasTextContent =
      entry.media?.kind === 'text' &&
      typeof entry.media.text === 'string' &&
      entry.media.text.trim().length > 0;
    const metadataStatusMessage =
      entry.media?.kind === 'text' &&
      typeof entry.media.metadata === 'object' &&
      entry.media.metadata !== null &&
      typeof (entry.media.metadata as Record<string, unknown>).statusMessage === 'string'
        ? ((entry.media.metadata as Record<string, unknown>).statusMessage as string)
        : null;
    const hasMetadataStatusMessage = Boolean(
      metadataStatusMessage &&
        metadataStatusMessage.trim().length > 0 &&
        !isCaptureFailureMessage(metadataStatusMessage)
    );

    // Filter out error-only streams (e.g., "Screenshot capture failed")
    const mediaText =
      entry.media?.kind === 'text' && typeof entry.media.text === 'string'
        ? entry.media.text
        : null;
    const isErrorStream = Boolean(
      (mediaText && isCaptureFailureMessage(mediaText)) ||
        (metadataStatusMessage && isCaptureFailureMessage(metadataStatusMessage))
    );

    if (!hasNonTextMedia && !hasRecordingAsset && !hasTextContent && !hasMetadataStatusMessage) {
      return null;
    }

    if (isErrorStream && !hasNonTextMedia && !hasRecordingAsset) {
      return null;
    }
  }

  const screenshotPath =
    typeof entryMetadataRecord?.screenshotPath === 'string'
      ? (entryMetadataRecord.screenshotPath as string)
      : null;
  const fallbackImageMedia: LiveStreamEntry['media'] | null =
    !entry.media && screenshotPath
      ? ({
          kind: 'image',
          path: screenshotPath,
          metadata: entryMetadataRecord ?? undefined,
        } as LiveStreamEntry['media'])
      : null;

  const mediaSource = entry.media ?? fallbackImageMedia;
  let media = mediaSource ? mapLiveStreamMedia(mediaSource) : undefined;
  const mediaMetadata = entryMetadataRecord ?? rawMediaMetadata;
  let mediaMetadataRecord = entryMetadataRecord ?? rawMediaMetadataRecord;
  if (!media) {
    const cachedMedia = lastWorkingMediaByStream.get(entry.streamId);
    if (cachedMedia) {
      media = cachedMedia;
      mediaMetadataRecord =
        cachedMedia.metadata && typeof cachedMedia.metadata === 'object'
          ? (cachedMedia.metadata as Record<string, unknown>)
          : mediaMetadataRecord;
    }
  }
  let effectiveMedia = media;
  let effectiveMediaMetadataRecord = mediaMetadataRecord;
  const createdAt =
    typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
      ? entry.createdAt
      : (entry.updatedAt ?? Date.now());
  const timestamp = new Date(createdAt);
  const rawStatusMessage =
    effectiveMediaMetadataRecord && typeof effectiveMediaMetadataRecord.statusMessage === 'string'
      ? (effectiveMediaMetadataRecord.statusMessage as string)
      : null;
  const statusMessage =
    rawStatusMessage && !isCaptureFailureMessage(rawStatusMessage) ? rawStatusMessage : null;

  const fallbackThumbnailFromMedia =
    entry.media?.kind === 'video' && entry.media?.metadata?.thumbnailPath
      ? (entry.media.metadata.thumbnailPath as string)
      : undefined;

  const resolvedRecordingSrc =
    currentRecording?.src && currentRecording.src.trim().length > 0
      ? currentRecording.src
      : (entry.recordingPath ?? undefined);

  const resolvedThumbnailSrc =
    currentRecording?.thumbnail && currentRecording.thumbnail.trim().length > 0
      ? currentRecording.thumbnail
      : (fallbackThumbnailFromMedia ?? entry.thumbnailPath ?? undefined);

  const baseTitle = DEFAULT_TITLE_BY_TYPE[entry.streamType] ?? 'Session';
  const rawTitle = typeof entry.title === 'string' ? entry.title.trim() : '';
  const rawTitleLooksLikeFrame =
    rawTitle && (FRAME_FILENAME_PATTERN.test(rawTitle) || IMAGE_TITLE_PATTERN.test(rawTitle));
  const sanitizedRawTitle = rawTitleLooksLikeFrame ? '' : rawTitle;
  const metadataStreamLabel =
    entryMetadataRecord && typeof entryMetadataRecord.streamLabel === 'string'
      ? entryMetadataRecord.streamLabel.trim()
      : '';
  const screenshotLabel = screenshotPath ? shortenFileDisplayPath(screenshotPath) : '';
  const effectiveTitle = sanitizedRawTitle || metadataStreamLabel || screenshotLabel || baseTitle;
  const hasCustomTitle = Boolean(rawTitle || metadataStreamLabel);
  const formattedTitle = formatStreamTitle(
    effectiveTitle,
    entry.streamType,
    effectiveMediaMetadataRecord
  );

  const terminalTurnLabel =
    entry.streamType === 'terminal' && effectiveMediaMetadataRecord && !hasCustomTitle
      ? (() => {
          const rawTurnLabel = effectiveMediaMetadataRecord.turnLabel;
          return typeof rawTurnLabel === 'string' && rawTurnLabel.trim().length > 0
            ? rawTurnLabel.trim()
            : null;
        })()
      : null;

  // Derive labels based on stream type:
  // - desktop: display number from metadata or streamId
  // - app: "App Name: Window Title" format
  // - browser/terminal: use ordinal title from entry.title (already derived by store)
  // - file: filename from metadata
  const desktopMetadataLabel =
    entry.streamType === 'desktop'
      ? deriveDesktopLabelFromMetadata(effectiveMediaMetadataRecord, entry.streamId)
      : null;

  const appMetadataLabel =
    entry.streamType === 'app' ? deriveAppLabelFromMetadata(effectiveMediaMetadataRecord) : null;

  if (effectiveMedia && (effectiveMedia.kind === 'image' || effectiveMedia.kind === 'video')) {
    lastWorkingMediaByStream.set(entry.streamId, effectiveMedia);
  }

  // Derive title based on stream type
  let resolvedTitle: string;
  if (entry.streamType === 'desktop') {
    // Desktop: use display number from metadata or streamId
    resolvedTitle = desktopMetadataLabel || formattedTitle;
    if (desktopMetadataLabel) {
      lastDesktopLabelByStream.set(entry.streamId, desktopMetadataLabel);
    } else {
      const previousDesktopLabel = lastDesktopLabelByStream.get(entry.streamId);
      if (previousDesktopLabel && previousDesktopLabel !== formattedTitle) {
        resolvedTitle = previousDesktopLabel;
      }
    }
    if (!lastDesktopLabelByStream.has(entry.streamId) && resolvedTitle) {
      lastDesktopLabelByStream.set(entry.streamId, resolvedTitle);
    }
  } else if (entry.streamType === 'app') {
    // App: use "App Name: Window Title" format
    resolvedTitle = appMetadataLabel || formattedTitle;
  } else if (entry.streamType === 'terminal') {
    // Terminal: use turn label if available, otherwise ordinal from store
    resolvedTitle = terminalTurnLabel || formattedTitle;
  } else {
    // Browser, file, etc.: use formatted title (ordinal or filename)
    resolvedTitle = formattedTitle;
  }

  const canUseThumbnailAsMedia =
    entry.streamType !== 'terminal' &&
    (!effectiveMedia || effectiveMedia.kind === 'text') &&
    resolvedThumbnailSrc;

  if (canUseThumbnailAsMedia) {
    const resolvedPreviewSrc =
      resolveSessionAssetSrc([resolvedThumbnailSrc]) ?? resolvedThumbnailSrc;
    const fallbackMetadata: Record<string, unknown> = {
      ...(effectiveMediaMetadataRecord ?? {}),
      fallbackPreview: true,
      thumbnailSource: resolvedThumbnailSrc,
    };

    effectiveMedia = {
      kind: 'image',
      src: resolvedPreviewSrc,
      mimeType: 'image/png',
      label: formattedTitle,
      metadata: fallbackMetadata,
    };

    effectiveMediaMetadataRecord = fallbackMetadata;
  }

  const screenStatus = statusToScreenStatus(entry.status);
  const annotationTimestamp = extractLatestAnnotationTimestampFromMetadata(
    effectiveMediaMetadataRecord
  );
  const activityTimestamp =
    typeof entry.activityUpdatedAt === 'number' && Number.isFinite(entry.activityUpdatedAt)
      ? entry.activityUpdatedAt
      : null;
  const updatedTimestamp =
    typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
      ? entry.updatedAt
      : null;
  const annotationCandidates = [annotationTimestamp, activityTimestamp].filter(
    (value): value is number => typeof value === 'number'
  );
  const resolvedAnnotationTimestamp =
    annotationCandidates.length > 0 ? Math.max(...annotationCandidates) : null;
  const resolvedLastUpdatedAt = resolvedAnnotationTimestamp ?? updatedTimestamp ?? undefined;

  return {
    id: entry.streamId,
    streamId: entry.streamId,
    sessionId: entry.sessionId,
    agentId: entry.agentId,
    title: resolvedTitle,
    kind: entry.streamType, // All valid types are now in SessionStreamType
    status: screenStatus,
    timestamp,
    ...(statusMessage ? { description: statusMessage } : {}),
    media: effectiveMedia,
    isLive: screenStatus === 'running',
    lastUpdatedAt: resolvedLastUpdatedAt,
    interaction: (entry.interaction ?? null) as StreamInteractionDefinition | null,
    recordingPath: resolvedRecordingSrc,
    thumbnailPath: resolvedThumbnailSrc,
    recording: entryWithRecording.recording ?? undefined,
    fileHistory:
      Array.isArray(entry.fileHistory) && entry.fileHistory.length > 0
        ? entry.fileHistory
        : undefined,
    url: typeof entry.url === 'string' ? entry.url : undefined,
  };
};
