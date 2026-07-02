import { shouldTerminateWebRtcSessionOnStop } from './webRtcLiveStreamViewerStopPolicy';

describe('shouldTerminateWebRtcSessionOnStop', () => {
  const originalWindow = global.window;

  afterEach(() => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: originalWindow,
    });
  });

  it('keeps route unmounts non-terminating for web clients', () => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: { __AGLIT_MOBILE_CLIENT__: false },
    });

    expect(shouldTerminateWebRtcSessionOnStop('viewer-unmount', undefined)).toBe(false);
    expect(shouldTerminateWebRtcSessionOnStop('poll-failure', undefined)).toBe(true);
  });

  it('keeps soft retries non-terminating for web clients', () => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: { __AGLIT_MOBILE_CLIENT__: false },
    });

    expect(shouldTerminateWebRtcSessionOnStop('soft-retry-startup', undefined)).toBe(false);
  });

  it('keeps mobile soft retries non-terminating', () => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: { __AGLIT_MOBILE_CLIENT__: true },
    });

    expect(shouldTerminateWebRtcSessionOnStop('soft-retry-startup', undefined)).toBe(false);
  });

  it('honors explicit termination overrides', () => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: { __AGLIT_MOBILE_CLIENT__: false },
    });

    expect(shouldTerminateWebRtcSessionOnStop('unspecified', true)).toBe(true);
    expect(shouldTerminateWebRtcSessionOnStop('viewer-unmount', false)).toBe(false);
  });

  it('keeps viewer lifecycle stops non-terminating and hard failures terminating', () => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: { __AGLIT_MOBILE_CLIENT__: false },
    });

    expect(shouldTerminateWebRtcSessionOnStop('viewer-unmount', undefined)).toBe(false);
    expect(shouldTerminateWebRtcSessionOnStop('viewer-inactive', undefined)).toBe(false);
    expect(shouldTerminateWebRtcSessionOnStop('viewer-target-changed', undefined)).toBe(false);
    expect(shouldTerminateWebRtcSessionOnStop('viewer-target-cleared', undefined)).toBe(false);
    expect(shouldTerminateWebRtcSessionOnStop('poll-failure', undefined)).toBe(true);
  });

  it('terminates stale desktop media recovery sessions so dead tracks do not linger', () => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: { __AGLIT_MOBILE_CLIENT__: false },
    });

    expect(
      shouldTerminateWebRtcSessionOnStop('media-progress-stalled:flat-playback-time', undefined)
    ).toBe(true);
    expect(shouldTerminateWebRtcSessionOnStop('active-reconnect-stale-connecting', undefined)).toBe(
      true
    );
  });
});
