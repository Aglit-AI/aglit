import type { LiveStream } from '@aglit-ai/types';

import {
  canRenderDesktopFramePreview,
  canRenderInLiveStreamSurface,
} from './liveStreamSurfaceEligibility';
import {
  rememberPreservedWebRtcFrame,
  resetPreservedWebRtcFrameCacheForTests,
} from './webRtcPreservedFrameCache';

const endedDesktopStream = {
  sessionId: 'session-1',
  streamId: 'desktop-1',
  appId: 'desktop',
  appName: 'Desktop',
  type: 'desktop',
  status: 'ended',
  frames: [],
} as LiveStream;

describe('liveStreamSurfaceEligibility', () => {
  beforeEach(() => {
    resetPreservedWebRtcFrameCacheForTests();
  });

  it('keeps a desktop surface mounted from the last decoded frame during reconnect', () => {
    rememberPreservedWebRtcFrame('session-1:desktop-1', {
      dataUrl: 'data:image/jpeg;base64,lastframe',
      width: 1280,
      height: 800,
    });

    expect(canRenderInLiveStreamSurface(endedDesktopStream)).toBe(true);
    expect(canRenderDesktopFramePreview(endedDesktopStream)).toBe(true);
  });

  it('does not keep a stopped desktop surface mounted without a last frame or snapshot', () => {
    expect(canRenderInLiveStreamSurface(endedDesktopStream)).toBe(false);
    expect(canRenderDesktopFramePreview(endedDesktopStream)).toBe(false);
  });
});
