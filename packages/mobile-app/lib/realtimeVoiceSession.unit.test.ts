/// <reference types="jest" />
/// <reference types="node" />
import { Buffer } from 'node:buffer';

import {
  RealtimeVoiceSession,
  voiceUtf8Length,
  type RealtimeVoiceEnvironment,
} from '@aglit-ai/types';

describe('realtime voice without a browser', () => {
  let voice: RealtimeVoiceSession;
  let environment: RealtimeVoiceEnvironment;
  let channel: any;
  let peer: any;
  let track: any;
  let output: any;
  let emit: jest.Mock;
  const frame = (event: unknown) => channel.onmessage({ data: JSON.stringify(event) });

  beforeEach(() => {
    jest.useFakeTimers();
    track = { stop: jest.fn() };
    channel = { readyState: 'open', send: jest.fn(), close: jest.fn() };
    peer = {
      addTrack: jest.fn(), createDataChannel: () => channel,
      createOffer: jest.fn().mockResolvedValue({ type: 'offer', sdp: 'offer' }),
      setLocalDescription: jest.fn().mockResolvedValue(undefined),
      setRemoteDescription: jest.fn().mockResolvedValue(undefined),
      getStats: jest.fn().mockResolvedValue(new Map()), getReceivers: () => [],
      close: jest.fn(),
    };
    output = {
      muted: false, setStream: jest.fn(), play: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn(), remove: jest.fn(),
    };
    environment = {
      capture: jest.fn().mockResolvedValue({ getTracks: () => [track] }),
      createPeer: () => peer, createOutput: () => output,
      incomingStream: event => event.streams[0],
      answerOffer: jest.fn().mockResolvedValue({ sdp: 'answer' }),
    };
    emit = jest.fn();
    voice = new RealtimeVoiceSession(emit, environment);
  });
  afterEach(() => { voice.stop(); jest.useRealTimers(); });

  it('uses native ports without DOM globals and keeps recognition running across idle periods', async () => {
    expect(typeof window).toBe('undefined');
    expect(typeof document).toBe('undefined');
    await voice.start();
    frame({ type: 'session.started' });
    await jest.advanceTimersByTimeAsync(30_000);
    frame({ type: 'turn.done', turn: { role: 'user', id: 'locked-turn', transcript: 'Add a reminder' } });
    expect(emit).toHaveBeenCalledWith({ type: 'request', text: 'Add a reminder' });
    expect(track.stop).not.toHaveBeenCalled();
    expect(output.muted).toBe(true);
  });

  it('chunks multibyte speech within the gateway byte limit without losing characters', async () => {
    await voice.start();
    frame({ type: 'session.started' });
    const text = '😀é漢'.repeat(100);
    voice.speak(text);
    const chunks = channel.send.mock.calls.map(([json]: [string]) => JSON.parse(json))
      .filter((event: any) => event.channel === 'speakable')
      .map((event: any) => event.content[0].text as string);
    expect(chunks.join('')).toBe(text);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(Buffer.byteLength(chunk, 'utf8')).toBeLessThanOrEqual(500);
      expect(voiceUtf8Length(chunk)).toBe(Buffer.byteLength(chunk, 'utf8'));
    }
  });

  it('releases a remote track delivered after Stop without restarting audio playback', async () => {
    await voice.start();
    voice.stop();
    const remoteTrack = { stop: jest.fn() };
    peer.ontrack({ streams: [], track: remoteTrack });
    expect(remoteTrack.stop).toHaveBeenCalledTimes(1);
    expect(output.play).not.toHaveBeenCalled();
    expect(output.setStream).toHaveBeenCalledTimes(1);
    expect(output.setStream).toHaveBeenCalledWith(null);
  });

  it('releases capture that completes after Stop without creating a connection', async () => {
    let resolveCapture!: (stream: any) => void;
    environment.capture = jest.fn(() => new Promise(resolve => { resolveCapture = resolve; }));
    const pending = voice.start();
    voice.stop();
    resolveCapture({ getTracks: () => [track] });
    await pending;
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(peer.addTrack).not.toHaveBeenCalled();
    expect(environment.answerOffer).not.toHaveBeenCalled();
  });

  it('does not negotiate or restart timers when an offer completes after Stop', async () => {
    let resolveOffer!: (offer: any) => void;
    peer.createOffer.mockImplementation(() => new Promise(resolve => { resolveOffer = resolve; }));
    const pending = voice.start();
    await Promise.resolve();
    voice.stop();
    resolveOffer({ type: 'offer', sdp: 'late' });
    await pending;
    expect(peer.setLocalDescription).not.toHaveBeenCalled();
    expect(environment.answerOffer).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(emit).not.toHaveBeenCalled();
  });
});
