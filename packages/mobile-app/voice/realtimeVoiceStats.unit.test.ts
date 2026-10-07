/// <reference types="jest" />
import { RealtimeVoiceSession, type RealtimeVoicePeer } from '@aglit-ai/types';

describe('native voice statistics backpressure', () => {
  let voice: RealtimeVoiceSession;
  let stats: jest.Mock;
  let emit: jest.Mock;
  let channel: {
    readyState: string;
    send: jest.Mock;
    close: jest.Mock;
    onmessage?: (event: { data: string }) => void;
  };

  beforeEach(async () => {
    jest.useFakeTimers();
    stats = jest.fn();
    emit = jest.fn();
    channel = { readyState: 'open', send: jest.fn(), close: jest.fn() };
    const peer = {
      connectionState: 'connected',
      addTrack: jest.fn(),
      createDataChannel: () => channel,
      createOffer: async () => ({ type: 'offer', sdp: 'v=0' }),
      setLocalDescription: async () => {},
      setRemoteDescription: async () => {},
      getStats: stats,
      getReceivers: () => [],
      close: jest.fn(),
    } as unknown as RealtimeVoicePeer;
    voice = new RealtimeVoiceSession(emit, {
      capture: async () => ({ getTracks: () => [{ stop: jest.fn() }] }),
      createPeer: () => peer,
      createOutput: () => ({
        muted: true,
        setStream: jest.fn(),
        play: async () => {},
        pause: jest.fn(),
        remove: jest.fn(),
      }),
      incomingStream: event => event.streams[0],
      answerOffer: async () => ({ sdp: 'answer' }),
    });
    await voice.start();
    channel.onmessage!({ data: JSON.stringify({ type: 'session.started' }) });
  });

  afterEach(() => {
    voice.stop();
    jest.useRealTimers();
  });

  it('keeps one native request pending and resumes sampling when it finishes', async () => {
    let finish!: (value: Map<string, unknown>) => void;
    stats.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    stats.mockResolvedValue(new Map());
    await jest.advanceTimersByTimeAsync(5_000);
    expect(stats).toHaveBeenCalledTimes(1);
    finish(new Map([['mic', { type: 'media-source', kind: 'audio', audioLevel: 0.2 }]]));
    await jest.advanceTimersByTimeAsync(150);
    expect(stats).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenCalledWith({ type: 'level', value: expect.closeTo(0.6) });
  });

  it('retries a failed sample without stopping the audio call', async () => {
    stats.mockRejectedValueOnce(new Error('Native stats temporarily unavailable'));
    stats.mockResolvedValue(new Map());
    await jest.advanceTimersByTimeAsync(300);
    expect(stats).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls.some(([event]) => event.type === 'error')).toBe(false);
  });

  it('does not emit or schedule more samples when a pending result arrives after Stop', async () => {
    let finish!: (value: Map<string, unknown>) => void;
    stats.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    await jest.advanceTimersByTimeAsync(150);
    voice.stop();
    emit.mockClear();
    finish(new Map([['mic', { type: 'media-source', kind: 'audio', audioLevel: 0.8 }]]));
    await jest.advanceTimersByTimeAsync(5_000);
    expect(stats).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalled();
  });
});
