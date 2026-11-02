import { WELL_KNOWN_APP_IDS, type LiveStream } from '@aglit-ai/types';

import {
  buildPreservedWebRtcFrameKey,
  readPreservedWebRtcFrame,
} from './webRtcPreservedFrameCache';

export const isDesktopLiveStream = (stream: LiveStream | null | undefined): stream is LiveStream =>
  Boolean(stream && stream.appId === WELL_KNOWN_APP_IDS.DESKTOP);

export const hasVisualFramePreview = (
  stream: LiveStream | null | undefined
): stream is LiveStream =>
  Boolean(
    stream &&
    Array.isArray(stream.frames) &&
    stream.frames.some(
      frame =>
        frame &&
        typeof frame === 'object' &&
        'type' in frame &&
        (frame as { type?: unknown }).type === 'visual'
    )
  );

export const isRunningLiveStream = (stream: LiveStream | null | undefined): stream is LiveStream =>
  Boolean(stream && stream.status === 'running');

export const isRunningDesktopLiveStream = (
  stream: LiveStream | null | undefined
): stream is LiveStream => isDesktopLiveStream(stream) && isRunningLiveStream(stream);

export const hasPreservedWebRtcContinuityFrame = (
  stream: LiveStream | null | undefined
): stream is LiveStream =>
  Boolean(
    stream &&
    readPreservedWebRtcFrame(buildPreservedWebRtcFrameKey(stream.sessionId, stream.streamId))
  );

export const canRenderInLiveStreamSurface = (
  stream: LiveStream | null | undefined
): stream is LiveStream =>
  Boolean(
    stream &&
    (!isDesktopLiveStream(stream) ||
      isRunningLiveStream(stream) ||
      hasVisualFramePreview(stream) ||
      hasPreservedWebRtcContinuityFrame(stream))
  );

export const canRenderDesktopFramePreview = (
  stream: LiveStream | null | undefined
): stream is LiveStream =>
  isDesktopLiveStream(stream) &&
  (isRunningLiveStream(stream) ||
    hasVisualFramePreview(stream) ||
    hasPreservedWebRtcContinuityFrame(stream));
