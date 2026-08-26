import {
  claimWebRtcViewerForStream,
  isWebRtcStreamSurfaceInteractive,
  releaseWebRtcViewerForStream,
  subscribeWebRtcViewerAvailability,
} from './webRtcLiveStreamState';

describe('WebRTC stream surface interaction', () => {
  it('enables a preview after its player enters native fullscreen', () => {
    expect(isWebRtcStreamSurfaceInteractive({ isNativeFullscreen: false, isPreview: true })).toBe(
      false
    );
    expect(isWebRtcStreamSurfaceInteractive({ isNativeFullscreen: true, isPreview: true })).toBe(
      true
    );
  });

  it('keeps a full stream interactive outside native fullscreen', () => {
    expect(isWebRtcStreamSurfaceInteractive({ isNativeFullscreen: false, isPreview: false })).toBe(
      true
    );
  });
});

describe('WebRTC viewer ownership', () => {
  it('hands ownership to a waiting viewer when the current surface unmounts', () => {
    const streamKey = 'handoff-session:display-1';
    const minimizedOwner = Symbol('minimized viewer');
    const fullscreenOwner = Symbol('fullscreen viewer');
    let fullscreenClaimed = false;

    expect(claimWebRtcViewerForStream(streamKey, minimizedOwner)).toBe(true);
    const unsubscribe = subscribeWebRtcViewerAvailability(streamKey, () => {
      fullscreenClaimed = claimWebRtcViewerForStream(streamKey, fullscreenOwner);
    });
    expect(claimWebRtcViewerForStream(streamKey, fullscreenOwner)).toBe(false);

    releaseWebRtcViewerForStream(streamKey, minimizedOwner);

    expect(fullscreenClaimed).toBe(true);
    expect(claimWebRtcViewerForStream(streamKey, Symbol('third viewer'))).toBe(false);
    unsubscribe();
    releaseWebRtcViewerForStream(streamKey, fullscreenOwner);
  });

  it('does not wake a waiting viewer when a non-owner releases', () => {
    const streamKey = 'non-owner-release:display-1';
    const currentOwner = Symbol('current viewer');
    const waitingOwner = Symbol('waiting viewer');
    const listener = jest.fn(() => claimWebRtcViewerForStream(streamKey, waitingOwner));

    expect(claimWebRtcViewerForStream(streamKey, currentOwner)).toBe(true);
    const unsubscribe = subscribeWebRtcViewerAvailability(streamKey, listener);
    releaseWebRtcViewerForStream(streamKey, Symbol('not the owner'));

    expect(listener).not.toHaveBeenCalled();
    expect(claimWebRtcViewerForStream(streamKey, waitingOwner)).toBe(false);
    unsubscribe();
    releaseWebRtcViewerForStream(streamKey, currentOwner);
  });
});
