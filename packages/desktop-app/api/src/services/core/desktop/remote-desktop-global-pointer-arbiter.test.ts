import {
  resetGlobalPointerLeaseForTests,
  withGlobalPointerLease,
} from './remote-desktop-global-pointer-arbiter';

const target = (chatSessionId: string) => ({
  chatSessionId,
  streamId: `stream-${chatSessionId}`,
  webrtcSessionId: `webrtc-${chatSessionId}`,
});

describe('global pointer input arbitration', () => {
  beforeEach(() => resetGlobalPointerLeaseForTests());

  it('rejects a concurrent stream before its pointer side effect', async () => {
    let releaseFirst!: () => void;
    const firstOperation = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    const first = withGlobalPointerLease(target('chat-a'), 'click', () => firstOperation);
    const secondEffect = jest.fn(async () => undefined);

    await expect(withGlobalPointerLease(target('chat-b'), 'click', secondEffect)).rejects.toThrow(
      'owned by another active stream session'
    );
    expect(secondEffect).not.toHaveBeenCalled();

    releaseFirst();
    await first;
  });

  it('keeps a mouse sequence pinned to one stream until mouseUp', async () => {
    await withGlobalPointerLease(target('chat-a'), 'mouseDown', async () => undefined);
    await expect(
      withGlobalPointerLease(target('chat-b'), 'mouseDrag', async () => undefined)
    ).rejects.toThrow('owned by another active stream session');
    await withGlobalPointerLease(target('chat-a'), 'mouseUp', async () => undefined);
    await expect(
      withGlobalPointerLease(target('chat-b'), 'click', async () => undefined)
    ).resolves.toBeUndefined();
  });

  it('expires an abandoned held sequence so another stream can recover', async () => {
    let currentTime = 0;
    const now = () => currentTime;

    await withGlobalPointerLease(target('chat-a'), 'mouseDown', async () => undefined, now);
    currentTime = 10_001;

    await expect(
      withGlobalPointerLease(target('chat-b'), 'click', async () => undefined, now)
    ).resolves.toBeUndefined();
  });

  it('rejects incomplete ownership identity before execution', async () => {
    const effect = jest.fn(async () => undefined);
    await expect(
      withGlobalPointerLease(
        { chatSessionId: 'chat-a', streamId: '', webrtcSessionId: 'webrtc-a' },
        'click',
        effect
      )
    ).rejects.toThrow('requires explicit chatSessionId, streamId, and webrtcSessionId');
    expect(effect).not.toHaveBeenCalled();
  });
});
