import {
  buildPreservedWebRtcFrameKey,
  readPreservedWebRtcFrame,
  rememberPreservedWebRtcFrame,
  resetPreservedWebRtcFrameCacheForTests,
} from './webRtcPreservedFrameCache';

describe('webRtcPreservedFrameCache', () => {
  beforeEach(() => {
    resetPreservedWebRtcFrameCacheForTests();
  });

  it('builds a stable session/stream key and ignores blank ids', () => {
    expect(buildPreservedWebRtcFrameKey(' session-a ', ' stream-1 ')).toBe('session-a:stream-1');
    expect(buildPreservedWebRtcFrameKey('', 'stream-1')).toBeNull();
    expect(buildPreservedWebRtcFrameKey('session-a', null)).toBeNull();
  });

  it('returns the last decoded frame for the same stream after a remount', () => {
    const key = buildPreservedWebRtcFrameKey('session-a', 'stream-1');
    rememberPreservedWebRtcFrame(key, {
      dataUrl: 'data:image/jpeg;base64,abc',
      width: 1280,
      height: 800,
    });

    expect(readPreservedWebRtcFrame(key)).toEqual({
      dataUrl: 'data:image/jpeg;base64,abc',
      width: 1280,
      height: 800,
    });
  });

  it('evicts the oldest frames so reconnects keep recent desktop surfaces', () => {
    for (let index = 0; index < 9; index += 1) {
      rememberPreservedWebRtcFrame(`session:${index}`, {
        dataUrl: `data:image/jpeg;base64,${index}`,
        width: 640,
        height: 360,
      });
    }

    expect(readPreservedWebRtcFrame('session:0')).toBeNull();
    expect(readPreservedWebRtcFrame('session:8')?.dataUrl).toBe('data:image/jpeg;base64,8');
  });

  it('rejects non-image payloads so a bad cache entry cannot paint over live video', () => {
    rememberPreservedWebRtcFrame('session:stream', {
      dataUrl: 'https://example.invalid/frame.jpg',
      width: 640,
      height: 360,
    });
    expect(readPreservedWebRtcFrame('session:stream')).toBeNull();
  });
});
