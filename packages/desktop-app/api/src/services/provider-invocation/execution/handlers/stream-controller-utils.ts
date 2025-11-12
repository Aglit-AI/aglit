import * as fs from 'fs';
import { fileURLToPath } from 'url';

import { FileStorageManager } from '../../../core/file-storage-manager';

// Compression threshold - compress frames larger than this
const SIZE_THRESHOLD_KB = 200;
const SIZE_THRESHOLD_BYTES = SIZE_THRESHOLD_KB * 1024;

// Chunk size for SSE messages - split frames larger than this into chunks
const SSE_CHUNK_SIZE_KB = 64;
const SSE_CHUNK_SIZE_BYTES = SSE_CHUNK_SIZE_KB * 1024;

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
    const sizeKB = (buffer.length / 1024).toFixed(1);

    console.log(`🔄 [StreamCompression] Converting large frame (${sizeKB}KB) to WebP`);

    // Try quality 70 first
    let compressedBuffer = await sharp(buffer)
      .webp({ quality: 70 })
      .toBuffer();

    let compressedSizeKB = (compressedBuffer.length / 1024).toFixed(1);

    // If still too large (>100KB), try lower quality
    const maxOutputSizeBytes = 100 * 1024; // 100KB binary
    if (compressedBuffer.length > maxOutputSizeBytes) {
      console.log(`⚠️ [StreamCompression] First pass too large (${compressedSizeKB}KB), trying quality 40`);
      compressedBuffer = await sharp(buffer)
        .webp({ quality: 40 })
        .toBuffer();
      compressedSizeKB = (compressedBuffer.length / 1024).toFixed(1);
    }

    // Note: If still too large after compression, chunking will handle it
    // We don't skip frames anymore - chunking prevents SSE truncation
    console.log(`✅ [StreamCompression] Compressed to ${compressedSizeKB}KB`);

    return {
      frameData: compressedBuffer.toString('base64'),
      format: 'webp',
    };
  } catch (error) {
    console.warn('⚠️ [StreamCompression] WebP conversion failed, using original:', error);
    return { frameData, format };
  }
};

/**
 * Generate unique frame ID for chunking
 */
let frameIdCounter = 0;
export const generateFrameId = (): string => {
  return `frame_${Date.now()}_${++frameIdCounter}`;
};

/**
 * Chunk frame data into smaller pieces for SSE transmission
 */
export interface FrameChunk {
  frameId: string;
  chunkIndex: number;
  totalChunks: number;
  data: string;
}

export const chunkFrameData = (
  frameData: string,
  frameId: string
): FrameChunk[] => {
  const chunks: FrameChunk[] = [];
  const totalChunks = Math.ceil(frameData.length / SSE_CHUNK_SIZE_BYTES);

  for (let i = 0; i < totalChunks; i++) {
    const start = i * SSE_CHUNK_SIZE_BYTES;
    const end = Math.min(start + SSE_CHUNK_SIZE_BYTES, frameData.length);
    const chunkData = frameData.substring(start, end);

    chunks.push({
      frameId,
      chunkIndex: i,
      totalChunks,
      data: chunkData,
    });
  }

  return chunks;
};

/**
 * Check if frame needs chunking
 */
export const needsChunking = (frameData: string): boolean => {
  return frameData.length > SSE_CHUNK_SIZE_BYTES;
};
