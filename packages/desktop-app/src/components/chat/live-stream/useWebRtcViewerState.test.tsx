/** @jest-environment jsdom */
import { useEffect } from 'react';

import { act, render } from '@testing-library/react';

import {
  WEBRTC_HIDDEN_IDLE_TIMEOUT_MS,
  WEBRTC_VIEWER_ACTIVITY_EVENT,
  useWebRtcViewerState,
} from './useWebRtcViewerState';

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

describe('useWebRtcViewerState stream state', () => {
  let controls: ViewerStateControls | null = null;

  beforeEach(() => {
    controls = null;
  });

  it('preserves the remote stream when reconnect temporarily marks WebRTC disconnected', () => {
    const stream = createFakeMediaStream();
    render(
      <ViewerStateHarness
        onReady={nextControls => {
          controls = nextControls;
        }}
      />
    );

    act(() => {
      controls?.setWebRtcRemoteStream(stream);
    });
    expect(controls?.webRtcRemoteStream).toBe(stream);

    act(() => {
      controls?.setWebRtcConnected(true);
    });
    expect(controls?.webRtcRemoteStream).toBe(stream);

    act(() => {
      controls?.setWebRtcConnected(false);
    });
    expect(controls?.webRtcRemoteStream).toBe(stream);

    act(() => {
      controls?.setWebRtcRemoteStream(null);
    });
    expect(controls?.webRtcRemoteStream).toBeNull();
  });
});

describe('useWebRtcViewerState visibility lifecycle', () => {
  let controls: ViewerStateControls | null = null;
  let visibilityState: DocumentVisibilityState;
  let originalVisibilityDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    controls = null;
    visibilityState = 'visible';
    originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibilityState,
    });
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    if (originalVisibilityDescriptor) {
      Object.defineProperty(document, 'visibilityState', originalVisibilityDescriptor);
    } else {
      Reflect.deleteProperty(document, 'visibilityState');
    }
  });

  const renderHarness = () => {
    render(
      <ViewerStateHarness
        onReady={nextControls => {
          controls = nextControls;
        }}
      />
    );
  };

  it('keeps a hidden viewer alive until its idle lease expires', () => {
    renderHarness();

    act(() => {
      visibilityState = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(controls?.webRtcClientActive).toBe(true);

    act(() => {
      jest.advanceTimersByTime(WEBRTC_HIDDEN_IDLE_TIMEOUT_MS - 1);
    });
    expect(controls?.webRtcClientActive).toBe(true);

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(controls?.webRtcClientActive).toBe(false);
  });

  it('renews the hidden idle lease when background automation is active', () => {
    renderHarness();

    act(() => {
      visibilityState = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      jest.advanceTimersByTime(WEBRTC_HIDDEN_IDLE_TIMEOUT_MS - 1);
      window.dispatchEvent(new Event(WEBRTC_VIEWER_ACTIVITY_EVENT));
      jest.advanceTimersByTime(WEBRTC_HIDDEN_IDLE_TIMEOUT_MS - 1);
    });

    expect(controls?.webRtcClientActive).toBe(true);

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(controls?.webRtcClientActive).toBe(false);
  });

  it('reactivates the viewer when the tab becomes visible again', () => {
    renderHarness();

    act(() => {
      visibilityState = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      visibilityState = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(controls?.webRtcClientActive).toBe(true);
  });

  it('releases immediately for a true document unload', () => {
    renderHarness();

    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    });

    expect(controls?.webRtcClientActive).toBe(false);
  });
});
