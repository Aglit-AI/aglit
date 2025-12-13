// Chunk size for SSE messages - split frames larger than this into chunks
const SSE_CHUNK_SIZE_KB = 64;
const SSE_CHUNK_SIZE_BYTES = SSE_CHUNK_SIZE_KB * 1024;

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
          : typeof metadata.appId === 'string'
            ? metadata.appId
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

  if (typeof toolEventData.appId === 'string') {
    const direct = toolEventData.appId.trim();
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
      typeof args.appId === 'string'
        ? args.appId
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
 * Pass-through function for frame data - no compression or resizing.
 * Frames are sent as-is to preserve quality.
 *
 * @param frameData - Base64-encoded image data
 * @param format - Current image format (jpeg, png, etc.)
 * @returns Object with original frameData and format unchanged
 */
export const compressFrameIfNeeded = async (
  frameData: string,
  format: string
): Promise<{ frameData: string; format: string }> => {
  // No compression or resizing - return original data as-is
  return { frameData, format };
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

export const chunkFrameData = (frameData: string, frameId: string): FrameChunk[] => {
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
