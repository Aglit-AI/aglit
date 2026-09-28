/** @jest-environment jsdom */
import { useEffect } from 'react';

import { act, render } from '@testing-library/react';

import { LiveStreamSurfaceActivity } from './liveStreamSurfaceActivity';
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
  let originalMobileState: unknown;

  beforeEach(() => {
    controls = null;
    visibilityState = 'visible';
    originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    originalMobileState = (window as any).__AGLIT_MOBILE_APP_STATE__;
    Reflect.deleteProperty(window, '__AGLIT_MOBILE_APP_STATE__');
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
    if (originalMobileState === undefined) {
      Reflect.deleteProperty(window, '__AGLIT_MOBILE_APP_STATE__');
    } else {
      (window as any).__AGLIT_MOBILE_APP_STATE__ = originalMobileState;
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

  it('does not start WebRTC for a viewer first mounted in a hidden tab', () => {
    visibilityState = 'hidden';
    renderHarness();

    expect(controls?.webRtcClientActive).toBe(false);

    act(() => {
      visibilityState = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(controls?.webRtcClientActive).toBe(true);
  });

  it('suspends a long-hidden browser viewer after the warm grace period', () => {
    renderHarness();

    act(() => {
      controls?.setWebRtcConnected(true);
    });

    act(() => {
      visibilityState = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      jest.advanceTimersByTime(29_999);
    });
    expect(controls?.webRtcClientActive).toBe(true);
    act(() => {
      jest.advanceTimersByTime(1);
    });

    expect(controls?.webRtcClientActive).toBe(false);
  });

  it('keeps a previously connected hidden viewer active through a transient disconnect', () => {
    renderHarness();

    act(() => {
      controls?.setWebRtcConnected(true);
    });

    act(() => {
      visibilityState = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      controls?.setWebRtcConnected(false);
    });

    expect(controls?.webRtcConnected).toBe(false);
    expect(controls?.webRtcClientActive).toBe(true);
  });

  it('keeps an unconnected browser viewer active while hidden so the same attempt can finish', () => {
    renderHarness();

    act(() => {
      visibilityState = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(controls?.webRtcConnected).toBe(false);
    expect(controls?.webRtcClientActive).toBe(true);
  });

  it('honors an explicit automation activity lease in a hidden tab', () => {
    renderHarness();
    act(() => {
      visibilityState = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      jest.advanceTimersByTime(20_000);
      window.dispatchEvent(new Event('aglitBrowserAutomationActivity'));
      jest.advanceTimersByTime(20_000);
    });
    expect(controls?.webRtcClientActive).toBe(true);
  });

  it('suspends a hidden layout surface and resumes without remounting the chat', () => {
    const onReady = (next: ViewerStateControls) => {
      controls = next;
    };
    const { rerender } = render(
      <LiveStreamSurfaceActivity.Provider value={false}>
        <ViewerStateHarness onReady={onReady} />
      </LiveStreamSurfaceActivity.Provider>
    );
    act(() => jest.advanceTimersByTime(30_000));
    expect(controls?.webRtcClientActive).toBe(false);
    rerender(
      <LiveStreamSurfaceActivity.Provider value={true}>
        <ViewerStateHarness onReady={onReady} />
      </LiveStreamSurfaceActivity.Provider>
    );
    expect(controls?.webRtcClientActive).toBe(true);
  });

  it('keeps the native mobile viewer mounted while the app is backgrounded', () => {
    visibilityState = 'hidden';
    (window as any).__AGLIT_MOBILE_CLIENT__ = true;
    (window as any).__AGLIT_MOBILE_APP_STATE__ = 'active';
    renderHarness();

    act(() => {
      (window as any).__AGLIT_MOBILE_APP_STATE__ = 'background';
      window.dispatchEvent(new Event('aglitMobileAppStateChange'));
    });

    expect(controls?.webRtcClientActive).toBe(true);

    act(() => {
      (window as any).__AGLIT_MOBILE_APP_STATE__ = 'active';
      window.dispatchEvent(new Event('aglitMobileAppStateChange'));
    });

    expect(controls?.webRtcClientActive).toBe(true);
    delete (window as any).__AGLIT_MOBILE_CLIENT__;
  });

  it('does not release a native mobile viewer on pagehide during an app switch', () => {
    (window as any).__AGLIT_MOBILE_CLIENT__ = true;
    renderHarness();

    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    });

    expect(controls?.webRtcClientActive).toBe(true);
    delete (window as any).__AGLIT_MOBILE_CLIENT__;
  });

  it('reactivates the viewer when the tab becomes visible again', () => {
    renderHarness();

    act(() => {
      visibilityState = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      jest.advanceTimersByTime(30_000);
    });
    expect(controls?.webRtcClientActive).toBe(false);
    act(() => {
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
