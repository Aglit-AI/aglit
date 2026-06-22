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

  it('does not render non-image data URLs as visual frames', () => {
    const result = selectVisualFrameSrc({
      rawFrameSrc: '/session-assets/root-agent/session/live-streams/browser/frame-2.png',
      signedUrl: 'data:text/html;base64,PGh0bWw+PC9odG1sPg==',
      isRemoteUserChat: true,
    });

    expect(result).toBe('/session-assets/root-agent/session/live-streams/browser/frame-2.png');
  });

  it('does not render html documents as visual frames', () => {
    const result = selectVisualFrameSrc({
      rawFrameSrc: '/remote-access/api/session-assets/sessions/session/live-streams/browser/index.html',
      signedUrl: undefined,
      isRemoteUserChat: true,
    });

    expect(result).toBeUndefined();
  });
});
