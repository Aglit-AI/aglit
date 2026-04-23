jest.mock('../../../config/api', () => ({
  getPublicChatAuthSessionId: jest.fn(() => null),
  getPublicRuntimeApiKey: jest.fn(() => 'sk_test_public'),
}));

import {
  getWorkspaceScopedPublicAuthHeaders,
  startFrameFallbackForStream,
} from './useWebRtcLiveStreamViewerHelpers';
import { getPublicChatAuthSessionId, getPublicRuntimeApiKey } from '../../../config/api';

describe('getWorkspaceScopedPublicAuthHeaders', () => {
  beforeEach(() => {
    (getPublicRuntimeApiKey as jest.Mock).mockReturnValue('sk_test_public');
    (getPublicChatAuthSessionId as jest.Mock).mockReturnValue(null);
  });

  it('requires a real authenticated public chat session id', () => {
    expect(getWorkspaceScopedPublicAuthHeaders()).toBeUndefined();
  });

  it('returns same-origin workspace auth headers after auth bootstrap', () => {
    (getPublicChatAuthSessionId as jest.Mock).mockReturnValue('public-session-123');

    expect(getWorkspaceScopedPublicAuthHeaders()).toEqual({
      'x-api-key': 'sk_test_public',
      'x-aglit-public-chat-session': 'public-session-123',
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
