import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import { Request, Response } from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseSessionAssetReference, type LiveStream } from '@aglit-ai/types';
import { readStreamTargetAvailability } from '../services/live-stream/stream-target-availability';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';

import type { FileStorageManager } from '../services/core/file-storage-manager';
import {
  getAgentSessionPath,
  readSessionEmployeeIdFromPath,
  resolveSessionPath,
} from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import type { StreamStateRepository } from '../runtime/desktop-streams';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { PathManager } from '../utils/path-manager';

export interface SessionAssetsRouterDependencies {
  storageManager: FileStorageManager;
  liveStreamStateService?: StreamStateRepository;
  captureLatestDeviceFrame?: () => Promise<Buffer>;
}

const HEIC_EXTENSIONS = new Set(['.heic', '.heif']);
const HEIC_FTYP_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']);
const MAX_JSON_PRETTY_PRINT_BYTES = 5 * 1024 * 1024;
const DEVICE_LATEST_FRAME_EMPLOYEE_ID = 'root-agent';
const DEVICE_LATEST_FRAME_SESSION_ID = 'device-latest-frame';
const DEVICE_LATEST_FRAME_RELATIVE_PATH = ['desktop', 'latest.png'];
const DEVICE_LATEST_FRAME_CACHE_MS = Math.max(
  0,
  Number.parseInt(process.env.AGLIT_DEVICE_LATEST_FRAME_CACHE_MS || '750', 10) || 750
);
const DEVICE_LATEST_FRAME_CAPTURE_TIMEOUT_MS = Math.max(
  250,
  Number.parseInt(process.env.AGLIT_DEVICE_LATEST_FRAME_CAPTURE_TIMEOUT_MS || '3000', 10) || 3000
);
const DEVICE_LATEST_FRAME_FAILURE_BACKOFF_MS = Math.max(
  1000,
  Number.parseInt(process.env.AGLIT_DEVICE_LATEST_FRAME_FAILURE_BACKOFF_MS || '30000', 10) || 30000
);
const HOST_FILE_TEXT_EXTENSIONS = new Set([
  '.txt',
  '.log',
  '.md',
  '.mdx',
  '.json',
  '.yaml',
  '.yml',
  '.xml',
  '.csv',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  '.py',
  '.java',
  '.go',
  '.rs',
  '.swift',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.rb',
  '.php',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.sass',
  '.sql',
  '.toml',
  '.ini',
  '.conf',
  '.env',
]);
let cachedNativeImage:
  | {
      createFromPath: (filePath: string) => {
        isEmpty: () => boolean;
        toJPEG: (quality: number) => Buffer;
      };
    }
  | null
  | undefined;

const resolveNativeImage = (): typeof cachedNativeImage => {
  if (cachedNativeImage !== undefined) {
    return cachedNativeImage;
  }
  try {
    const electronModule = require('electron') as {
      nativeImage?: {
        createFromPath: (filePath: string) => {
          isEmpty: () => boolean;
          toJPEG: (quality: number) => Buffer;
        };
      };
    };
    cachedNativeImage =
      electronModule &&
      typeof electronModule === 'object' &&
      electronModule.nativeImage &&
      typeof electronModule.nativeImage.createFromPath === 'function'
        ? electronModule.nativeImage
        : null;
  } catch {
    cachedNativeImage = null;
  }
  return cachedNativeImage;
};

const isHeicExtension = (ext: string): boolean => HEIC_EXTENSIONS.has(ext.toLowerCase());

const isHeicMime = (mimeType: string | undefined): boolean => {
  if (!mimeType) {
    return false;
  }
  const normalized = mimeType.trim().toLowerCase();
  return normalized === 'image/heic' || normalized === 'image/heif';
};

const isJsonExtension = (ext: string): boolean => ext.toLowerCase() === '.json';

const isJsonMime = (mimeType: string | undefined): boolean => {
  if (!mimeType) {
    return false;
  }
  return mimeType.trim().toLowerCase().includes('json');
};

const shouldForcePlainTextForHostFile = (isHostFile: boolean, ext: string): boolean => {
  if (!isHostFile) {
    return false;
  }
  if (!ext) {
    return false;
  }
  return HOST_FILE_TEXT_EXTENSIONS.has(ext.toLowerCase());
};

const tryPrettyPrintJson = (content: string): string | null => {
  try {
    const parsed = JSON.parse(content);
    const pretty = JSON.stringify(parsed, null, 2);
    if (typeof pretty !== 'string') {
      return null;
    }
    return content.endsWith('\n') ? `${pretty}\n` : pretty;
  } catch {
    return null;
  }
};

const shouldServeOriginalAsset = (req: Request): boolean => {
  const rawQuery = req.query as Record<string, unknown>;
  const formatValue = Array.isArray(rawQuery.format) ? rawQuery.format[0] : rawQuery.format;
  const format =
    typeof formatValue === 'string' && formatValue.trim().length > 0
      ? formatValue.trim().toLowerCase()
      : '';
  if (format === 'original' || format === 'source' || format === 'raw') {
    return true;
  }
  const rawFlag = Array.isArray(rawQuery.raw) ? rawQuery.raw[0] : rawQuery.raw;
  return rawFlag === '1' || rawFlag === 'true';
};

const transcodeHeicToJpeg = async (assetPath: string): Promise<Buffer | null> => {
  try {
    const sharpModule = await import('sharp');
    const sharp = sharpModule.default;
    const jpegBuffer = await sharp(assetPath, { failOn: 'none' })
      .rotate()
      .jpeg({
        quality: 90,
        mozjpeg: true,
      })
      .toBuffer();
    if (jpegBuffer && jpegBuffer.length > 0) {
      return jpegBuffer;
    }
  } catch {
    // Fall back to nativeImage decoding below.
  }

  const nativeImage = resolveNativeImage();
  if (!nativeImage) {
    return null;
  }
  try {
    const image = nativeImage.createFromPath(assetPath);
    if (!image || image.isEmpty()) {
      return null;
    }
    const jpegBuffer = image.toJPEG(90);
    return jpegBuffer && jpegBuffer.length > 0 ? jpegBuffer : null;
  } catch {
    return null;
  }
};

/**
 * Detect MIME type from file magic bytes when extension is missing/unknown.
 * Returns undefined if type cannot be determined.
 */
async function detectMimeTypeFromContent(filePath: string): Promise<string | undefined> {
  try {
    const fd = await fs.promises.open(filePath, 'r');
    try {
      const buffer = Buffer.alloc(12);
      await fd.read(buffer, 0, 12, 0);

      // JPEG: FF D8 FF
      if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return 'image/jpeg';
      }

      // PNG: 89 50 4E 47 0D 0A 1A 0A
      if (
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      ) {
        return 'image/png';
      }

      // GIF: GIF87a or GIF89a
      if (
        buffer[0] === 0x47 &&
        buffer[1] === 0x49 &&
        buffer[2] === 0x46 &&
        buffer[3] === 0x38 &&
        (buffer[4] === 0x37 || buffer[4] === 0x39) &&
        buffer[5] === 0x61
      ) {
        return 'image/gif';
      }

      // WebP: RIFF....WEBP
      if (
        buffer[0] === 0x52 &&
        buffer[1] === 0x49 &&
        buffer[2] === 0x46 &&
        buffer[3] === 0x46 &&
        buffer[8] === 0x57 &&
        buffer[9] === 0x45 &&
        buffer[10] === 0x42 &&
        buffer[11] === 0x50
      ) {
        return 'image/webp';
      }

      // BMP: BM
      if (buffer[0] === 0x42 && buffer[1] === 0x4d) {
        return 'image/bmp';
      }

      // HEIC/HEIF: ISOBMFF ftyp box at bytes 4-7 with HEIF-compatible brand at bytes 8-11.
      if (buffer[4] === 0x66 && buffer[5] === 0x74 && buffer[6] === 0x79 && buffer[7] === 0x70) {
        const majorBrand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
        if (HEIC_FTYP_BRANDS.has(majorBrand)) {
          return majorBrand.startsWith('he') ? 'image/heic' : 'image/heif';
        }
      }

      // PDF: %PDF
      if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) {
        return 'application/pdf';
      }

      return undefined;
    } finally {
      await fd.close();
    }
  } catch {
    return undefined;
  }
}

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

type LiveStreamSnapshot = Record<string, unknown>;
type SnapshotAnnotation = {
  action?: unknown;
  toolReason?: unknown;
  [key: string]: unknown;
};

const LIVE_STREAM_STATE_SEGMENTS = ['live-streams', 'state.json'] as const;
const LIVE_STREAM_EVENTS_SEGMENTS = ['live-streams', 'events.jsonl'] as const;
const LIVE_STREAM_EVENT_FALLBACK_MAX_BYTES = 512 * 1024;
// The state route bootstraps presentation; it is not a history API. Keeping a tiny tail preserves
// the latest frame plus a little transition context without serializing entire long-running
// desktop sessions into every chat load.
const LIVE_STREAM_STATE_RESPONSE_FRAME_LIMIT = 4;
const LIVE_STREAM_STATE_RESPONSE_ANNOTATION_LIMIT = 20;
const STALE_RUNNING_STREAM_MS = 24 * 60 * 60 * 1_000;
const HOST_FILE_SEGMENT = 'host-file' as const;
const PHOTO_STREAM_ICON_FALLBACK = (() => {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">
      <defs>
        <radialGradient id="center" cx="50%" cy="50%" r="55%">
          <stop offset="0%" stop-color="#f8fafc" />
          <stop offset="100%" stop-color="#fde68a" />
        </radialGradient>
      </defs>
      <rect width="48" height="48" rx="12" fill="#0f172a" />
      <g transform="translate(24 24)">
        <ellipse rx="6" ry="14" fill="#ec4899" />
        <ellipse rx="6" ry="14" transform="rotate(45)" fill="#f97316" />
        <ellipse rx="6" ry="14" transform="rotate(90)" fill="#eab308" />
        <ellipse rx="6" ry="14" transform="rotate(135)" fill="#22c55e" />
      </g>
      <circle cx="24" cy="24" r="6" fill="url(#center)" />
    </svg>
  `;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
})();
const PHOTO_ACTION_REASON_MAP: Record<string, string> = {
  get_recent_photos: 'View recent photos',
  get_random_photos: 'View random photos',
  search: 'Search photos',
  search_photos: 'Search photos',
  list: 'List photos',
};
const isSnapshotAnnotation = (value: unknown): value is SnapshotAnnotation =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const normalizeOfficePhotoAnnotationReason = (annotation: SnapshotAnnotation): string => {
  const action =
    typeof annotation.action === 'string' && annotation.action.trim().length > 0
      ? annotation.action.trim()
      : null;
  const fallbackReason =
    action && PHOTO_ACTION_REASON_MAP[action] ? PHOTO_ACTION_REASON_MAP[action] : 'View photo';
  const existingReason =
    typeof annotation.toolReason === 'string' && annotation.toolReason.trim().length > 0
      ? annotation.toolReason.trim()
      : '';
  const reasonBase =
    existingReason.toLowerCase() === 'view photo' || existingReason.length === 0
      ? fallbackReason
      : existingReason;
  return reasonBase.toLowerCase().startsWith('office:') ? reasonBase : `Office: ${reasonBase}`;
};

const isLiveStreamStateRequest = (segments: string[]): boolean =>
  segments.length === LIVE_STREAM_STATE_SEGMENTS.length &&
  segments[0] === LIVE_STREAM_STATE_SEGMENTS[0] &&
  segments[1] === LIVE_STREAM_STATE_SEGMENTS[1];

const isHostFileRequest = (segments: string[]): boolean =>
  segments.length === 1 && segments[0] === HOST_FILE_SEGMENT;

const isPathWithinRoot = (targetPath: string, rootPath: string): boolean =>
  targetPath === rootPath || targetPath.startsWith(`${rootPath}${path.sep}`);

const resolveDevelopmentSiblingAsset = (
  storageManager: FileStorageManager,
  employeeId: string,
  sessionId: string,
  relativeAssetPath: string
): { sessionRoot: string; assetPath: string } | null => {
  const currentRoot = path.resolve(storageManager.userDataPath);
  if (path.basename(currentRoot) !== 'Aglit AI (Dev)') {
    return null;
  }
  const productionRoot = path.join(path.dirname(currentRoot), 'Aglit AI');
  const candidateSessionRoots = [
    employeeStoragePath(productionRoot, employeeId, 'sessions', sessionId),
    path.join(productionRoot, 'sessions', sessionId),
  ];
  for (const sessionRoot of candidateSessionRoots) {
    if (readSessionEmployeeIdFromPath(sessionRoot) !== employeeId) {
      continue;
    }
    const assetPath = path.resolve(sessionRoot, relativeAssetPath);
    if (isPathWithinRoot(assetPath, sessionRoot) && fs.existsSync(assetPath)) {
      return { sessionRoot, assetPath };
    }
  }
  return null;
};

const readDevelopmentSiblingSessionEmployeeId = (
  storageManager: FileStorageManager,
  sessionId: string
): string | null => {
  const currentRoot = path.resolve(storageManager.userDataPath);
  if (path.basename(currentRoot) !== 'Aglit AI (Dev)') {
    return null;
  }
  const productionLegacySessionPath = path.join(
    path.dirname(currentRoot),
    'Aglit AI',
    'sessions',
    sessionId
  );
  return readSessionEmployeeIdFromPath(productionLegacySessionPath);
};

const resolveHostFilePath = (req: Request): string | null => {
  const rawPath =
    typeof req.query.path === 'string'
      ? req.query.path
      : Array.isArray(req.query.path) && typeof req.query.path[0] === 'string'
        ? req.query.path[0]
        : null;
  if (!rawPath) {
    return null;
  }
  return path.resolve(rawPath);
};

const collectPathVariants = (inputPath: string): string[] => {
  const variants = new Set<string>();
  const resolved = path.resolve(inputPath);
  variants.add(resolved);

  try {
    variants.add(fs.realpathSync.native(resolved));
  } catch {
    // Best effort: keep resolved path when realpath cannot be computed.
  }

  if (process.platform === 'darwin') {
    if (resolved.startsWith('/private/')) {
      variants.add(resolved.slice('/private'.length));
    } else {
      variants.add(`/private${resolved}`);
    }
  }

  return Array.from(variants);
};

const isAllowedHostFilePath = (
  candidatePath: string,
  storageManager: FileStorageManager
): boolean => {
  const homeDir = os.homedir();
  const allowedRoots = [
    path.resolve(storageManager.userDataPath, 'agents'),
    path.resolve(homeDir, 'Pictures'),
    path.resolve(homeDir, 'Downloads'),
    path.resolve(homeDir, 'Desktop'),
    path.resolve(homeDir, 'Documents'),
    path.resolve(homeDir, 'Projects'),
    path.resolve(os.tmpdir()),
    path.resolve(process.cwd()),
  ];

  const workspaceRootFromEnv =
    typeof process.env.AGLIT_WORKSPACE_ROOT === 'string'
      ? process.env.AGLIT_WORKSPACE_ROOT.trim()
      : '';
  if (workspaceRootFromEnv.length > 0) {
    allowedRoots.push(path.resolve(workspaceRootFromEnv));
  }

  const discoveredWorkspaceRoot = PathManager.findWorkspaceRoot();
  if (discoveredWorkspaceRoot) {
    allowedRoots.push(path.resolve(discoveredWorkspaceRoot));
  }

  const candidateVariants = collectPathVariants(candidatePath);
  const rootVariants = allowedRoots.flatMap(root => collectPathVariants(root));

  return rootVariants.some(root =>
    candidateVariants.some(candidate => isPathWithinRoot(candidate, root))
  );
};

const readSnapshotTime = (entry: LiveStreamSnapshot): number => {
  const updatedAt = entry.updatedAt;
  const timestamp = entry.timestamp;
  return Math.max(
    typeof updatedAt === 'number' ? updatedAt : 0,
    typeof timestamp === 'number' ? timestamp : 0
  );
};

const preferRequiredString = (primary: unknown, fallback: unknown): string => {
  if (typeof primary === 'string' && primary.trim().length > 0) {
    return primary;
  }
  if (typeof fallback === 'string' && fallback.trim().length > 0) {
    return fallback;
  }
  if (typeof primary === 'string') {
    return primary;
  }
  if (typeof fallback === 'string') {
    return fallback;
  }
  return '';
};

const preferOptionalString = (primary: unknown, fallback: unknown): string | undefined => {
  if (typeof primary === 'string' && primary.trim().length > 0) {
    return primary;
  }
  if (typeof fallback === 'string' && fallback.trim().length > 0) {
    return fallback;
  }
  if (typeof primary === 'string') {
    return primary;
  }
  if (typeof fallback === 'string') {
    return fallback;
  }
  return undefined;
};

const mergeArrayUnique = (a: unknown, b: unknown): unknown[] => {
  const left = Array.isArray(a) ? a : [];
  const right = Array.isArray(b) ? b : [];
  if (left.length === 0) {
    return [...right];
  }
  if (right.length === 0) {
    return [...left];
  }

  const merged = [...left];
  const seen = new Set(left.map(item => JSON.stringify(item)));
  for (const item of right) {
    const key = JSON.stringify(item);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(item);
  }
  return merged;
};

const compactSnapshotForStateResponse = (snapshot: LiveStreamSnapshot): LiveStreamSnapshot => ({
  ...snapshot,
  ...(Array.isArray(snapshot.frames)
    ? { frames: snapshot.frames.slice(-LIVE_STREAM_STATE_RESPONSE_FRAME_LIMIT) }
    : {}),
  ...(Array.isArray(snapshot.annotations)
    ? {
        annotations: snapshot.annotations.slice(-LIVE_STREAM_STATE_RESPONSE_ANNOTATION_LIMIT),
      }
    : {}),
});

const mergeSnapshotEntries = (
  existing: LiveStreamSnapshot,
  incoming: LiveStreamSnapshot
): LiveStreamSnapshot => {
  const existingTime = readSnapshotTime(existing);
  const incomingTime = readSnapshotTime(incoming);
  const newest = incomingTime > existingTime ? incoming : existing;
  const oldest = incomingTime > existingTime ? existing : incoming;

  return compactSnapshotForStateResponse({
    ...oldest,
    ...newest,
    streamId: preferRequiredString(newest.streamId, oldest.streamId),
    appId: preferRequiredString(newest.appId, oldest.appId),
    appName: preferRequiredString(newest.appName, oldest.appName),
    windowId: preferRequiredString(newest.windowId, oldest.windowId),
    windowName: preferRequiredString(newest.windowName, oldest.windowName),
    tabId: preferOptionalString(newest.tabId, oldest.tabId),
    tabName: preferOptionalString(newest.tabName, oldest.tabName),
    appIcon:
      typeof newest.appIcon === 'string' || newest.appIcon === null
        ? newest.appIcon
        : oldest.appIcon,
    updatedAt: Math.max(
      typeof existing.updatedAt === 'number' ? existing.updatedAt : 0,
      typeof incoming.updatedAt === 'number' ? incoming.updatedAt : 0
    ),
    timestamp: Math.max(
      typeof existing.timestamp === 'number' ? existing.timestamp : 0,
      typeof incoming.timestamp === 'number' ? incoming.timestamp : 0
    ),
    frames: mergeArrayUnique(existing.frames, incoming.frames),
    annotations: mergeArrayUnique(existing.annotations, incoming.annotations),
  });
};

const normalizeAssetPathForRequest = (
  value: string,
  requestedEmployeeId: string,
  sessionId: string
): string => {
  if (!value) {
    return value;
  }

  const canonicalEmployeeId = encodeURIComponent(requestedEmployeeId);
  const canonicalSessionId = encodeURIComponent(sessionId);
  const collapsedMatch = value.match(/^\/session-assets\/sessions\/([^/]+)\/(.+)$/);
  if (collapsedMatch) {
    const [, rawSessionId, remainder] = collapsedMatch;
    return `/session-assets/${canonicalEmployeeId}/${rawSessionId}/${remainder}`;
  }

  const scopedMatch = value.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
  if (scopedMatch) {
    const [, , rawSessionId] = scopedMatch;
    let decodedSessionId = rawSessionId;
    try {
      decodedSessionId = decodeURIComponent(rawSessionId);
    } catch {
      decodedSessionId = rawSessionId;
    }
    if (decodedSessionId === sessionId) {
      return `/session-assets/${canonicalEmployeeId}/${canonicalSessionId}/${scopedMatch[3]}`;
    }
    return value;
  }

  if (path.isAbsolute(value) && !value.startsWith('/session-assets/')) {
    const normalizedAbsolutePath = value.split('\\').join('/');
    const sessionMarkers = [
      `/sessions/${sessionId}/`,
      `/sessions/${encodeURIComponent(sessionId)}/`,
    ];
    for (const marker of sessionMarkers) {
      const markerIndex = normalizedAbsolutePath.indexOf(marker);
      if (markerIndex < 0) {
        continue;
      }
      const relativePath = normalizedAbsolutePath.slice(markerIndex + marker.length);
      if (relativePath.trim().length === 0) {
        break;
      }
      return `/session-assets/${canonicalEmployeeId}/${canonicalSessionId}/${relativePath
        .split('/')
        .filter(Boolean)
        .map(segment => encodeURIComponent(segment))
        .join('/')}`;
    }
    return `/session-assets/${canonicalEmployeeId}/${canonicalSessionId}/${HOST_FILE_SEGMENT}?path=${encodeURIComponent(value)}`;
  }

  return value;
};

const normalizeSnapshotForRequest = (
  snapshot: LiveStreamSnapshot,
  requestedEmployeeId: string,
  sessionId: string,
  sessionPath: string
): LiveStreamSnapshot | null => {
  let changed = false;

  const normalizedSnapshot: LiveStreamSnapshot = { ...snapshot };
  const snapshotTime = readSnapshotTime(snapshot);
  if (
    snapshot.status === 'running' &&
    snapshotTime > 0 &&
    Date.now() - snapshotTime > STALE_RUNNING_STREAM_MS
  ) {
    normalizedSnapshot.status = 'ended';
    normalizedSnapshot.appIcon = null;
    changed = true;
  }
  const streamId = typeof snapshot.streamId === 'string' ? snapshot.streamId : '';
  const appId = typeof snapshot.appId === 'string' ? snapshot.appId : '';
  if (appId === 'file' && streamId.startsWith('photo-')) {
    const appName = typeof snapshot.appName === 'string' ? snapshot.appName : '';
    if (appName.trim().toLowerCase() === 'photo') {
      normalizedSnapshot.appName = 'Photos';
      changed = true;
    }
    const appIcon = typeof snapshot.appIcon === 'string' ? snapshot.appIcon.trim() : '';
    if (!appIcon) {
      normalizedSnapshot.appIcon = PHOTO_STREAM_ICON_FALLBACK;
      changed = true;
    }
    if (Array.isArray(snapshot.annotations)) {
      const normalizedAnnotations = snapshot.annotations.map(annotation => {
        if (!isSnapshotAnnotation(annotation)) {
          return annotation;
        }
        const normalizedReason = normalizeOfficePhotoAnnotationReason(annotation);
        const existingReason =
          typeof annotation.toolReason === 'string' ? annotation.toolReason.trim() : '';
        if (normalizedReason === existingReason) {
          return annotation;
        }
        changed = true;
        return {
          ...annotation,
          toolReason: normalizedReason,
        };
      });
      normalizedSnapshot.annotations = normalizedAnnotations;
    }
  }

  const frames = Array.isArray(normalizedSnapshot.frames) ? normalizedSnapshot.frames : [];
  let visualPointerCount = 0;
  const normalizedFrames = frames.flatMap(frame => {
    if (!frame || typeof frame !== 'object') {
      return [frame];
    }
    const record = frame as Record<string, unknown>;
    if (typeof record.path !== 'string' || record.path.length === 0) {
      return [frame];
    }
    const normalizedPath = normalizeAssetPathForRequest(record.path, requestedEmployeeId, sessionId);
    if (record.type === 'visual') {
      visualPointerCount += 1;
      const sessionAssetPrefix = `/session-assets/${encodeURIComponent(requestedEmployeeId)}/${encodeURIComponent(sessionId)}/`;
      const protocolPrefix = `aglit-ai://session/sessions/${encodeURIComponent(sessionId)}/`;
      const relativePath = normalizedPath.startsWith(sessionAssetPrefix)
        ? normalizedPath.slice(sessionAssetPrefix.length)
        : normalizedPath.startsWith(protocolPrefix)
          ? normalizedPath.slice(protocolPrefix.length)
          : null;
      if (relativePath !== null) {
        const decodedSegments = relativePath
          .split('/')
          .filter(Boolean)
          .map(segment => {
            try {
              return decodeURIComponent(segment);
            } catch {
              return segment;
            }
          });
        const assetPath = path.resolve(sessionPath, ...decodedSegments);
        if (!isPathWithinRoot(assetPath, sessionPath) || !fs.existsSync(assetPath)) {
          changed = true;
          return [];
        }
      }
    }
    if (normalizedPath === record.path) {
      return [frame];
    }
    changed = true;
    return [
      {
        ...record,
        path: normalizedPath,
      },
    ];
  });

  if (
    visualPointerCount > 0 &&
    !normalizedFrames.some(frame => {
      return Boolean(
        frame && typeof frame === 'object' && (frame as Record<string, unknown>).type === 'visual'
      );
    })
  ) {
    return null;
  }

  if (!changed) {
    return snapshot;
  }

  return {
    ...normalizedSnapshot,
    frames: normalizedFrames,
  };
};

const resolveLiveStreamSessionPath = (
  storageManager: FileStorageManager,
  employeeId: string,
  sessionId: string,
  ownedSessionPath: string
): string => {
  if (fs.existsSync(ownedSessionPath)) return ownedSessionPath;
  const legacySessionPath = storageManager.getFullFilePath(['sessions', sessionId], {
    ensureParent: false,
  });
  // Stream reads precede static asset migration. Retain same-owner legacy evidence without
  // creating directories, moving history, or discovering a different agent's session.
  return readSessionEmployeeIdFromPath(legacySessionPath) === employeeId
    ? legacySessionPath
    : ownedSessionPath;
};

const snapshotMergeKey = (snapshot: LiveStreamSnapshot, fallbackStreamId: string): string => {
  if (typeof snapshot.streamId === 'string' && snapshot.streamId.trim().length > 0) {
    return `stream:${snapshot.streamId.trim()}`;
  }
  if (typeof snapshot.windowId === 'string' && snapshot.windowId.trim().length > 0) {
    return `window:${snapshot.windowId.trim()}`;
  }
  return `fallback:${fallbackStreamId}`;
};

const hasUsableVisualFrame = (snapshot: LiveStreamSnapshot): boolean => {
  const frames = Array.isArray(snapshot.frames) ? snapshot.frames : [];
  return frames.some(frame => {
    if (!frame || typeof frame !== 'object') {
      return false;
    }
    const record = frame as Record<string, unknown>;
    return typeof record.path === 'string' && record.path.trim().length > 0;
  });
};

const framePathExistsForSession = async (
  framePath: string,
  sessionId: string,
  sessionPath: string
): Promise<boolean> => {
  if (!framePath.trim()) {
    return false;
  }
  if (path.isAbsolute(framePath)) {
    return fs.promises.access(framePath).then(
      () => true,
      () => false
    );
  }

  const sessionAssetPrefixes = [
    `/session-assets/sessions/${sessionId}/`,
    `/session-assets/sessions/${encodeURIComponent(sessionId)}/`,
    `aglit-ai://session/sessions/${sessionId}/`,
    `aglit-ai://session/sessions/${encodeURIComponent(sessionId)}/`,
  ];
  for (const prefix of sessionAssetPrefixes) {
    if (!framePath.startsWith(prefix)) {
      continue;
    }
    const relativePath = framePath.slice(prefix.length);
    if (!relativePath.trim()) {
      return false;
    }
    const decodedSegments = relativePath
      .split('/')
      .filter(Boolean)
      .map(segment => {
        try {
          return decodeURIComponent(segment);
        } catch {
          return segment;
        }
      });
    const assetPath = path.join(sessionPath, ...decodedSegments);
    return fs.promises.access(assetPath).then(
      () => true,
      () => false
    );
  }

  return true;
};

const filterExistingSnapshotFrames = async (
  snapshot: LiveStreamSnapshot,
  sessionId: string,
  sessionPath: string
): Promise<LiveStreamSnapshot | null> => {
  const frames = Array.isArray(snapshot.frames) ? snapshot.frames : [];
  const existingFrames: unknown[] = [];
  for (
    let index = frames.length - 1;
    index >= 0 && existingFrames.length < LIVE_STREAM_STATE_RESPONSE_FRAME_LIMIT;
    index -= 1
  ) {
    const frame = frames[index];
    if (!frame || typeof frame !== 'object') {
      continue;
    }
    const record = frame as Record<string, unknown>;
    const framePath = typeof record.path === 'string' ? record.path : '';
    if (await framePathExistsForSession(framePath, sessionId, sessionPath)) {
      existingFrames.push(frame);
    }
  }
  if (existingFrames.length === 0) {
    return null;
  }
  return {
    ...snapshot,
    frames: existingFrames.reverse(),
  };
};

const readTailUtf8 = async (filePath: string, maxBytes: number): Promise<string> => {
  const stat = await fs.promises.stat(filePath);
  if (!stat.isFile() || stat.size <= 0) {
    return '';
  }
  const bytesToRead = Math.min(stat.size, maxBytes);
  const start = stat.size - bytesToRead;
  const fd = await fs.promises.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(bytesToRead);
    const { bytesRead } = await fd.read(buffer, 0, bytesToRead, start);
    let text = buffer.subarray(0, bytesRead).toString('utf8');
    if (start > 0) {
      const firstNewline = text.indexOf('\n');
      text = firstNewline >= 0 ? text.slice(firstNewline + 1) : '';
    }
    return text;
  } finally {
    await fd.close();
  }
};

const readLiveStreamEventSnapshots = async (
  sessionId: string,
  sessionPath: string
): Promise<LiveStreamSnapshot[]> => {
  const eventsPath = path.join(sessionPath, ...LIVE_STREAM_EVENTS_SEGMENTS);

  try {
    const raw = await readTailUtf8(eventsPath, LIVE_STREAM_EVENT_FALLBACK_MAX_BYTES);
    if (!raw.trim()) {
      return [];
    }
    const snapshots: LiveStreamSnapshot[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      try {
        const parsed = JSON.parse(trimmed) as LiveStreamSnapshot;
        if (!parsed || typeof parsed !== 'object' || !hasUsableVisualFrame(parsed)) {
          continue;
        }
        const filtered = await filterExistingSnapshotFrames(parsed, sessionId, sessionPath);
        if (filtered) {
          snapshots.push(filtered);
        }
      } catch {
        // A truncated or partially-written event should not block page hydration.
      }
    }
    return snapshots;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    console.warn(
      `⚠️ [SessionAssetsRouter] Failed to read live stream event fallback for ${sessionId}:`,
      error
    );
    return [];
  }
};

const loadMergedLiveStreamState = async (
  requestedEmployeeId: string,
  sessionId: string,
  sessionPath: string,
  liveStreamStateService?: StreamStateRepository
): Promise<Record<string, LiveStreamSnapshot> | null> => {
  const merged = new Map<string, LiveStreamSnapshot>();
  let foundAny = false;

  const mergeSnapshot = (streamId: string, snapshot: LiveStreamSnapshot): void => {
    const compactSnapshot = compactSnapshotForStateResponse(snapshot);
    const mergeKey = snapshotMergeKey(snapshot, streamId);
    const existing = merged.get(mergeKey);
    if (!existing) {
      merged.set(mergeKey, compactSnapshot);
      return;
    }
    merged.set(mergeKey, mergeSnapshotEntries(existing, compactSnapshot));
  };

  if (liveStreamStateService) {
    const snapshots = await liveStreamStateService.loadStateWithFramesAsync(
      requestedEmployeeId,
      sessionId
    );
    if (snapshots && typeof snapshots === 'object' && Object.keys(snapshots).length > 0) {
      foundAny = true;
      for (const [streamId, snapshotValue] of Object.entries(snapshots)) {
        if (!snapshotValue || typeof snapshotValue !== 'object') {
          continue;
        }
        mergeSnapshot(streamId, snapshotValue as LiveStreamSnapshot);
      }
    }
  }

  const statePath = path.join(sessionPath, 'live-streams', 'state.json');
  {
    try {
      const raw = await fs.promises.readFile(statePath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, LiveStreamSnapshot>;
      if (parsed && typeof parsed === 'object') {
        foundAny = true;
        for (const [streamId, snapshot] of Object.entries(parsed)) {
          if (!snapshot || typeof snapshot !== 'object') {
            continue;
          }
          mergeSnapshot(streamId, snapshot);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(
          `⚠️ [SessionAssetsRouter] Failed to parse live stream state for ${sessionId}:`,
          error
        );
      }
    }
  }

  const eventSnapshots = await readLiveStreamEventSnapshots(sessionId, sessionPath);
  if (eventSnapshots.length > 0) {
    foundAny = true;
    eventSnapshots.forEach((snapshot, index) => {
      const streamId = typeof snapshot.streamId === 'string' ? snapshot.streamId : `event-${index}`;
      mergeSnapshot(streamId, snapshot);
    });
  }

  if (!foundAny) {
    return null;
  }

  await Promise.all(Array.from(merged.entries()).map(async ([mergeKey, snapshot]) => {
    const targetAvailability = await readStreamTargetAvailability(snapshot as LiveStream);
    if (targetAvailability && targetAvailability !== snapshot.targetAvailability) {
      const updated = { ...snapshot, targetAvailability };
      merged.set(mergeKey, updated);
      if (typeof snapshot.streamId === 'string') {
        liveStreamStateService?.persistLiveStreamSnapshot(requestedEmployeeId, sessionId, snapshot.streamId, updated as LiveStream);
      }
    }
  }));

  const normalized = Array.from(merged.entries()).flatMap(([mergeKey, snapshot]) => {
    const normalizedSnapshot = normalizeSnapshotForRequest(
      snapshot,
      requestedEmployeeId,
      sessionId,
      sessionPath
    );
    if (!normalizedSnapshot) {
      return [];
    }
    const normalizedStreamId =
      typeof normalizedSnapshot.streamId === 'string' &&
      normalizedSnapshot.streamId.trim().length > 0
        ? normalizedSnapshot.streamId.trim()
        : mergeKey;
    return [[normalizedStreamId, normalizedSnapshot] as const];
  });
  return Object.fromEntries(normalized);
};

export function createSessionAssetsRouter(
  deps: SessionAssetsRouterDependencies,
  config?: BaseRouterConfig & { requireEncryptedRead?: boolean }
) {
  const liveStreamStateResponseCache = new Map<
    string,
    { expiresAt: number; value: Record<string, LiveStreamSnapshot> | null }
  >();
  const pendingLiveStreamStates = new Map<
    string,
    Promise<Record<string, LiveStreamSnapshot> | null>
  >();
  const loadSharedLiveStreamState = (employeeId: string, sessionId: string, sessionPath: string) => {
    const key = `${employeeId}\u0000${sessionId}`;
    const pending = pendingLiveStreamStates.get(key);
    if (pending) return pending;
    const read = loadMergedLiveStreamState(
      employeeId,
      sessionId,
      sessionPath,
      deps.liveStreamStateService
    ).finally(() => pendingLiveStreamStates.delete(key));
    pendingLiveStreamStates.set(key, read);
    return read;
  };
  const liveStreamStateResponseCacheTtlMs = 1_000;
  const liveStreamStateResponseCacheMaxSize = 64;
  let latestDeviceFrameCache: { buffer: Buffer; capturedAt: number } | null = null;
  let latestDeviceFrameInFlight: Promise<Buffer> | null = null;
  let latestDeviceFrameLastFailure: { failedAt: number; message: string } | null = null;

  const getPersistedLatestDeviceFramePath = (): string =>
    deps.storageManager.getFullFilePath(
      [
        'agents',
        DEVICE_LATEST_FRAME_EMPLOYEE_ID,
        'sessions',
        DEVICE_LATEST_FRAME_SESSION_ID,
        ...DEVICE_LATEST_FRAME_RELATIVE_PATH,
      ],
      { ensureParent: false }
    );

  const readPersistedLatestDeviceFrame = async (): Promise<Buffer | null> => {
    try {
      const framePath = getPersistedLatestDeviceFramePath();
      const stat = await fs.promises.stat(framePath);
      if (!stat.isFile() || stat.size <= 0) {
        return null;
      }
      const buffer = await fs.promises.readFile(framePath);
      latestDeviceFrameCache = { buffer, capturedAt: Date.now() };
      return buffer;
    } catch {
      return null;
    }
  };

  const writePersistedLatestDeviceFrame = async (buffer: Buffer): Promise<void> => {
    try {
      const framePath = getPersistedLatestDeviceFramePath();
      await fs.promises.mkdir(path.dirname(framePath), { recursive: true });
      await fs.promises.writeFile(framePath, buffer);
    } catch (error) {
      console.warn('[SessionAssetsRouter] Failed to persist latest device frame:', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const withLatestFrameTimeout = async (capturePromise: Promise<Buffer>): Promise<Buffer> =>
    new Promise<Buffer>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(
          new Error(
            `Latest device frame capture timed out after ${DEVICE_LATEST_FRAME_CAPTURE_TIMEOUT_MS}ms`
          )
        );
      }, DEVICE_LATEST_FRAME_CAPTURE_TIMEOUT_MS);
      capturePromise.then(resolve, reject).finally(() => clearTimeout(timeout));
    });

  const captureLatestDeviceFrameCached = async (): Promise<Buffer> => {
    const now = Date.now();
    if (
      latestDeviceFrameCache &&
      now - latestDeviceFrameCache.capturedAt <= DEVICE_LATEST_FRAME_CACHE_MS
    ) {
      return latestDeviceFrameCache.buffer;
    }
    if (latestDeviceFrameInFlight) {
      return withLatestFrameTimeout(latestDeviceFrameInFlight);
    }
    if (!deps.captureLatestDeviceFrame) {
      throw new Error('Latest device frame capture is unavailable');
    }
    if (
      latestDeviceFrameLastFailure &&
      now - latestDeviceFrameLastFailure.failedAt <= DEVICE_LATEST_FRAME_FAILURE_BACKOFF_MS
    ) {
      throw new Error(
        `Latest device frame capture is in failure backoff: ${latestDeviceFrameLastFailure.message}`
      );
    }
    const captureLatestDeviceFrame = deps.captureLatestDeviceFrame;
    latestDeviceFrameInFlight = captureLatestDeviceFrame()
      .then(buffer => {
        latestDeviceFrameCache = { buffer, capturedAt: Date.now() };
        latestDeviceFrameLastFailure = null;
        void writePersistedLatestDeviceFrame(buffer);
        return buffer;
      })
      .catch(error => {
        latestDeviceFrameLastFailure = {
          failedAt: Date.now(),
          message: error instanceof Error ? error.message : String(error),
        };
        throw error;
      })
      .finally(() => {
        latestDeviceFrameInFlight = null;
      });
    return withLatestFrameTimeout(latestDeviceFrameInFlight);
  };

  const baseRouter = new BaseRouter({
    prefix: config?.prefix ?? 'session-assets',
    mode: config?.mode,
    baseURL: config?.baseURL,
    enableCSRF: false,
  });

  const serveAssetHandler = async (req: Request, res: Response) => {
    const sendBytes = (buffer: Buffer, contentType: string, filename = 'asset') => {
      const channel = getAuthenticatedRemoteChannel(req);
      res.setHeader('Cache-Control', 'no-store');
      if ((req as Request & { isIpc?: boolean }).isIpc && !channel) {
        return res.json({ _file: true, content: buffer.toString('base64'), headers: { 'Content-Type': contentType } });
      }
      if (channel) {
        // The channel seals bytes and metadata together once.
        return res.json({
          _binary: true, encoding: 'base64', data: buffer.toString('base64'),
          contentType, filename, cacheControl: 'no-store',
        });
      }
      res.setHeader('Content-Type', contentType);
      return res.send(buffer);
    };
    try {
      const captureMode = req.query.captureMode;
      if (captureMode !== undefined && captureMode !== 'cached' && captureMode !== 'live') {
        return res.status(400).json({ error: 'Invalid capture mode' });
      }
      const sessionId = req.params.sessionId;
      const explicitEmployeeId =
        (typeof req.params.employeeId === 'string' && req.params.employeeId.trim()) ||
        (typeof req.query.employeeId === 'string' && req.query.employeeId.trim()) ||
        null;
      let pointerSessionPath: string | null = null;
      if (sessionId) {
        // The authorized asset scope selects one owned copy, even after migrations.
        // Unscoped references still require unambiguous canonical ownership.
        pointerSessionPath = resolveSessionPath(deps.storageManager, {
          sessionId,
          ...(explicitEmployeeId ? { employeeId: explicitEmployeeId } : {}),
        });
      }
      const employeeId =
        (pointerSessionPath ? readSessionEmployeeIdFromPath(pointerSessionPath) : null) ||
        explicitEmployeeId ||
        (sessionId ? readDevelopmentSiblingSessionEmployeeId(deps.storageManager, sessionId) : null) ||
        'root-agent';
      const rawAssetPath = (req.params as unknown as { assetPath?: string | string[] }).assetPath;

      verboseLog(
        `🔍 [SessionAssetsRouter] Request params:`,
        JSON.stringify({ employeeId, sessionId, rawAssetPath, params: req.params }, null, 2)
      );

      const assetSegmentsSource = Array.isArray(rawAssetPath)
        ? rawAssetPath
        : typeof rawAssetPath === 'string'
          ? rawAssetPath.split('/')
          : [];
      const relativeSegments = assetSegmentsSource
        .map(segment => decodeURIComponent(segment.trim()))
        .filter(Boolean);

      verboseLog(
        `🔍 [SessionAssetsRouter] Parsed segments:`,
        JSON.stringify({ relativeSegments }, null, 2)
      );

      if (!sessionId || !pointerSessionPath || relativeSegments.length === 0) {
        return res.status(400).json({ error: 'Invalid session asset path' });
      }

      const isDeviceLatestFrameRequest =
        (req.method === 'GET' || req.method === 'POST') &&
        employeeId === DEVICE_LATEST_FRAME_EMPLOYEE_ID &&
        sessionId === DEVICE_LATEST_FRAME_SESSION_ID &&
        relativeSegments.length === DEVICE_LATEST_FRAME_RELATIVE_PATH.length &&
        DEVICE_LATEST_FRAME_RELATIVE_PATH.every(
          (segment, index) => relativeSegments[index] === segment
        );

      if (isDeviceLatestFrameRequest && captureMode === 'cached') {
        const buffer = await readPersistedLatestDeviceFrame();
        res.setHeader('Cache-Control', 'no-store, max-age=0');
        if (!buffer) {
          return res.status(404).json({ error: 'No persisted desktop preview is available' });
        }
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('X-Aglit-Device-Latest-Frame', 'persisted');
        return sendBytes(buffer, 'image/png');
      }

      if (isDeviceLatestFrameRequest && deps.captureLatestDeviceFrame) {
        try {
          const buffer = await captureLatestDeviceFrameCached();
          res.setHeader('Cache-Control', 'no-store, max-age=0');
          res.setHeader('Content-Type', 'image/png');
          res.setHeader('X-Aglit-Device-Latest-Frame', 'live-capture');
          return sendBytes(buffer, 'image/png');
        } catch (error) {
          const fallbackFrame = await readPersistedLatestDeviceFrame();
          if (fallbackFrame) {
            res.setHeader('Cache-Control', 'no-store, max-age=0');
            res.setHeader('Content-Type', 'image/png');
            res.setHeader('X-Aglit-Device-Latest-Frame', 'persisted-after-capture-error');
            return sendBytes(fallbackFrame, 'image/png');
          }
          console.warn('[SessionAssetsRouter] Failed to capture latest device frame:', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (isLiveStreamStateRequest(relativeSegments)) {
        // Frame fallback clients can poll several times per second. Re-reading state/events and
        // stat'ing every historical frame on each request blocks the Electron main event loop and
        // provides no benefit to WebRTC, which is the live transport. Keep disk fallback fresh to
        // one second while coalescing the repeated filesystem work.
        const cacheKey = `${employeeId}\u0000${sessionId}`;
        const now = Date.now();
        const cachedState = liveStreamStateResponseCache.get(cacheKey);
        const mergedState =
          cachedState && cachedState.expiresAt > now
            ? cachedState.value
            : await loadSharedLiveStreamState(
                employeeId,
                sessionId,
                resolveLiveStreamSessionPath(deps.storageManager, employeeId, sessionId, pointerSessionPath)
              );
        if (!cachedState || cachedState.expiresAt <= now) {
          liveStreamStateResponseCache.set(cacheKey, {
            expiresAt: Date.now() + liveStreamStateResponseCacheTtlMs,
            value: mergedState,
          });
          while (liveStreamStateResponseCache.size > liveStreamStateResponseCacheMaxSize) {
            const oldestKey = liveStreamStateResponseCache.keys().next().value;
            if (!oldestKey) break;
            liveStreamStateResponseCache.delete(oldestKey);
          }
        }
        if (mergedState) {
          res.setHeader('Cache-Control', 'no-store');
          return res.json(mergedState);
        }
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Retry-After', '1');
        return res.status(202).json({
          status: 'processing',
          message: 'Live stream state is still being prepared',
          retryDelayMs: 250,
        });
      }

      const isHostFile = isHostFileRequest(relativeSegments);
      let sessionRoot: string | null = null;
      let relativeAssetPath: string | null = null;
      let assetPath: string;

      if (isHostFile) {
        const hostFilePath = resolveHostFilePath(req);
        if (!hostFilePath) {
          return res.status(400).json({ error: 'Missing host file path' });
        }
        if (!isAllowedHostFilePath(hostFilePath, deps.storageManager)) {
          return res.status(403).json({ error: 'Host file path is not allowed' });
        }
        assetPath = hostFilePath;
      } else {
        relativeAssetPath = path.join(...relativeSegments);
        // Resolve ownership once, then migrate only the requested legacy asset into that scope.
        sessionRoot = getAgentSessionPath(deps.storageManager, employeeId, sessionId, {
          ensureParent: false,
        });
        assetPath = path.resolve(sessionRoot, relativeAssetPath);
        if (!fs.existsSync(assetPath) && isPathWithinRoot(assetPath, sessionRoot)) {
          const legacyRoot = deps.storageManager.getFullFilePath(['sessions', sessionId], {
            ensureDirectory: false,
          });
          const legacyOwner = readSessionEmployeeIdFromPath(legacyRoot);
          const ownedOwner = readSessionEmployeeIdFromPath(sessionRoot);
          const legacyAsset = path.resolve(legacyRoot, relativeAssetPath);
          if (
            (legacyOwner === employeeId || (!legacyOwner && ownedOwner === employeeId)) &&
            isPathWithinRoot(legacyAsset, legacyRoot)
          ) {
            try {
              if ((await fs.promises.stat(legacyAsset)).isFile()) {
                await fs.promises.mkdir(path.dirname(assetPath), { recursive: true });
                await fs.promises.copyFile(legacyAsset, assetPath, fs.constants.COPYFILE_EXCL);
              }
            } catch (error) {
              if (!['ENOENT', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? ''))
                throw error;
            }
          }
        }
        if (!fs.existsSync(assetPath)) {
          const developmentSiblingAsset = resolveDevelopmentSiblingAsset(
            deps.storageManager,
            employeeId,
            sessionId,
            relativeAssetPath
          );
          if (developmentSiblingAsset) {
            sessionRoot = developmentSiblingAsset.sessionRoot;
            assetPath = developmentSiblingAsset.assetPath;
          }
        }
      }

      verboseLog(
        `🔍 [SessionAssetsRouter] Resolved paths:`,
        JSON.stringify({ sessionRoot, assetPath, isHostFile }, null, 2)
      );

      if (sessionRoot && assetPath === sessionRoot) {
        return res.status(400).json({ error: 'Asset path must reference a file' });
      }

      if (sessionRoot && !isPathWithinRoot(assetPath, sessionRoot)) {
        console.warn(
          '⚠️ [SessionAssetsRouter] Path traversal attempt blocked',
          JSON.stringify({ assetPath, sessionRoot }, null, 2)
        );
        return res.status(403).json({ error: 'Access to the requested asset is forbidden' });
      }

      const parseNumericQuery = (value: unknown): number | null => {
        if (value === undefined || value === null) {
          return null;
        }
        if (typeof value === 'string' && value.trim().length > 0) {
          const parsed = Number.parseInt(value, 10);
          return Number.isFinite(parsed) ? parsed : null;
        }
        if (Array.isArray(value) && value.length > 0) {
          return parseNumericQuery(value[0]);
        }
        return null;
      };

      // Missing proofs, recents previews, and live-stream frames used to retry 40 * 250ms
      // (= 10s) on the server. Chat/recents load many of those in parallel, so one absent
      // PNG froze the remote UI. Missing files now return 404 without a server-side wait.
      // Callers that still need a short write-race wait can pass maxRetries/retryDelayMs.
      const maxRetries =
        parseNumericQuery((req.query as Record<string, unknown>).maxRetries) ??
        parseNumericQuery((req.query as Record<string, unknown>).retries) ??
        1;
      const retryDelay =
        parseNumericQuery((req.query as Record<string, unknown>).retryDelayMs) ??
        parseNumericQuery((req.query as Record<string, unknown>).delayMs) ??
        0;

      let stat = null;
      let lastError = null;

      for (let attempt = 0; attempt < maxRetries; attempt++) {
        try {
          stat = await fs.promises.stat(assetPath);
          lastError = null;
          break;
        } catch (err: any) {
          lastError = err;
          if (attempt < maxRetries - 1 && retryDelay > 0) {
            await new Promise(resolve => setTimeout(resolve, retryDelay));
          }
        }
      }

      // No producer is known to be preparing an absent file. A missing proof is a 404,
      // not an indefinitely renewable 202; live-stream preparation is handled above.
      if (lastError && (lastError as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[SessionAssetsRouter] Asset read failed:', lastError);
      }

      if (!stat || !stat.isFile()) {
        console.warn(
          '⚠️ [SessionAssetsRouter] Asset not found',
          JSON.stringify(
            {
              employeeId,
              sessionId,
              assetPath,
              sessionRoot,
              statExists: !!stat,
              retriedTimes: maxRetries,
            },
            null,
            2
          )
        );
        return res.status(404).json({ error: 'Asset not found' });
      }

      if (!isHostFile) {
        // A session asset must stay in its owned session directory even when
        // the stored path contains a symlink.
        const canonicalAssetPath = await fs.promises.realpath(assetPath);
        if (!sessionRoot ||
            !isPathWithinRoot(canonicalAssetPath, await fs.promises.realpath(sessionRoot))) {
          return res.status(403).json({ error: 'Access to the requested asset is forbidden' });
        }
        assetPath = canonicalAssetPath;
      }

      // Detect MIME type for files without extensions
      const ext = path.extname(assetPath).toLowerCase();
      let contentType: string | undefined;
      if (!ext || ext === '.') {
        contentType = await detectMimeTypeFromContent(assetPath);
        verboseLog(
          `🔍 [SessionAssetsRouter] Detected MIME type from content:`,
          JSON.stringify({ assetPath, contentType }, null, 2)
        );
      }

      const shouldServePrettyJson =
        isHostFile &&
        !shouldServeOriginalAsset(req) &&
        stat.size <= MAX_JSON_PRETTY_PRINT_BYTES &&
        (isJsonExtension(ext) || isJsonMime(contentType));
      if (shouldServePrettyJson) {
        try {
          const rawJson = await fs.promises.readFile(assetPath, 'utf8');
          const prettyJson = tryPrettyPrintJson(rawJson);
          if (prettyJson !== null) {
            res.setHeader('Cache-Control', 'private, max-age=60');
            // Force plain text so browser JSON viewers don't inject their own pretty-print toggles.
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            return sendBytes(Buffer.from(prettyJson), 'text/plain; charset=utf-8', path.basename(assetPath));
          }
        } catch (error) {
          verboseLog(
            `⚠️ [SessionAssetsRouter] Failed to pretty-print JSON host file, falling back to sendFile`,
            JSON.stringify({ assetPath, error: String(error) }, null, 2)
          );
        }
      }

      const shouldTranscodeHeic =
        !shouldServeOriginalAsset(req) && (isHeicExtension(ext) || isHeicMime(contentType));
      if (shouldTranscodeHeic) {
        const transcoded = await transcodeHeicToJpeg(assetPath);
        if (transcoded && transcoded.length > 0) {
          res.setHeader('Cache-Control', 'private, max-age=60');
          res.setHeader('Content-Type', 'image/jpeg');
          return sendBytes(transcoded, 'image/jpeg', path.basename(assetPath));
        }
      }

      // Build headers with detected content type if available
      const headers: Record<string, string> = {
        'Cache-Control': 'private, max-age=60',
      };
      if (contentType) {
        headers['Content-Type'] = contentType;
      }
      if (shouldForcePlainTextForHostFile(isHostFile, ext)) {
        headers['Content-Type'] = 'text/plain; charset=utf-8';
      }

      const sendFilePath = assetPath;
      const sendFileOptions = { headers };

      if (req.method === 'POST') {
        if ((req as Request & { isIpc?: boolean }).isIpc) {
          const mimeType = headers['Content-Type'] || await detectMimeTypeFromContent(assetPath) || 'application/octet-stream';
          return sendBytes(await fs.promises.readFile(assetPath), mimeType, path.basename(assetPath));
        }
        res.type(contentType || (shouldForcePlainTextForHostFile(isHostFile, ext) ? 'text/plain' : ext || 'application/octet-stream'));
        const mimeType = String(res.getHeader('Content-Type') || 'application/octet-stream');
        return sendBytes(await fs.promises.readFile(assetPath), mimeType, path.basename(assetPath));
      }
      res.sendFile(sendFilePath, sendFileOptions, error => {
        if (error) {
          // Request aborted errors are expected for live streams (browser cancels when new frame arrives)
          const isAborted =
            error.message === 'Request aborted' || (error as any).code === 'ECONNABORTED';

          if (isAborted) {
            // Only log aborted requests at verbose level since they're expected for live streams
            verboseLog(
              '🔄 [SessionAssetsRouter] Request aborted (likely new frame superseded this one):',
              JSON.stringify({ employeeId, sessionId, assetPath }, null, 2)
            );
          } else {
            // Log unexpected errors normally
            console.error(
              '❌ [SessionAssetsRouter] sendFile error:',
              error,
              JSON.stringify({ employeeId, sessionId, assetPath }, null, 2)
            );
          }

          if (!res.headersSent) {
            const status = typeof (error as any).status === 'number' ? (error as any).status : 500;
            res.status(status).json({ error: error.message || 'Failed to load asset' });
          }
        }
      });
    } catch (error) {
      console.error('❌ [SessionAssetsRouter] Failed to serve asset:', error);
      res.status(500).json({ error: 'Failed to load session asset' });
    }
  };

  baseRouter.registerRoutes([
    {
      path: '/read',
      method: 'POST',
      requireCSRF: false,
      executionScope: 'local-control',
      handler: async (req: Request, res: Response) => {
        if (config?.requireEncryptedRead &&
            (!getAuthenticatedRemoteChannel(req) || !(req as RemoteAccessRequest).authorizedAssetRead)) {
          return res.status(401).json({ error: 'Encrypted authorized asset request required' });
        }
        const body = req.body;
        if (!body || typeof body !== 'object' || Array.isArray(body) ||
            Object.keys(body).some(key => !['reference', 'employeeId', 'sessionId'].includes(key))) {
          return res.status(400).json({ error: 'Invalid asset request' });
        }
        try {
          const asset = (req as RemoteAccessRequest).authorizedAssetRead ?? parseSessionAssetReference(body.reference);
          if ((body.employeeId !== undefined &&
               (typeof body.employeeId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(body.employeeId))) ||
              (body.sessionId !== undefined && body.sessionId !== asset.sessionId) ||
              (body.employeeId !== undefined && asset.employeeId && body.employeeId !== asset.employeeId)) {
            return res.status(400).json({ error: 'Invalid asset scope' });
          }
          req.params = { employeeId: asset.employeeId || body.employeeId, sessionId: asset.sessionId, assetPath: asset.assetPath.map(encodeURIComponent) } as unknown as Request['params'];
          Object.defineProperty(req, 'query', { value: asset.query, configurable: true });
          return await serveAssetHandler(req, res);
        } catch {
          return res.status(400).json({ error: 'Invalid asset reference' });
        }
      },
    },
    {
      path: '/sessions/:sessionId/*assetPath',
      method: 'GET',
      handler: async (_req, res) => { res.status(410).json({ error: 'asset_url_retired' }); },
      requireCSRF: false,
      executionScope: 'local-control',
    },
    {
      path: '/:employeeId/:sessionId/*assetPath',
      method: 'GET',
      handler: async (_req, res) => { res.status(410).json({ error: 'asset_url_retired' }); },
      requireCSRF: false,
      executionScope: 'local-control',
    },
  ]);

  return baseRouter.getRouter();
}
