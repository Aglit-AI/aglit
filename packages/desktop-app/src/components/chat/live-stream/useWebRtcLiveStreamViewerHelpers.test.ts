import { startFrameFallbackForStream } from './useWebRtcLiveStreamViewerHelpers';

describe('startFrameFallbackForStream', () => {
  it('enables frame fallback when fallback is allowed', async () => {
    const setFallbackToFrames = jest.fn();
    const setWebRtcUnavailableMessage = jest.fn();

    await startFrameFallbackForStream({
      allowFrameFallback: true,
      setFallbackToFrames,
      setWebRtcUnavailableMessage,
      streamType: 'browser',
    });

    expect(setFallbackToFrames).toHaveBeenCalledWith(true);
    expect(setWebRtcUnavailableMessage).toHaveBeenCalledWith(
      'Live connection interrupted. Showing the latest captured frame while reconnecting.'
    );
  });

  it('reports the stream as unavailable when fallback is not allowed', async () => {
    const setFallbackToFrames = jest.fn();
    const setWebRtcUnavailableMessage = jest.fn();

    await startFrameFallbackForStream({
      allowFrameFallback: false,
      setFallbackToFrames,
      setWebRtcUnavailableMessage,
      streamType: 'browser',
    });

    expect(setFallbackToFrames).toHaveBeenCalledWith(false);
    expect(setWebRtcUnavailableMessage).toHaveBeenCalledWith(
      'Live stream unavailable. The app, browser tab, or window is no longer active.'
    );
  });
});
