import * as fs from 'fs';
import { fileURLToPath } from 'url';

import { FileStorageManager } from '../../../core/file-storage-manager';

const SIZE_THRESHOLD_MB = 4;
const SIZE_THRESHOLD_BYTES = SIZE_THRESHOLD_MB * 1024 * 1024;

export const resolveDesktopMediaLocalPath = (
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string,
  media: Record<string, unknown> | null | undefined
): string | null => {
  if (!media || typeof media !== 'object') {
    return null;
  }

  const metadata =
    media.metadata && typeof media.metadata === 'object'
      ? (media.metadata as Record<string, unknown>)
      : null;

  const localPath = metadata && typeof metadata.localPath === 'string' ? metadata.localPath : null;
  if (localPath && fs.existsSync(localPath)) {
    return localPath;
  }

  const candidatePaths: (string | undefined)[] = [];

  if (typeof media.path === 'string') {
    candidatePaths.push(media.path);
  }
  if (metadata && typeof metadata.sessionAssetUri === 'string') {
    candidatePaths.push(metadata.sessionAssetUri as string);
  }

  for (const candidate of candidatePaths) {
    if (!candidate) {
      continue;
    }
    if (candidate.startsWith('file://')) {
      try {
        const hostPath = fileURLToPath(candidate);
        if (fs.existsSync(hostPath)) {
          return hostPath;
        }
      } catch {
        // ignore conversion errors
      }
      continue;
    }

    if (candidate.startsWith('aglit-session://')) {
      const relative = candidate.replace('aglit-session://', '');
      const segments = relative.split('/').filter(Boolean);
      const fullPath = storageManager.getFullFilePath(segments, { ensureParent: false });
      if (fs.existsSync(fullPath)) {
        return fullPath;
      }
      continue;
    }
  }

  const fallbackPath = storageManager.getFullFilePath(
    ['agents', agentId, 'sessions', sessionId, 'recordings', 'desktop-last-frame.png'],
    { ensureParent: false }
  );
  return fs.existsSync(fallbackPath) ? fallbackPath : null;
};

export const extractAppNameFromTool = (toolEventData: any): string | null => {
  if (!toolEventData) {
    return null;
  }

  const metadata =
    toolEventData.metadata && typeof toolEventData.metadata === 'object'
      ? (toolEventData.metadata as Record<string, unknown>)
      : null;
  if (metadata) {
    const metaBundle =
      typeof metadata.desktopAppleBundleId === 'string'
        ? metadata.desktopAppleBundleId
        : typeof metadata.appBundleId === 'string'
          ? metadata.appBundleId
          : typeof metadata.bundleId === 'string'
            ? metadata.bundleId
            : null;
    if (metaBundle && typeof metaBundle === 'string' && metaBundle.trim().length > 0) {
      return metaBundle.trim();
    }
  }

  if (typeof toolEventData.desktopAppleBundleId === 'string') {
    const direct = toolEventData.desktopAppleBundleId.trim();
    if (direct.length > 0) {
      return direct;
    }
  }

  if (typeof toolEventData.appBundleId === 'string') {
    const direct = toolEventData.appBundleId.trim();
    if (direct.length > 0) {
      return direct;
    }
  }

  if (typeof toolEventData.bundleId === 'string') {
    const direct = toolEventData.bundleId.trim();
    if (direct.length > 0) {
      return direct;
    }
  }

  const args =
    toolEventData.arguments && typeof toolEventData.arguments === 'object'
      ? (toolEventData.arguments as Record<string, unknown>)
      : null;
  if (args) {
    const argBundle =
      typeof args.bundleId === 'string'
        ? args.bundleId
        : typeof args.appBundleId === 'string'
          ? args.appBundleId
          : null;
    if (argBundle && argBundle.trim().length > 0) {
      return argBundle.trim();
    }
  }

  return null;
};

/**
 * Compresses large base64-encoded frames to prevent SSE JSON fragmentation.
 * Converts images >4MB to WebP format at quality 100 (lossless compression).
 *
 * @param frameData - Base64-encoded image data
 * @param format - Current image format (jpeg, png, etc.)
 * @returns Object with compressed frameData and updated format
 */
export const compressFrameIfNeeded = async (
  frameData: string,
  format: string
): Promise<{ frameData: string; format: string }> => {
  if (!frameData || typeof frameData !== 'string' || frameData.length === 0) {
    return { frameData, format };
  }

  // Calculate approximate buffer size from base64 string
  // Base64 encoding increases size by ~33%, so we divide by 0.75 to get original size
  const estimatedBytes = (frameData.length * 3) / 4;

  if (estimatedBytes <= SIZE_THRESHOLD_BYTES) {
    // Frame is small enough, no compression needed
    return { frameData, format };
  }

  try {
    const sharp = require('sharp');

    // Decode base64 to buffer
    const buffer = Buffer.from(frameData, 'base64');
    const sizeMB = (buffer.length / 1024 / 1024).toFixed(2);

    console.log(`🔄 [StreamCompression] Converting large frame (${sizeMB}MB) to WebP`);

    // Convert to WebP with quality 100 (lossless)
    const compressedBuffer = await sharp(buffer)
      .webp({ quality: 100 })
      .toBuffer();

    const compressedSizeMB = (compressedBuffer.length / 1024 / 1024).toFixed(2);
    console.log(`✅ [StreamCompression] Compressed to ${compressedSizeMB}MB`);

    return {
      frameData: compressedBuffer.toString('base64'),
      format: 'webp',
    };
  } catch (error) {
    console.warn('⚠️ [StreamCompression] WebP conversion failed, using original:', error);
    return { frameData, format };
  }
};
