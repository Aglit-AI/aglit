import { CloudflareRealtimePublisher } from './cloudflareRealtimePublisher';

const flushMicrotasks = async (): Promise<void> => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
};

describe('CloudflareRealtimePublisher reliable input acknowledgements', () => {
  it.each([false, true])(
    'acknowledges input and closes local media when remote cleanup fails=%s',
    async cleanupFails => {
      const offer = { type: 'offer' as const, sdp: 'offer-sdp' };
      const answer = { type: 'answer' as const, sdp: 'answer-sdp' };
      let onInputMessage: ((event: { data: string }) => void) | undefined;
      const inputChannel = {
        readyState: 'open' as const,
        send: jest.fn(),
        close: jest.fn(),
        addEventListener: jest.fn((name: string, handler: (event: { data: string }) => void) => {
          void name;
          void handler;
        }),
      };
      const viewerChannel = {
        ...inputChannel,
        addEventListener: jest.fn((name: string, handler: (event: { data: string }) => void) => {
          if (name === 'message') onInputMessage = handler;
        }),
      };
      const genericChannel = {
        readyState: 'open' as const,
        send: jest.fn(),
        close: jest.fn(),
        addEventListener: jest.fn(),
      };
      const peer = {
        connectionState: 'connected' as const,
        iceConnectionState: 'connected' as const,
        iceGatheringState: 'complete' as const,
        signalingState: 'stable' as const,
        localDescription: offer,
        addEventListener: jest.fn(),
        addTransceiver: jest.fn(() => ({ mid: '0' })),
        createDataChannel: jest.fn((name: string) =>
          name.startsWith('aglit-remote-desktop-viewer-input-v1:')
            ? viewerChannel
            : name === 'aglit-remote-desktop-input-v1'
              ? inputChannel
              : genericChannel
        ),
        createOffer: jest.fn(async () => offer),
        setLocalDescription: jest.fn(async () => undefined),
        setRemoteDescription: jest.fn(async () => undefined),
        close: jest.fn(),
      };
      const onStateChange = jest.fn();
      const api = {
        closeSession: jest.fn(async () => {
          if (cleanupFails) throw new Error('ECONNRESET');
        }),
        createSession: jest.fn(async () => ({ sessionId: 'publisher-session' })),
        establishDataChannelTransport: jest.fn(async () => ({
          requiresImmediateRenegotiation: false,
          sessionDescription: answer,
        })),
        addDataChannels: jest.fn(async () => ({
          dataChannels: [
            { dataChannelName: 'aglit-remote-desktop-cursor-v1', id: 1, location: 'local' },
            { dataChannelName: 'aglit-remote-desktop-input-v1', id: 2, location: 'local' },
            { dataChannelName: 'aglit-remote-desktop-viewer-input-v1', id: 3, location: 'remote' },
          ],
        })),
        renegotiate: jest.fn(async () => ({ sessionDescription: answer })),
        addTracks: jest.fn(async () => ({
          requiresImmediateRenegotiation: false,
          sessionDescription: answer,
          tracks: [],
        })),
      };
      let resolveFirst: (() => void) | undefined;
      const onInput = jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<void>(resolve => {
              resolveFirst = resolve;
            })
        )
        .mockRejectedValueOnce(new Error('native dispatch unavailable'));
      const publisher = new CloudflareRealtimePublisher({
        api: api as never,
        correlationId: 'publisher:input-ack',
        createPeer: () => peer as never,
        onInput,
        onStateChange,
      });
      await publisher.connect({ getVideoTracks: () => [{}] } as never);
      await publisher.attachViewerInput('viewer-1');

      onInputMessage?.({
        data: JSON.stringify({
          type: 'type',
          text: 'a',
          viewerSessionId: 'forged-viewer',
          inputDebugId: 'type-1',
          seq: 1,
        }),
      });
      await flushMicrotasks();
      expect(inputChannel.send).toHaveBeenCalledWith(
        expect.stringContaining('"status":"received","hostReceivedAt"')
      );
      expect(inputChannel.send).not.toHaveBeenCalledWith(
        expect.stringContaining('"status":"accepted","hostReceivedAt"')
      );

      expect(onInput.mock.calls[0][1]).toBe('viewer-1');
      expect(api.addDataChannels).toHaveBeenLastCalledWith({
        sessionId: 'publisher-session',
        dataChannels: [
          {
            location: 'remote',
            sessionId: 'viewer-1',
            dataChannelName: 'aglit-remote-desktop-viewer-input-v1',
            canReply: false,
          },
        ],
      });
      resolveFirst?.();
      await flushMicrotasks();
      expect(inputChannel.send).toHaveBeenCalledWith(
        expect.stringContaining('"status":"accepted","hostReceivedAt"')
      );
      expect(inputChannel.send).toHaveBeenCalledWith(
        expect.stringContaining('"inputDebugId":"type-1"')
      );

      onInputMessage?.({
        data: JSON.stringify({
          type: 'key',
          key: 'backspace',
          viewerSessionId: 'viewer-1',
          inputDebugId: 'key-2',
          seq: 2,
        }),
      });
      await flushMicrotasks();
      expect(inputChannel.send).toHaveBeenCalledWith(
        expect.stringContaining('"status":"failed","hostReceivedAt"')
      );
      expect(inputChannel.send).toHaveBeenCalledWith(
        expect.stringContaining('"inputDebugId":"key-2"')
      );

      onInput.mockReset();
      let resolveMove: (() => void) | undefined;
      onInput
        .mockImplementationOnce(
          () =>
            new Promise<void>(resolve => {
              resolveMove = resolve;
            })
        )
        .mockResolvedValue(undefined);
      onInputMessage?.({
        data: JSON.stringify({ type: 'move', x: 1, y: 1, viewerSessionId: 'viewer-1', seq: 3 }),
      });
      onInputMessage?.({
        data: JSON.stringify({ type: 'move', x: 2, y: 2, viewerSessionId: 'viewer-1', seq: 4 }),
      });
      onInputMessage?.({
        data: JSON.stringify({
          type: 'click',
          x: 2,
          y: 2,
          viewerSessionId: 'viewer-1',
          inputDebugId: 'click-5',
          seq: 5,
        }),
      });
      await flushMicrotasks();
      expect(onInput.mock.calls.map(([packet]) => packet.seq)).toEqual([3, 5]);

      resolveMove?.();
      await flushMicrotasks();
      expect(onInput.mock.calls.map(([packet]) => packet.seq)).toEqual([3, 5, 4]);
      const acceptedPayloads = inputChannel.send.mock.calls
        .map(([payload]) => String(payload))
        .filter(payload => payload.includes('"status":"accepted"'));
      expect(acceptedPayloads.some(payload => payload.includes('"seq":3'))).toBe(false);
      expect(acceptedPayloads.some(payload => payload.includes('"seq":4'))).toBe(false);
      onInput.mockReset();
      let resolveScroll: (() => void) | undefined;
      onInput
        .mockImplementationOnce(
          () =>
            new Promise<void>(resolve => {
              resolveScroll = resolve;
            })
        )
        .mockResolvedValue(undefined);
      for (const deltaY of [1, 2, 3])
        onInputMessage?.({
          data: JSON.stringify({
            type: 'scroll',
            deltaX: 0,
            deltaY,
            viewerSessionId: 'viewer-1',
          }),
        });
      expect(onInput).toHaveBeenCalledTimes(1);
      resolveScroll?.();
      await flushMicrotasks();
      expect(onInput.mock.calls.map(([p]) => p.deltaY)).toEqual([1, 5]);
      if (cleanupFails) await expect(publisher.close()).rejects.toThrow('ECONNRESET');
      else await publisher.close();
      expect(peer.close).toHaveBeenCalled();
      expect(onStateChange).toHaveBeenLastCalledWith('closed');
    }
  );
});
