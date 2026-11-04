export type PreservedWebRtcFrame = {
  dataUrl: string;
  width: number;
  height: number;
};

const MAX_PRESERVED_WEBRTC_FRAMES = 8;
const preservedFrames = new Map<string, PreservedWebRtcFrame>();

export const buildPreservedWebRtcFrameKey = (
  sessionId: string | null | undefined,
  streamId: string | null | undefined
): string | null => {
  const session = typeof sessionId === 'string' ? sessionId.trim() : '';
  const stream = typeof streamId === 'string' ? streamId.trim() : '';
  if (!session || !stream) {
    return null;
  }
  return `${session}:${stream}`;
};

const isUsablePreservedFrame = (
  frame: PreservedWebRtcFrame | null | undefined
): frame is PreservedWebRtcFrame =>
  Boolean(
    frame &&
      typeof frame.dataUrl === 'string' &&
      frame.dataUrl.startsWith('data:image/') &&
      Number.isFinite(frame.width) &&
      Number.isFinite(frame.height) &&
      frame.width > 0 &&
      frame.height > 0
  );

export const rememberPreservedWebRtcFrame = (
  key: string | null | undefined,
  frame: PreservedWebRtcFrame
): void => {
  if (!key || !isUsablePreservedFrame(frame)) {
    return;
  }
  preservedFrames.delete(key);
  preservedFrames.set(key, frame);
  while (preservedFrames.size > MAX_PRESERVED_WEBRTC_FRAMES) {
    const oldest = preservedFrames.keys().next().value;
    if (oldest == null) {
      break;
    }
    preservedFrames.delete(oldest);
  }
};

export const readPreservedWebRtcFrame = (
  key: string | null | undefined
): PreservedWebRtcFrame | null => {
  if (!key) {
    return null;
  }
  const cached = preservedFrames.get(key) ?? null;
  return isUsablePreservedFrame(cached) ? cached : null;
};

export const resetPreservedWebRtcFrameCacheForTests = (): void => {
  preservedFrames.clear();
};
