/** @jest-environment jsdom */
import { waitForSharedPublisherPresence } from './publisherPresenceSocket';

it('routes discovery to the requested device and rejects another device publication', async () => {
  const original = globalThis.WebSocket;
  const sockets: FakeSocket[] = [];
  class FakeSocket extends EventTarget {
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 1;
    constructor(readonly url: string) {
      super();
      sockets.push(this);
    }
  }
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  try {
    let resolved = false;
    const waiting = waitForSharedPublisherPresence('https://discovery-test.aglit.ai', {
      deviceId: 'agle',
      streamId: 'display-1',
    }).then(result => {
      resolved = true;
      return result;
    });
    const socket = sockets[0];
    expect(new URL(socket.url).searchParams.get('deviceId')).toBe('agle');
    socket.dispatchEvent(
      new MessageEvent('message', {
        data: JSON.stringify({
          publishers: [{ deviceId: 'mike', realtimeSessionId: 'wrong', videoTrackName: 'video' }],
        }),
      })
    );
    await Promise.resolve();
    expect(resolved).toBe(false);
    socket.dispatchEvent(
      new MessageEvent('message', {
        data: JSON.stringify({
          publishers: [{ deviceId: 'agle', realtimeSessionId: 'right', videoTrackName: 'video' }],
        }),
      })
    );
    await expect(waiting).resolves.toMatchObject({ publisherSessionId: 'right' });
    socket.dispatchEvent(new Event('close'));
  } finally {
    globalThis.WebSocket = original;
  }
});
