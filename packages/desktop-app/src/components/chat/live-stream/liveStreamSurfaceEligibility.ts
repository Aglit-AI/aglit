import { WELL_KNOWN_APP_IDS, type LiveStream } from '@aglit-ai/types';

export const isDesktopLiveStream = (stream: LiveStream | null | undefined): stream is LiveStream =>
  Boolean(stream && stream.appId === WELL_KNOWN_APP_IDS.DESKTOP);

export const isRunningLiveStream = (
  stream: LiveStream | null | undefined
): stream is LiveStream => Boolean(stream && stream.status === 'running');

export const isRunningDesktopLiveStream = (
  stream: LiveStream | null | undefined
): stream is LiveStream => isDesktopLiveStream(stream) && isRunningLiveStream(stream);

export const canRenderInLiveStreamSurface = (
  stream: LiveStream | null | undefined
): stream is LiveStream => Boolean(stream && (!isDesktopLiveStream(stream) || isRunningLiveStream(stream)));

export const canRenderDesktopFramePreview = (
  stream: LiveStream | null | undefined
): stream is LiveStream => isRunningDesktopLiveStream(stream);
