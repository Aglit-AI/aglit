jest.mock('../../../config/api', () => ({
  getPublicChatAuthSessionId: jest.fn(() => null),
  getPublicRuntimeApiKey: jest.fn(() => 'sk_test_public'),
  getRemoteWorkspaceIdFromLocation: jest.fn(() => null),
}));

import {
  buildWebRtcViewerTargetKey,
  WEBRTC_IDLE_STOP_GRACE_MS,
  getWebRtcViewerStopDelay,
  getWorkspaceScopedPublicAuthHeaders,
  startFrameFallbackForStream,
} from './useWebRtcLiveStreamViewerHelpers';
import {
  getPublicChatAuthSessionId,
  getPublicRuntimeApiKey,
  getRemoteWorkspaceIdFromLocation,
} from '../../../config/api';

describe('getWorkspaceScopedPublicAuthHeaders', () => {
  beforeEach(() => {
    (getPublicChatAuthSessionId as jest.Mock).mockReturnValue(null);
    (getPublicRuntimeApiKey as jest.Mock).mockReturnValue('sk_test_public');
    (getRemoteWorkspaceIdFromLocation as jest.Mock).mockReturnValue(null);
  });

  it('requires a workspace-scoped public route context', () => {
    expect(getWorkspaceScopedPublicAuthHeaders()).toBeUndefined();
  });

  it('falls back to workspace scoped session header when no public session id exists', () => {
    (getRemoteWorkspaceIdFromLocation as jest.Mock).mockReturnValue('workspace_abc');

    expect(getWorkspaceScopedPublicAuthHeaders()).toEqual({
      'x-api-key': 'sk_test_public',
      'x-aglit-public-chat-session': 'workspace:workspace_abc',
    });
  });

  it('returns same-origin workspace auth headers after auth bootstrap', () => {
    (getPublicChatAuthSessionId as jest.Mock).mockReturnValue('pcs_demo_123');

    expect(getWorkspaceScopedPublicAuthHeaders()).toEqual({
      'x-api-key': 'sk_test_public',
      'x-aglit-public-chat-session': 'pcs_demo_123',
    });
  });
});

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

describe('getWebRtcViewerStopDelay', () => {
  it('keeps the viewer alive briefly when the target clears', () => {
    expect(getWebRtcViewerStopDelay('viewer-target-cleared')).toBe(WEBRTC_IDLE_STOP_GRACE_MS);
  });

  it('keeps the viewer alive briefly when the session idles out', () => {
    expect(getWebRtcViewerStopDelay('viewer-disabled')).toBe(WEBRTC_IDLE_STOP_GRACE_MS);
  });

  it('stops immediately for explicit target switches and fallback failures', () => {
    expect(getWebRtcViewerStopDelay('viewer-target-changed')).toBe(0);
    expect(getWebRtcViewerStopDelay('frame-fallback-enabled')).toBe(0);
  });
});

describe('buildWebRtcViewerTargetKey', () => {
  it('ignores presentation-only fields that can change during stream hydration', () => {
    const stableKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'stream_demo',
      streamType: 'browser',
      windowId: 'window_demo',
      browserInteractionWindowId: 'window_demo',
      browserTabId: 7,
      desktopDisplayId: null,
    });

    const keyAfterTitleHydration = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'stream_demo',
      streamType: 'browser',
      windowId: 'window_demo',
      browserInteractionWindowId: 'window_demo',
      browserTabId: 7,
      desktopDisplayId: null,
    });

    expect(stableKey).toBe(keyAfterTitleHydration);
  });

  it('returns null when dedicated webrtc is not active', () => {
    expect(
      buildWebRtcViewerTargetKey({
        shouldUseDedicatedWebRtc: false,
        sessionId: 'session_demo',
        streamId: 'stream_demo',
        streamType: 'browser',
      })
    ).toBeNull();
  });
});
