import { shouldTerminateWebRtcSessionOnStop } from './webRtcLiveStreamViewerStopPolicy';

describe('shouldTerminateWebRtcSessionOnStop', () => {
  const originalWindow = global.window;

  afterEach(() => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: originalWindow,
    });
  });

  it('terminates hard-stop viewer sessions for web clients', () => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: { __AGLIT_MOBILE_CLIENT__: false },
    });

    expect(shouldTerminateWebRtcSessionOnStop('viewer-unmount', undefined)).toBe(true);
    expect(shouldTerminateWebRtcSessionOnStop('poll-failure', undefined)).toBe(true);
  });

  it('keeps soft retries non-terminating for web clients', () => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: { __AGLIT_MOBILE_CLIENT__: false },
    });

    expect(shouldTerminateWebRtcSessionOnStop('soft-retry-startup', undefined)).toBe(false);
  });

  it('preserves mobile soft-retry termination', () => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: { __AGLIT_MOBILE_CLIENT__: true },
    });

    expect(shouldTerminateWebRtcSessionOnStop('soft-retry-startup', undefined)).toBe(true);
  });

  it('honors explicit termination overrides', () => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: { __AGLIT_MOBILE_CLIENT__: false },
    });

    expect(shouldTerminateWebRtcSessionOnStop('unspecified', true)).toBe(true);
    expect(shouldTerminateWebRtcSessionOnStop('viewer-unmount', false)).toBe(false);
  });

  it('preserves scoped remote desktop sessions across viewer lifecycle stops', () => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: { __AGLIT_MOBILE_CLIENT__: false },
    });

    const options = { preserveRemoteDesktopSession: true };

    expect(shouldTerminateWebRtcSessionOnStop('viewer-unmount', undefined, options)).toBe(false);
    expect(shouldTerminateWebRtcSessionOnStop('viewer-inactive', undefined, options)).toBe(false);
    expect(shouldTerminateWebRtcSessionOnStop('viewer-target-changed', undefined, options)).toBe(
      false
    );
    expect(shouldTerminateWebRtcSessionOnStop('poll-failure', undefined, options)).toBe(true);
  });
});
