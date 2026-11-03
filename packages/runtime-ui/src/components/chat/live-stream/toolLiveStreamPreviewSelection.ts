import type { LiveStream } from '@aglit-ai/types';

const getRenderableVisualFrameTimestamp = (stream: LiveStream): number => {
  const frames = Array.isArray(stream.frames) ? stream.frames : [];
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = frames[index];
    if (
      frame?.type === 'visual' &&
      'path' in frame &&
      typeof frame.path === 'string' &&
      frame.path.trim().length > 0
    ) {
      return typeof frame.timestamp === 'number' ? frame.timestamp : 0;
    }
  }
  return 0;
};

const getLastFrameTimestamp = (stream: LiveStream): number => {
  const frames = Array.isArray(stream.frames) ? stream.frames : [];
  const lastFrame = frames[frames.length - 1];
  return typeof lastFrame?.timestamp === 'number' ? lastFrame.timestamp : 0;
};

const compareNumbersDesc = (left: number, right: number): number => {
  if (left === right) {
    return 0;
  }
  return left > right ? -1 : 1;
};

const compareBooleansDesc = (left: boolean, right: boolean): number => {
  if (left === right) {
    return 0;
  }
  return left ? -1 : 1;
};

const compareStreamsForPreview = (left: LiveStream, right: LiveStream): number => {
  const leftHasRenderableVisualFrame = getRenderableVisualFrameTimestamp(left) > 0;
  const rightHasRenderableVisualFrame = getRenderableVisualFrameTimestamp(right) > 0;
  const byRenderableVisualFrame = compareBooleansDesc(
    leftHasRenderableVisualFrame,
    rightHasRenderableVisualFrame
  );
  if (byRenderableVisualFrame !== 0) {
    return byRenderableVisualFrame;
  }

  const byRunning = compareBooleansDesc(left.status === 'running', right.status === 'running');
  if (byRunning !== 0) {
    return byRunning;
  }

  const byRenderableVisualTimestamp = compareNumbersDesc(
    getRenderableVisualFrameTimestamp(left),
    getRenderableVisualFrameTimestamp(right)
  );
  if (byRenderableVisualTimestamp !== 0) {
    return byRenderableVisualTimestamp;
  }

  const byFrameTimestamp = compareNumbersDesc(
    getLastFrameTimestamp(left),
    getLastFrameTimestamp(right)
  );
  if (byFrameTimestamp !== 0) {
    return byFrameTimestamp;
  }

  const leftActivity = Math.max(
    typeof left.updatedAt === 'number' ? left.updatedAt : 0,
    typeof left.timestamp === 'number' ? left.timestamp : 0
  );
  const rightActivity = Math.max(
    typeof right.updatedAt === 'number' ? right.updatedAt : 0,
    typeof right.timestamp === 'number' ? right.timestamp : 0
  );
  return compareNumbersDesc(leftActivity, rightActivity);
};

export const selectBestToolLiveStreamPreviewStream = (
  streamsBySession: Record<string, Record<string, LiveStream> | undefined>,
  streamId: string,
  preferredSessionId?: string | null
): LiveStream | null => {
  const normalizedPreferredSessionId =
    typeof preferredSessionId === 'string' && preferredSessionId.trim().length > 0
      ? preferredSessionId.trim()
      : null;

  if (normalizedPreferredSessionId) {
    // Stream IDs (notably mobile-browser and display-1) repeat across chats.
    // Missing hydration in an explicit chat must not borrow another chat's pixels.
    return streamsBySession[normalizedPreferredSessionId]?.[streamId] ?? null;
  }

  let bestMatch: LiveStream | null = null;
  for (const sessionStreams of Object.values(streamsBySession)) {
    const candidate = sessionStreams?.[streamId];
    if (!candidate) {
      continue;
    }
    if (!bestMatch || compareStreamsForPreview(candidate, bestMatch) < 0) {
      bestMatch = candidate;
    }
  }

  return bestMatch;
};
