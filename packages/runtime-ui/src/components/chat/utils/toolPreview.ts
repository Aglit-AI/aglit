import { extractTypedOutput } from '../tools/shared';
import {
  deriveToolIcon,
  getToolSchema,
  type LiveStream,
  type ToolAnnotation,
  type ToolExecutionRecord,
  type VisualFrame,
  WELL_KNOWN_APP_IDS,
} from '@aglit-ai/types';

import {
  deriveStreamTargetHints,
  findStreamForToolPreview,
  hasUniqueStreamTargetTuple,
  streamMatchesTargetTuple,
} from '../../../stores/liveStreamStore';

const toIdentifierString = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
};

const clamp = (value: number, min = 0, max = 1): number => Math.min(Math.max(value, min), max);

const toFiniteNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

type AnnotationCoordinates = {
  x?: number;
  y?: number;
  windowCoordinates?: { x?: number; y?: number };
  windowBounds?: { x?: number; y?: number; width?: number; height?: number };
};

type BoundsWithSize = { x?: number; y?: number; width: number; height: number };

type BoundsLike =
  | {
      x?: number | null;
      y?: number | null;
      width?: number | null;
      height?: number | null;
    }
  | undefined
  | null;

const readBounds = (value: BoundsLike): BoundsWithSize | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const candidate = value as { x?: number; y?: number; width?: number; height?: number };
  const { x, y, width, height } = candidate;
  if (
    typeof width !== 'number' ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof height !== 'number' ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    return null;
  }
  return { x, y, width, height };
};

const extractBoundsFromArgs = (args: Record<string, any>): BoundsWithSize | null => {
  const directBounds = readBounds(
    (args.windowBounds as BoundsLike) ??
      (args.window as BoundsLike) ??
      (args.bounds as BoundsLike) ??
      (args.captureBounds as BoundsLike)
  );
  if (directBounds) {
    return directBounds;
  }

  const widthCandidate =
    toFiniteNumber(args.windowWidth) ??
    toFiniteNumber(args.captureWidth) ??
    toFiniteNumber(args.viewportWidth);
  const heightCandidate =
    toFiniteNumber(args.windowHeight) ??
    toFiniteNumber(args.captureHeight) ??
    toFiniteNumber(args.viewportHeight);
  if (typeof widthCandidate === 'number' && typeof heightCandidate === 'number') {
    const xCandidate = toFiniteNumber(args.windowX) ?? toFiniteNumber(args.captureX);
    const yCandidate = toFiniteNumber(args.windowY) ?? toFiniteNumber(args.captureY);
    return {
      x: xCandidate ?? undefined,
      y: yCandidate ?? undefined,
      width: widthCandidate,
      height: heightCandidate,
    };
  }

  const viewportBounds = readBounds(args.pageOverview?.page?.viewport);
  if (viewportBounds) {
    return viewportBounds;
  }

  return null;
};

const computeOverlayFromCoordinates = (
  coords: AnnotationCoordinates,
  frame: VisualFrame
): { xPercent: number; yPercent: number } | null => {
  const baseWidth =
    coords.windowBounds?.width ??
    frame.viewportWidth ??
    frame.captureWidth ??
    frame.displayBounds?.width ??
    undefined;
  const baseHeight =
    coords.windowBounds?.height ??
    frame.viewportHeight ??
    frame.captureHeight ??
    frame.displayBounds?.height ??
    undefined;

  if (!baseWidth || !baseHeight) {
    return null;
  }

  const source = coords.windowCoordinates ?? coords;
  let adjustedX =
    typeof source.x === 'number' ? source.x : typeof coords.x === 'number' ? coords.x : undefined;
  let adjustedY =
    typeof source.y === 'number' ? source.y : typeof coords.y === 'number' ? coords.y : undefined;

  if (typeof adjustedX !== 'number' || typeof adjustedY !== 'number') {
    return null;
  }

  if (!coords.windowCoordinates && coords.windowBounds) {
    if (typeof coords.windowBounds.x === 'number') {
      adjustedX -= coords.windowBounds.x;
    }
    if (typeof coords.windowBounds.y === 'number') {
      adjustedY -= coords.windowBounds.y;
    }
  }

  return {
    xPercent: clamp(adjustedX / baseWidth),
    yPercent: clamp(adjustedY / baseHeight),
  };
};

export const deriveOverlayFromAnnotations = (
  stream: LiveStream | null,
  frame: VisualFrame
): { xPercent: number; yPercent: number } | null => {
  if (!stream?.annotations || stream.annotations.length === 0) {
    return null;
  }
  for (let i = stream.annotations.length - 1; i >= 0; i--) {
    const annotation = stream.annotations[i] as ToolAnnotation | undefined;
    const coordinatesValue = (annotation as { coordinates?: AnnotationCoordinates } | undefined)
      ?.coordinates;
    if (!coordinatesValue || typeof coordinatesValue !== 'object') {
      continue;
    }
    const overlay = computeOverlayFromCoordinates(coordinatesValue, frame);
    if (overlay) {
      return overlay;
    }
  }
  return null;
};

const toTimestampNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    const ms = parsed.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
};

const toTrimmedString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const previewResultRecord = (value: unknown): Record<string, any> | undefined => {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return undefined; }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any> : undefined;
};

// Compact native histories retain structuredContent as the result itself. Read
// its proof fields without treating domain displayName/title fields as branding.
const resultProofMetadata = (value: unknown): Record<string, unknown> => {
  const record = previewResultRecord(value);
  const proof: Record<string, unknown> = {};
  const output = previewResultRecord(extractTypedOutput(value));
  const sources = [output, record];
  for (const source of sources) {
    for (const key of [
      'streamId', 'tabId', 'windowId', 'displayId', 'appId', 'previewKind',
      'afterFrame', 'latestFrame', 'beforeFrame', 'frame', 'visualFrame',
      'latestFramePath', 'framePath', 'previewImageUrl', 'screenshotPath',
      'thumbnailPath', 'sessionAssetUri', 'latestFrameSessionAssetUri',
      'imageAssetUri', 'screenshotUri', 'latestFrameHostPath', 'latestFrameLocalPath',
      'capturePath', 'latestScreenshot', 'screenshot',
      'focusSupported', 'evidenceMode', 'browserActionPreview',
    ]) {
      if (source?.[key] !== undefined) proof[key] = source[key];
    }
    // Compact history retains the business result, including native window/display
    // snapshots. Normalize just its evidence, without borrowing domain labels.
    const selected = (items: unknown, id: unknown, key: string) => {
      if (!Array.isArray(items)) return undefined;
      const identifier = toIdentifierString(id);
      return identifier
        ? items.find(item => item && typeof item === 'object' &&
          toIdentifierString(item[key] ?? item.id) === identifier)
        : items.length === 1 ? items[0] : undefined;
    };
    const window = selected(source?.windows, source?.windowId ?? source?.target?.windowId, 'windowId');
    const display = selected(source?.displays, source?.displayId ?? source?.target?.displayId, 'displayId');
    const frame = coerceVisualFrame(window) ?? coerceVisualFrame(display?.screenshot);
    if (frame && proof.latestFrame === undefined) proof.latestFrame = frame;
  }
  return proof;
};

export const resolveToolPreviewMetadata = (
  execution: ToolExecutionRecord
): Record<string, any> | undefined => {
  const presentation =
    execution.presentation && typeof execution.presentation === 'object'
      ? (execution.presentation as Record<string, any>)
      : undefined;
  const metadata =
    execution.metadata && typeof execution.metadata === 'object'
      ? (execution.metadata as Record<string, any>)
      : undefined;
  const resultRecord = previewResultRecord(execution.result);
  const resultMeta =
    resultRecord?._meta && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, any>)
      : undefined;
  const directMeta = (execution as Record<string, unknown>)._meta;
  const fullToolData = (execution as Record<string, unknown>).fullToolData as
    | Record<string, unknown>
    | undefined;
  const responseRecord = previewResultRecord(fullToolData?.response);
  const responseMeta = responseRecord?._meta;
  const resultProof = {
    ...resultProofMetadata(resultRecord),
    ...resultProofMetadata(resultRecord?.structuredContent),
    ...resultProofMetadata(responseRecord),
    ...resultProofMetadata(responseRecord?.structuredContent),
  };
  const normalizedDirectMeta =
    directMeta && typeof directMeta === 'object' ? (directMeta as Record<string, any>) : undefined;
  const normalizedResponseMeta =
    responseMeta && typeof responseMeta === 'object'
      ? (responseMeta as Record<string, any>)
      : undefined;

  if (presentation || metadata || resultMeta || normalizedResponseMeta || normalizedDirectMeta || Object.keys(resultProof).length > 0) {
    return {
      ...(metadata ?? {}),
      ...resultProof,
      ...(resultMeta ?? {}),
      ...(normalizedResponseMeta ?? {}),
      ...(normalizedDirectMeta ?? {}),
      // The backend presentation contract is authoritative for labels and branding.
      ...(presentation ?? {}),
    };
  }

  return undefined;
};

const isTerminalAnsiAssetPath = (value: string): boolean => value.toLowerCase().endsWith('.ansi');

export const isRenderablePreviewFramePath = (value: unknown): value is string => {
  const normalized = toTrimmedString(value);
  return Boolean(normalized && !isTerminalAnsiAssetPath(normalized));
};

const buildVisualFrameFromPath = (path: string, timestamp?: number | null): VisualFrame => ({
  type: 'visual',
  path,
  timestamp: timestamp ?? Date.now(),
});

const coerceVisualFrame = (value: unknown): VisualFrame | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const pathCandidates = [
    record.sessionAssetUri,
    record.latestFrameSessionAssetUri,
    record.imageAssetUri,
    record.path,
    record.screenshotPath,
    record.screenshotUri,
    record.assetPath,
    record.latestFrameHostPath,
    record.latestFrameLocalPath,
    record.localPath,
    record.url,
    record.localUri,
  ];
  const path = pathCandidates.find(candidate => isRenderablePreviewFramePath(candidate)) as
    | string
    | undefined;
  if (!path) {
    return null;
  }
  const timestamp = toTimestampNumber(record.timestamp);
  const frame: VisualFrame = buildVisualFrameFromPath(path, timestamp);
  const frameRecord = frame as unknown as Record<string, unknown>;

  const maybeAssignNumber = (key: keyof VisualFrame, sourceKey: string): void => {
    const num = toFiniteNumber(record[sourceKey]);
    if (num != null) {
      frameRecord[key as string] = num;
    }
  };

  maybeAssignNumber('viewportWidth', 'viewportWidth');
  maybeAssignNumber('viewportHeight', 'viewportHeight');
  maybeAssignNumber('scrollX', 'scrollX');
  maybeAssignNumber('scrollY', 'scrollY');
  maybeAssignNumber('devicePixelRatio', 'devicePixelRatio');
  maybeAssignNumber('captureWidth', 'captureWidth');
  maybeAssignNumber('captureHeight', 'captureHeight');
  maybeAssignNumber('offsetX', 'offsetX');
  maybeAssignNumber('offsetY', 'offsetY');

  const displayBounds = record.displayBounds;
  if (displayBounds && typeof displayBounds === 'object') {
    const boundsRecord = displayBounds as Record<string, unknown>;
    const width = toFiniteNumber(boundsRecord.width);
    const height = toFiniteNumber(boundsRecord.height);
    if (width != null && height != null) {
      const bounds: { x?: number; y?: number; width: number; height: number } = {
        width,
        height,
      };
      const x = toFiniteNumber(boundsRecord.x);
      const y = toFiniteNumber(boundsRecord.y);
      if (x != null) {
        bounds.x = x;
      }
      if (y != null) {
        bounds.y = y;
      }
      frame.displayBounds = bounds;
    }
  }

  return frame;
};

const coercePreviewAssetFrame = (
  value: unknown,
  fallbackTimestamp?: number | null
): VisualFrame | null => {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const frame = coercePreviewAssetFrame(entry, fallbackTimestamp);
      if (frame) {
        return frame;
      }
    }
    return null;
  }
  if (isRenderablePreviewFramePath(value)) {
    return buildVisualFrameFromPath(value, fallbackTimestamp);
  }
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const kind = toTrimmedString(record.kind)?.toLowerCase();
  if (kind && kind !== 'image') {
    return null;
  }
  return coerceVisualFrame(record) ?? coercePreviewAssetFrame(record.value, fallbackTimestamp);
};

const METADATA_FRAME_KEYS = [
  'afterFrame',
  'latestFrame',
  'beforeFrame',
  'frame',
  'visualFrame',
] as const;
const METADATA_PATH_KEYS = [
  'latestFramePath',
  'framePath',
  'previewImageUrl',
  'screenshotPath',
  'thumbnailPath',
  'sessionAssetUri',
  'latestFrameSessionAssetUri',
  'imageAssetUri',
  'screenshotUri',
  'latestFrameHostPath',
  'latestFrameLocalPath',
  'localPath',
  'capturePath',
  'latestScreenshot',
  'screenshot',
] as const;

const resolveFrameFromMetadata = (metadata?: Record<string, any>): VisualFrame | null => {
  if (!metadata) {
    return null;
  }
  for (const key of METADATA_FRAME_KEYS) {
    const frame = coerceVisualFrame(metadata[key]);
    if (frame) {
      return frame;
    }
  }
  const nestedPreview = metadata.previewPayload ?? metadata.preview;
  if (nestedPreview && typeof nestedPreview === 'object') {
    const previewRecord = nestedPreview as Record<string, unknown>;
    const nestedFrame = coerceVisualFrame(previewRecord.frame);
    if (nestedFrame) {
      return nestedFrame;
    }
    const previewImageUrl = isRenderablePreviewFramePath(previewRecord.imageUrl)
      ? previewRecord.imageUrl
      : null;
    if (previewImageUrl) {
      const timestamp =
        toTimestampNumber(metadata.timestamp) ?? toTimestampNumber(previewRecord.timestamp);
      return buildVisualFrameFromPath(previewImageUrl, timestamp);
    }
    const previewTimestamp =
      toTimestampNumber(previewRecord.timestamp) ?? toTimestampNumber(metadata.timestamp);
    const directAssetFrame = coercePreviewAssetFrame(previewRecord.asset, previewTimestamp);
    if (directAssetFrame) {
      return directAssetFrame;
    }
    const attachmentFrame = coercePreviewAssetFrame(previewRecord.attachments, previewTimestamp);
    if (attachmentFrame) {
      return attachmentFrame;
    }
    if (Array.isArray(previewRecord.fields)) {
      for (const field of previewRecord.fields) {
        if (!field || typeof field !== 'object') {
          continue;
        }
        const fieldRecord = field as Record<string, unknown>;
        if (toTrimmedString(fieldRecord.type)?.toLowerCase() !== 'asset') {
          continue;
        }
        const fieldFrame = coercePreviewAssetFrame(fieldRecord.value, previewTimestamp);
        if (fieldFrame) {
          return fieldFrame;
        }
      }
    }
  }
  for (const key of METADATA_PATH_KEYS) {
    const pathValue = isRenderablePreviewFramePath(metadata[key]) ? metadata[key] : null;
    if (pathValue) {
      const timestamp = toTimestampNumber(metadata.timestamp);
      return buildVisualFrameFromPath(pathValue, timestamp);
    }
  }
  return null;
};

const resolveMetadataLabel = (metadata?: Record<string, any>): string | null => {
  if (!metadata) {
    return null;
  }
  const candidates = [
    metadata.windowTitle,
    metadata.windowName,
    metadata.tabTitle,
    metadata.appName,
    metadata.title,
    metadata.displayName,
  ];
  for (const candidate of candidates) {
    const label = toTrimmedString(candidate);
    if (label) {
      return label;
    }
  }
  return null;
};

const resolveMetadataStreamId = (metadata?: Record<string, any>): string | null => {
  if (!metadata) {
    return null;
  }
  const candidates = [metadata.streamId, metadata.windowId, metadata.browserId, metadata.displayId];
  for (const candidate of candidates) {
    const value = toIdentifierString(candidate);
    if (value) {
      return value;
    }
  }
  return null;
};

const resolveMetadataIcon = (metadata?: Record<string, any>): string | null => {
  if (!metadata) {
    return null;
  }
  const candidates = [metadata.appIcon, metadata.icon, metadata.appIconUrl];
  for (const candidate of candidates) {
    const value = toTrimmedString(candidate);
    if (value) {
      return value;
    }
  }
  return null;
};

const shouldPreferBrowserViewMetadataFrame = (
  normalizedToolId: string,
  metadata?: Record<string, any>,
  metadataFrame?: VisualFrame | null
): boolean => {
  if (!metadataFrame || !normalizedToolId.startsWith('p1_browser')) {
    return false;
  }
  const action = toTrimmedString(metadata?.action)?.toLowerCase();
  if (action !== 'view') {
    return false;
  }
  const previewImageUrl = toTrimmedString(metadata?.previewImageUrl);
  if (!previewImageUrl) {
    return false;
  }
  const framePath = toTrimmedString(metadataFrame.path);
  return framePath === previewImageUrl;
};

const resolveToolDefaultIcon = (normalizedToolId: string): string | null => {
  const trimmed = toIdentifierString(normalizedToolId);
  if (!trimmed) {
    return null;
  }

  const schema = getToolSchema(trimmed) as Record<string, unknown> | undefined;
  const schemaIcon = schema?.appIcon;
  if (typeof schemaIcon === 'string' && schemaIcon.trim().length > 0) {
    return schemaIcon.trim();
  }

  const derivedIcon = deriveToolIcon(trimmed);
  return typeof derivedIcon === 'string' && derivedIcon.trim().length > 0
    ? derivedIcon.trim()
    : null;
};

const parseWindowIdentityFromStreamId = (value: unknown): string | null => {
  const trimmed = toIdentifierString(value);
  if (!trimmed) {
    return null;
  }

  const windowMatch = trimmed.match(/window:(\d+)(?::|$)/i);
  if (windowMatch?.[1]) {
    return `window:${windowMatch[1]}`;
  }

  if (/^\d+$/.test(trimmed)) {
    return `window:${trimmed}`;
  }

  return null;
};

const parseTabIdentity = (value: unknown): string | null => {
  const trimmed = toIdentifierString(value);
  if (!trimmed) {
    return null;
  }

  const tabMatch = trimmed.match(/tab:(\d+)(?::|$)/i);
  if (tabMatch?.[1]) {
    return `tab:${tabMatch[1]}`;
  }

  if (/^\d+$/.test(trimmed)) {
    return `tab:${trimmed}`;
  }

  return null;
};

const getTabIdentityForStream = (stream: LiveStream | null | undefined): string | null => {
  if (!stream) {
    return null;
  }
  return parseTabIdentity(stream.tabId);
};

const getWindowIdentityForStream = (stream: LiveStream | null | undefined): string | null => {
  if (!stream) {
    return null;
  }
  const windowId = toIdentifierString(stream.windowId);
  if (windowId) {
    return `window:${windowId}`;
  }
  return parseWindowIdentityFromStreamId(stream.streamId);
};

const getAliasIdentityForStream = (stream: LiveStream | null | undefined): string | null =>
  getTabIdentityForStream(stream) ?? getWindowIdentityForStream(stream);

const WINDOW_SCOPED_BROWSER_ACTIONS = new Set(['list', 'list_windows', 'list_tabs', 'open_tab']);

const isWindowScopedBrowserPreview = (normalizedToolId: string, action: string | null): boolean =>
  normalizedToolId.startsWith('p1_browser') &&
  Boolean(action && WINDOW_SCOPED_BROWSER_ACTIONS.has(action));

const preferWindowVariantStream = (
  stream: LiveStream | null,
  streams: LiveStream[]
): LiveStream | null => {
  if (!stream?.tabId) {
    return stream;
  }
  const windowKey = getWindowIdentityForStream(stream);
  if (!windowKey) {
    return stream;
  }
  const windowStream = streams.find(candidate => {
    if (candidate.tabId) {
      return false;
    }
    return getWindowIdentityForStream(candidate) === windowKey;
  });
  return windowStream ?? stream;
};

const getStreamRecencyScore = (stream: LiveStream): number => {
  const frames = Array.isArray(stream.frames) ? stream.frames : [];
  const lastFrameTimestamp =
    frames.length > 0 && typeof frames[frames.length - 1]?.timestamp === 'number'
      ? (frames[frames.length - 1]?.timestamp as number)
      : 0;
  let score = Math.max(
    typeof stream.updatedAt === 'number' ? stream.updatedAt : 0,
    typeof stream.timestamp === 'number' ? stream.timestamp : 0,
    lastFrameTimestamp
  );
  if (stream.status === 'running') {
    score += 2_000_000_000_000;
  }
  return score;
};

const pickBestAliasStream = (streams: LiveStream[], aliasIdentity: string): LiveStream | null => {
  let best: LiveStream | null = null;
  let bestScore = -1;
  for (const stream of streams) {
    if (getAliasIdentityForStream(stream) !== aliasIdentity) {
      continue;
    }
    const score = getStreamRecencyScore(stream);
    if (!best || score >= bestScore) {
      best = stream;
      bestScore = score;
    }
  }
  return best;
};

export type ToolPreviewResolution = {
  stream: LiveStream | null;
  frame: VisualFrame | null;
  streamId: string | null;
  streamIcon: string | null;
  metadataLabel: string | null;
};

const findStreamByExecutionId = (
  streams: LiveStream[],
  executionId: string | null | undefined
): LiveStream | null => {
  const normalizedExecutionId = toIdentifierString(executionId);
  if (!normalizedExecutionId) {
    return null;
  }
  let latest: LiveStream | null = null;
  let latestTimestamp = -Infinity;
  for (const stream of streams) {
    const annotations = Array.isArray(stream.annotations) ? stream.annotations : [];
    for (const annotation of annotations) {
      const annotationExecutionId = toIdentifierString(
        (annotation as (ToolAnnotation & { executionId?: unknown }) | undefined)?.executionId
      );
      if (annotationExecutionId !== normalizedExecutionId) continue;
      const timestamp = Number.isFinite(annotation.timestamp) ? annotation.timestamp : 0;
      if (!latest || timestamp > latestTimestamp) {
        latest = stream;
        latestTimestamp = timestamp;
      }
    }
  }
  return latest;
};

const getLatestVisualFrameEntry = (stream?: LiveStream | null): VisualFrame | null => {
  if (!stream?.frames || stream.frames.length === 0) {
    return null;
  }
  for (let i = stream.frames.length - 1; i >= 0; i -= 1) {
    const frame = stream.frames[i];
    if (
      frame &&
      frame.type === 'visual' &&
      typeof (frame as VisualFrame).path === 'string' &&
      isRenderablePreviewFramePath((frame as VisualFrame).path)
    ) {
      return frame as VisualFrame;
    }
  }
  return null;
};

export const resolveToolPreviewFrame = ({
  normalizedToolId,
  args,
  metadata,
  executionId,
  streams,
  resolveStreamById,
}: {
  normalizedToolId: string;
  args: Record<string, any>;
  metadata?: Record<string, any>;
  executionId?: string | null;
  streams: LiveStream[];
  resolveStreamById?: (streamId: string) => LiveStream | null;
}): ToolPreviewResolution => {
  if (!normalizedToolId) {
    return { stream: null, frame: null, streamId: null, streamIcon: null, metadataLabel: null };
  }

  const metadataLabel = resolveMetadataLabel(metadata);
  const metadataStreamId = resolveMetadataStreamId(metadata);
  const metadataIcon = resolveMetadataIcon(metadata) ?? resolveToolDefaultIcon(normalizedToolId);
  const metadataFrame = resolveFrameFromMetadata(metadata);
  const action = toTrimmedString(args.action ?? metadata?.action)?.toLowerCase() ?? null;
  const isTerminalTool =
    normalizedToolId === 'p1_terminal' || normalizedToolId.startsWith('p1_terminal_');
  const isFileTool = normalizedToolId === 'p1_file' || normalizedToolId.startsWith('p1_file_');
  const isFileReadOnlyPreview =
    isFileTool &&
    (action === 'view' ||
      action === 'read' ||
      action === 'search' ||
      action === 'search_paths' ||
      action === 'search_content' ||
      action === 'image_to_text');
  const isReadOnlySearchPreview = isFileReadOnlyPreview;
  const isFileMutationPreview =
    isFileTool &&
    (action === 'write' ||
      action === 'update' ||
      action === 'patch' ||
      action === 'delete' ||
      action === 'replace' ||
      action === 'create');

  if (isReadOnlySearchPreview) {
    return {
      stream: null,
      frame: metadataFrame,
      streamId: metadataStreamId ?? null,
      streamIcon: metadataIcon,
      metadataLabel,
    };
  }

  const hints = deriveStreamTargetHints(args, metadata ? [metadata] : undefined);
  const rawCandidates = [
    toIdentifierString(args.streamId),
    metadataStreamId,
    typeof hints.streamId === 'string' ? hints.streamId : null,
  ];
  const candidateStreamIds = rawCandidates
    .map(candidate => (typeof candidate === 'string' ? candidate.trim() : ''))
    .filter((candidate, index, array): candidate is string => {
      if (!candidate) {
        return false;
      }
      return array.indexOf(candidate) === index;
    });

  let resolvedStream: LiveStream | null = null;
  let resolvedStreamId: string | null = null;
  const hasUniqueTuple = hasUniqueStreamTargetTuple(hints);
  for (const candidate of candidateStreamIds) {
    const directStream =
      resolveStreamById?.(candidate) ??
      streams.find(existing => existing.streamId === candidate) ??
      null;
    const stream =
      directStream && (!hasUniqueTuple || streamMatchesTargetTuple(directStream, hints))
        ? directStream
        : null;
    if (stream) {
      resolvedStream = stream;
      resolvedStreamId = stream.streamId ?? candidate;
      break;
    }
    if (!resolvedStreamId) {
      resolvedStreamId = candidate;
    }
  }

  if (!resolvedStream && streams.length > 0) {
    const executionMatchedStream = findStreamByExecutionId(streams, executionId);
    if (
      executionMatchedStream &&
      (!hasUniqueTuple || streamMatchesTargetTuple(executionMatchedStream, hints))
    ) {
      resolvedStream = executionMatchedStream;
      resolvedStreamId = executionMatchedStream.streamId ?? resolvedStreamId;
    }
  }

  if (!resolvedStream && streams.length > 0) {
    resolvedStream = findStreamForToolPreview(normalizedToolId, streams, hints);
    if (resolvedStream) {
      resolvedStreamId = resolvedStream.streamId;
    }
  }

  if (isWindowScopedBrowserPreview(normalizedToolId, action) && resolvedStream) {
    const windowStream = preferWindowVariantStream(resolvedStream, streams);
    if (windowStream && windowStream !== resolvedStream) {
      resolvedStream = windowStream;
      resolvedStreamId = windowStream.streamId ?? resolvedStreamId;
    }
  }

  const resolvedAliasIdentity =
    parseTabIdentity(hints.tabId) ??
    parseTabIdentity((metadata as Record<string, unknown> | undefined)?.tabId) ??
    parseTabIdentity(args.tabId) ??
    parseTabIdentity(args.browserTabId) ??
    getAliasIdentityForStream(resolvedStream) ??
    getWindowIdentityForStream(resolvedStream) ??
    parseWindowIdentityFromStreamId(resolvedStreamId) ??
    parseWindowIdentityFromStreamId(metadataStreamId) ??
    parseWindowIdentityFromStreamId(args.windowId) ??
    parseWindowIdentityFromStreamId(args.streamId);
  if (
    resolvedAliasIdentity &&
    !(isTerminalTool && resolvedStream?.appId === WELL_KNOWN_APP_IDS.TERMINAL)
  ) {
    const bestAliasStream = pickBestAliasStream(streams, resolvedAliasIdentity);
    if (bestAliasStream) {
      resolvedStream = bestAliasStream;
      resolvedStreamId = bestAliasStream.streamId ?? resolvedStreamId;
    }
  }

  if (!resolvedStream) {
    return {
      stream: null,
      frame: metadataFrame,
      streamId: resolvedStreamId ?? metadataStreamId ?? null,
      streamIcon: metadataIcon,
      metadataLabel,
    };
  }

  if (isFileMutationPreview && resolvedStream.appId !== WELL_KNOWN_APP_IDS.FILE) {
    return {
      stream: null,
      frame: metadataFrame,
      streamId: metadataStreamId ?? null,
      streamIcon: metadataIcon,
      metadataLabel,
    };
  }

  const streamFrame = getLatestVisualFrameEntry(resolvedStream);
  const shouldUseMetadataPreviewOnly = shouldPreferBrowserViewMetadataFrame(
    normalizedToolId,
    metadata,
    metadataFrame
  );
  const shouldPreferMetadataIcon =
    normalizedToolId.startsWith('p1_browser') &&
    typeof metadata?.appIcon === 'string' &&
    metadata.appIcon.trim().length > 0;
  if (shouldUseMetadataPreviewOnly) {
    return {
      stream: null,
      frame: metadataFrame ?? streamFrame,
      streamId: resolvedStreamId ?? resolvedStream.streamId ?? metadataStreamId ?? null,
      streamIcon: metadataIcon ?? resolvedStream.appIcon ?? null,
      metadataLabel,
    };
  }

  // The execution-specific proof is authoritative. A live stream may have advanced to a
  // later action by the time history renders, so use it only when no persisted tool frame exists.
  const frame = metadataFrame ?? streamFrame;
  return {
    stream: resolvedStream,
    frame,
    streamId: resolvedStreamId ?? resolvedStream.streamId ?? metadataStreamId ?? null,
    streamIcon: shouldPreferMetadataIcon
      ? (metadataIcon ?? resolvedStream.appIcon ?? null)
      : (resolvedStream.appIcon ?? metadataIcon ?? null),
    metadataLabel,
  };
};

export const computeClickOverlay = (
  args: Record<string, any>,
  frame: VisualFrame
): { xPercent: number; yPercent: number } | null => {
  const argBounds = extractBoundsFromArgs(args);
  const baseWidth =
    argBounds?.width ??
    frame.viewportWidth ??
    frame.captureWidth ??
    frame.displayBounds?.width ??
    undefined;
  const baseHeight =
    argBounds?.height ??
    frame.viewportHeight ??
    frame.captureHeight ??
    frame.displayBounds?.height ??
    undefined;
  if (!baseWidth || !baseHeight) {
    return null;
  }

  const rawX =
    toFiniteNumber(args.x) ??
    toFiniteNumber(args.screenX) ??
    toFiniteNumber(args.clientX) ??
    toFiniteNumber(args.point?.x);
  const rawY =
    toFiniteNumber(args.y) ??
    toFiniteNumber(args.screenY) ??
    toFiniteNumber(args.clientY) ??
    toFiniteNumber(args.point?.y);

  if (rawX == null || rawY == null) {
    return null;
  }

  let adjustedX = rawX;
  let adjustedY = rawY;

  const coordinateSystem =
    typeof args.coordinateSystem === 'string' ? args.coordinateSystem.toLowerCase() : 'screen';

  if (coordinateSystem === 'screen') {
    const screenBounds = argBounds ?? frame.displayBounds ?? null;
    if (screenBounds) {
      if (typeof screenBounds.x === 'number') {
        adjustedX -= screenBounds.x;
      }
      if (typeof screenBounds.y === 'number') {
        adjustedY -= screenBounds.y;
      }
    } else if (frame.displayBounds) {
      if (frame.displayBounds.x !== undefined) {
        adjustedX -= frame.displayBounds.x;
      }
      if (frame.displayBounds.y !== undefined) {
        adjustedY -= frame.displayBounds.y;
      }
    }
  }

  if (
    coordinateSystem === 'viewport' &&
    (frame.scrollX !== undefined || frame.scrollY !== undefined)
  ) {
    adjustedX += frame.scrollX ?? 0;
    adjustedY += frame.scrollY ?? 0;
  }

  if (
    coordinateSystem === 'window' &&
    (frame.offsetX !== undefined || frame.offsetY !== undefined)
  ) {
    adjustedX += frame.offsetX ?? 0;
    adjustedY += frame.offsetY ?? 0;
  }

  const xPercent = clamp(adjustedX / baseWidth);
  const yPercent = clamp(adjustedY / baseHeight);
  return { xPercent, yPercent };
};

export default resolveToolPreviewFrame;
