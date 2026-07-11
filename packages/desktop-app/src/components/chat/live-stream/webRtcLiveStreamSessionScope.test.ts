import { resolveWebRtcSignalingSessionId } from './webRtcLiveStreamSessionScope';

describe('resolveWebRtcSignalingSessionId', () => {
  it('prefers an explicit signaling session id', () => {
    expect(resolveWebRtcSignalingSessionId('  chat-session-1  ', 'stream-session-1')).toBe(
      'chat-session-1'
    );
  });

  it('falls back to the stream session id when no signaling override exists', () => {
    expect(resolveWebRtcSignalingSessionId(undefined, '  stream-session-1  ')).toBe(
      'stream-session-1'
    );
  });

  it('returns null when neither signaling nor stream session ids are usable', () => {
    expect(resolveWebRtcSignalingSessionId('   ', undefined)).toBeNull();
  });
});
