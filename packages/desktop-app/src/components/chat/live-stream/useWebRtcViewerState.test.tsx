import { useEffect } from 'react';

import { act, render } from '@testing-library/react';

import { useWebRtcViewerState } from './useWebRtcViewerState';

type ViewerStateControls = ReturnType<typeof useWebRtcViewerState>;

const createFakeMediaStream = (): MediaStream =>
  ({
    getVideoTracks: () => [{ readyState: 'live' }],
  }) as unknown as MediaStream;

function ViewerStateHarness({ onReady }: { onReady: (controls: ViewerStateControls) => void }) {
  const controls = useWebRtcViewerState({
    sessionId: 'session_demo',
    streamId: 'stream_demo',
  });

  useEffect(() => {
    onReady(controls);
  }, [controls, onReady]);

  return <video ref={controls.webRtcVideoRef} data-testid="webrtc-video" />;
}

describe('useWebRtcViewerState video binding', () => {
  let controls: ViewerStateControls | null = null;
  let videoPlaySpy: jest.SpyInstance<Promise<void>, []>;

  beforeEach(() => {
    controls = null;
    videoPlaySpy = jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  });

  afterEach(() => {
    videoPlaySpy.mockRestore();
  });

  it('preserves the attached stream when reconnect temporarily marks WebRTC disconnected', () => {
    const stream = createFakeMediaStream();
    const { getByTestId } = render(
      <ViewerStateHarness
        onReady={nextControls => {
          controls = nextControls;
        }}
      />
    );
    const video = getByTestId('webrtc-video') as HTMLVideoElement;

    act(() => {
      controls?.setWebRtcRemoteStream(stream);
    });
    expect(video.srcObject).toBe(stream);

    act(() => {
      controls?.setWebRtcConnected(true);
    });
    expect(video.srcObject).toBe(stream);

    act(() => {
      controls?.setWebRtcConnected(false);
    });
    expect(video.srcObject).toBe(stream);

    act(() => {
      controls?.setWebRtcRemoteStream(null);
    });
    expect(video.srcObject).toBeNull();
  });
});
