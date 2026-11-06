import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

import { PathManager } from '../../utils/path-manager';
import {
  cropProofImage,
  isEffectivelyBlackProofImage,
  type NormalizedProofBoundingBox,
} from './proof-image-quality';
import { ensureFileProofImage } from './first-party-providers/terminal/terminal-proof-image-service';
import { captureFileTextProofImage } from '../agent/approval-notification-preview';
import { isTextProofPath } from '../agent/file-text-preview-policy';

export type ProofMediaKind = 'image' | 'video' | 'audio' | 'file';

export type ResolvedProofMedia = {
  assetUri: string;
  assetPath: string;
  mimeType: string;
  kind: ProofMediaKind;
  thumbnailAssetUri?: string;
  thumbnailPath?: string;
};

type ScopedAsset = {
  scope: string;
  sessionId: string;
  sessionPath: string;
  localPath: string;
  assetUri: string;
};

// Source files can be shared as deliverables, but reading code is not evidence that
// an estimate is correct or that a feature works. Keep them out of the proof path.
const SOURCE_CODE_EXTENSIONS = new Set([
  '.c',
  '.cc',
  '.cpp',
  '.cs',
  '.go',
  '.h',
  '.hpp',
  '.java',
  '.js',
  '.jsx',
  '.kt',
  '.mjs',
  '.cjs',
  '.php',
  '.py',
  '.rb',
  '.rs',
  '.sh',
  '.swift',
  '.ts',
  '.tsx',
]);

const MIME_BY_EXTENSION: Record<string, string> = {
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.m4a': 'audio/mp4',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.ogv': 'video/ogg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
};

const decodeSegment = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const encodePath = (value: string): string =>
  value
    .split(path.sep)
    .filter(Boolean)
    .map(segment => encodeURIComponent(segment))
    .join('/');

const inferMimeType = (localPath: string, requestedMimeType?: string): string => {
  const explicit = requestedMimeType?.trim().toLowerCase();
  if (explicit) return explicit;
  return MIME_BY_EXTENSION[path.extname(localPath).toLowerCase()] ?? 'application/octet-stream';
};

const mediaKindForMimeType = (mimeType: string): ProofMediaKind => {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  return 'file';
};

const resolveScopedAsset = (options: {
  assetUri: string;
  employeeId: string;
  sessionId: string;
  agentSessionPath: string;
  allowLegacySharedStorageFallback?: boolean;
}): ScopedAsset | null => {
  const withoutFragment = options.assetUri.trim().split('#', 1)[0] ?? '';
  const withoutQuery = withoutFragment.split('?', 1)[0] ?? withoutFragment;
  const match = withoutQuery.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
  if (!match) return null;

  const requestedScope = decodeSegment(match[1]);
  const scope = requestedScope;
  const assetSessionId = decodeSegment(match[2]);
  const restSegments = match[3].split('/').filter(Boolean).map(decodeSegment);
  if (
    assetSessionId !== options.sessionId ||
    (scope !== options.employeeId && scope !== 'sessions') ||
    restSegments.length === 0 ||
    restSegments.some(segment => segment === '.' || segment === '..' || segment.includes(path.sep))
  ) {
    return null;
  }

  const sharedSessionPath = path.join(PathManager.getUserDataPath(), 'sessions', options.sessionId);
  let sessionPath = scope === 'sessions' ? sharedSessionPath : options.agentSessionPath;
  let resolvedSessionPath = path.resolve(sessionPath);
  let localPath = path.resolve(resolvedSessionPath, ...restSegments);
  // Older producers emitted the agent-scoped URI even when the asset was saved
  // in the shared session directory. Keep those proof links working while all
  // new results use the canonical scope that matches the file on disk.
  if (
    options.allowLegacySharedStorageFallback !== false &&
    scope === options.employeeId &&
    (resolvedSessionPath === path.resolve(sharedSessionPath) || !fs.existsSync(localPath))
  ) {
    const sharedLocalPath = path.resolve(sharedSessionPath, ...restSegments);
    if (fs.existsSync(sharedLocalPath)) {
      sessionPath = sharedSessionPath;
      resolvedSessionPath = path.resolve(sessionPath);
      localPath = sharedLocalPath;
    }
  }
  if (
    !localPath.startsWith(`${resolvedSessionPath}${path.sep}`) ||
    !fs.existsSync(localPath) ||
    !fs.statSync(localPath).isFile()
  ) {
    return null;
  }

  return {
    scope,
    sessionId: assetSessionId,
    sessionPath: resolvedSessionPath,
    localPath,
    // Keep the URI namespace supplied by the producer even when a legacy asset is physically
    // resolved from shared session storage. Agent/session scope is part of the authenticated
    // asset contract; rewriting it to /session-assets/sessions/... breaks remote proof delivery.
    assetUri: `/session-assets/${encodeURIComponent(requestedScope)}/${encodeURIComponent(assetSessionId)}/${encodePath(restSegments.join(path.sep))}`,
  };
};

const scopedUriForLocalPath = (asset: ScopedAsset, localPath: string): string | null => {
  const resolvedPath = path.resolve(localPath);
  if (!resolvedPath.startsWith(`${asset.sessionPath}${path.sep}`)) return null;
  const relativePath = path.relative(asset.sessionPath, resolvedPath);
  if (!relativePath || relativePath.startsWith('..')) return null;
  return `/session-assets/${encodeURIComponent(asset.scope)}/${encodeURIComponent(asset.sessionId)}/${encodePath(relativePath)}`;
};

/** Resolve an existing image using the same session boundary as proof media. */
export const resolveSessionImageAsset = (options: {
  assetUri: string;
  employeeId: string;
  sessionId: string;
  agentSessionPath: string;
}): { assetUri: string; assetPath: string } | null => {
  const source = resolveScopedAsset(options);
  if (
    !source ||
    !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(inferMimeType(source.localPath))
  ) return null;
  // A symlink inside a session must not turn a cover into an arbitrary file read.
  const sessionRoot = fs.realpathSync(source.sessionPath);
  const assetPath = fs.realpathSync(source.localPath);
  if (!assetPath.startsWith(`${sessionRoot}${path.sep}`)) return null;
  return { assetUri: source.assetUri, assetPath };
};

export const resolveProofMedia = async (options: {
  employeeId: string;
  sessionId: string;
  agentSessionPath: string;
  assetUri: string;
  mimeType?: string;
  thumbnailAssetUri?: string;
  boundingBox?: NormalizedProofBoundingBox;
  allowLegacySharedStorageFallback?: boolean;
}): Promise<{ proof?: ResolvedProofMedia; error?: string }> => {
  const source = resolveScopedAsset({
    assetUri: options.assetUri,
    employeeId: options.employeeId,
    sessionId: options.sessionId,
    agentSessionPath: options.agentSessionPath,
    allowLegacySharedStorageFallback: options.allowLegacySharedStorageFallback,
  });
  if (!source) {
    return { error: 'The proof asset is missing or outside this agent session.' };
  }
  if (SOURCE_CODE_EXTENSIONS.has(path.extname(source.localPath).toLowerCase())) {
    return {
      error:
        'A source code file does not demonstrate the outcome. Attach it as a deliverable instead; use an inspected product image or video for feature proof, or omit proof for an estimate.',
    };
  }

  const mimeType = inferMimeType(source.localPath, options.mimeType);
  const kind = mediaKindForMimeType(mimeType);
  let thumbnail: ScopedAsset | null = null;

  if (options.thumbnailAssetUri) {
    thumbnail = resolveScopedAsset({
      assetUri: options.thumbnailAssetUri,
      employeeId: options.employeeId,
      sessionId: options.sessionId,
      agentSessionPath: options.agentSessionPath,
      allowLegacySharedStorageFallback: options.allowLegacySharedStorageFallback,
    });
    if (!thumbnail || mediaKindForMimeType(inferMimeType(thumbnail.localPath)) !== 'image') {
      return { error: 'proof.thumbnailAssetUri must be a valid image in this agent session.' };
    }
  } else if (kind === 'image') {
    thumbnail = source;
  } else {
    let generatedThumbnailUri: string | undefined;
    const isTextFile = kind === 'file' && isTextProofPath(source.localPath);
    if (isTextFile) {
      const stats = await fs.promises.stat(source.localPath);
      if (stats.size <= 256 * 1024) {
        const fileName = `file-preview-${createHash('sha256').update(`${source.assetUri}:${stats.mtimeMs}`).digest('hex').slice(0, 16)}.png`;
        const outputPath = path.join(source.sessionPath, 'proofs', fileName);
        if (
          await captureFileTextProofImage({
            sourcePath: source.localPath,
            outputPath,
            displayPath: path.basename(source.localPath),
          })
        ) {
          generatedThumbnailUri = `/session-assets/${encodeURIComponent(source.scope)}/${encodeURIComponent(source.sessionId)}/proofs/${encodeURIComponent(fileName)}`;
        }
      }
      if (!generatedThumbnailUri) {
        return { error: 'The Files text preview could not be captured for this proof asset.' };
      }
    }
    if (!isTextFile) {
      generatedThumbnailUri = await ensureFileProofImage({
        sessionPath: source.sessionPath,
        employeeId: options.employeeId,
        sessionId: options.sessionId,
        sourcePath: source.assetUri,
      });
    }
    if (generatedThumbnailUri) {
      if (source.scope !== 'sessions') {
        generatedThumbnailUri = generatedThumbnailUri.replace(
          /^\/session-assets\/sessions\//,
          `/session-assets/${encodeURIComponent(source.scope)}/`
        );
      }
      thumbnail = resolveScopedAsset({
        assetUri: generatedThumbnailUri,
        employeeId: options.employeeId,
        sessionId: options.sessionId,
        agentSessionPath: options.agentSessionPath,
        allowLegacySharedStorageFallback: options.allowLegacySharedStorageFallback,
      });
    }
  }

  if (!thumbnail) {
    // Preserve the real attachment without inventing visual evidence for opaque files/audio.
    if (
      (kind === 'audio' || (kind === 'file' && !isTextProofPath(source.localPath))) &&
      !options.boundingBox
    ) {
      return { proof: { assetUri: source.assetUri, assetPath: source.localPath, mimeType, kind } };
    }
    return { error: 'A notification thumbnail could not be generated for the proof asset.' };
  }

  try {
    if (await isEffectivelyBlackProofImage(thumbnail.localPath)) {
      return { error: 'The proof thumbnail is effectively black.' };
    }
  } catch (error) {
    return {
      error: `Failed to inspect the proof thumbnail: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  let thumbnailPath = thumbnail.localPath;
  let thumbnailAssetUri = thumbnail.assetUri;
  if (options.boundingBox) {
    try {
      thumbnailPath = await cropProofImage({
        sourcePath: thumbnail.localPath,
        sessionPath: thumbnail.sessionPath,
        boundingBox: options.boundingBox,
      });
      thumbnailAssetUri = scopedUriForLocalPath(thumbnail, thumbnailPath) ?? '';
      if (!thumbnailAssetUri) {
        return { error: 'Failed to create a session-scoped proof thumbnail crop.' };
      }
    } catch (error) {
      return {
        error: `Failed to crop the proof thumbnail: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  return {
    proof: {
      assetUri: source.assetUri,
      assetPath: source.localPath,
      mimeType,
      kind,
      thumbnailAssetUri,
      thumbnailPath,
    },
  };
};
