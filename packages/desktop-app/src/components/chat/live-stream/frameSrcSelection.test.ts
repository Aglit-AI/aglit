import { selectVisualFrameSrc } from './frameSrcSelection';

describe('selectVisualFrameSrc', () => {
  it('prefers raw frame source in local chat mode', () => {
    const result = selectVisualFrameSrc({
      rawFrameSrc: '/session-assets/root-agent/session/live-streams/browser/frame-2.png',
      signedUrl: 'data:image/png;base64,stale-frame-1',
      isRemoteUserChat: false,
    });

    expect(result).toBe('/session-assets/root-agent/session/live-streams/browser/frame-2.png');
  });

  it('uses signed URL in remote user chat mode', () => {
    const result = selectVisualFrameSrc({
      rawFrameSrc: '/session-assets/root-agent/session/live-streams/browser/frame-2.png',
      signedUrl: 'data:image/png;base64,signed-frame-2',
      isRemoteUserChat: true,
    });

    expect(result).toBe('data:image/png;base64,signed-frame-2');
  });

  it('falls back to raw frame source in remote mode when signed URL is not yet available', () => {
    const result = selectVisualFrameSrc({
      rawFrameSrc: '/session-assets/root-agent/session/live-streams/browser/frame-2.png',
      signedUrl: undefined,
      isRemoteUserChat: true,
    });

    expect(result).toBe('/session-assets/root-agent/session/live-streams/browser/frame-2.png');
  });
});
