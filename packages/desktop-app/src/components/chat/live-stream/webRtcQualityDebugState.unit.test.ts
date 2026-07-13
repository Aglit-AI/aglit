import { publishWebRtcQualityDebugState } from './webRtcQualityDebugState';

describe('WebRTC quality audit state', () => {
  beforeEach(() => {
    delete (window as any).__aglitRemoteDesktopWebRtcDebugState;
    delete (window as any).__AGLIT_REMOTE_DESKTOP_WEBRTC_DEBUG__;
  });

  it('merges host and viewer samples without discarding signaling debug state', () => {
    (window as any).__aglitRemoteDesktopWebRtcDebugState = { viewerSteps: ['connected'] };
    publishWebRtcQualityDebugState('viewer', { decodedFps: 5.2, packetsLost: 0 });
    publishWebRtcQualityDebugState('host', { sentFps: 30, encodeMsPerFrame: 2.1 });

    expect((window as any).__aglitRemoteDesktopWebRtcDebugState).toEqual({
      viewerSteps: ['connected'],
      latestQuality: {
        viewer: { decodedFps: 5.2, packetsLost: 0 },
        host: { sentFps: 30, encodeMsPerFrame: 2.1 },
      },
    });
    expect((window as any).__AGLIT_REMOTE_DESKTOP_WEBRTC_DEBUG__).toBe(
      (window as any).__aglitRemoteDesktopWebRtcDebugState
    );
  });
});
