/** @jest-environment jsdom */
jest.mock('@aglit-ai/public-api-client', () => ({ createPublicApiClient: jest.fn() }));
jest.mock('../config/api-auth-storage', () => ({ getRemotePublicApiAuthHeaders: () => ({}) }));
import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { OAuthRealtimeVoice } from './oauthRealtimeVoice';

describe('browser voice stage boundaries', () => {
  let channel: any, peer: any, track: any, output: any, emit: jest.Mock, voice: OAuthRealtimeVoice;
  let capture: jest.Mock, invoke: jest.Mock;
  const frame = (event: unknown) => channel.onmessage({ data: JSON.stringify(event) });
  beforeEach(() => {
    jest.useFakeTimers();
    track = { stop: jest.fn() };
    capture = jest.fn().mockResolvedValue({ getTracks: () => [track] });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: capture } });
    channel = { readyState: 'open', send: jest.fn(), close: jest.fn() };
    peer = {
      addTrack: jest.fn(), createDataChannel: jest.fn(() => channel),
      createOffer: jest.fn().mockResolvedValue({ type: 'offer', sdp: 'v=0\r\nm=audio 9 RTP/AVP 111' }),
      setLocalDescription: jest.fn(), setRemoteDescription: jest.fn(), close: jest.fn(),
      getReceivers: () => [], getStats: jest.fn().mockResolvedValue(new Map([['mic', { type: 'media-source', kind: 'audio', audioLevel: 0.2 }]])),
    };
    Object.defineProperty(globalThis, 'RTCPeerConnection', { configurable: true, value: jest.fn(() => peer) });
    output = { autoplay: false, muted: false, setAttribute: jest.fn(), play: jest.fn().mockResolvedValue(undefined), pause: jest.fn(), remove: jest.fn() };
    jest.spyOn(document, 'createElement').mockReturnValue(output);
    invoke = jest.fn().mockResolvedValue({ sdp: 'answer' });
    (createPublicApiClient as jest.Mock).mockReturnValue({ invoke });
    emit = jest.fn();
    voice = new OAuthRealtimeVoice(emit);
  });
  afterEach(() => { voice.stop(); jest.restoreAllMocks(); jest.useRealTimers(); });

  it('captures the selected microphone, attaches audio and negotiates the authenticated offer', async () => {
    await voice.start('selected-mic');
    expect(capture).toHaveBeenCalledWith({ audio: expect.objectContaining({ deviceId: { ideal: 'selected-mic' } }) });
    expect(peer.addTrack).toHaveBeenCalledWith(track, expect.anything());
    expect(invoke).toHaveBeenCalledWith('/models/voice/realtime', { sdp: expect.stringContaining('m=audio'), voice: 'sol' }, expect.anything());
    expect(peer.setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'answer' });
    frame({ type: 'session.started' });
    await jest.advanceTimersByTimeAsync(150);
    expect(emit).toHaveBeenCalledWith({ type: 'ready' });
    expect(emit).toHaveBeenCalledWith({ type: 'level', value: expect.closeTo(0.6) });
  });
  it.each([
    [{ voiceGender: 'feminine' }, 'juniper'],
    [{ voiceGender: 'masculine' }, 'cove'],
    [{ voiceGender: 'feminine', realtimeVoice: 'maple' }, 'maple'],
  ])('negotiates the employee voice through the authenticated offer', async (settings, selected) => {
    voice = new OAuthRealtimeVoice(emit, settings as any);
    await voice.start();
    expect(invoke).toHaveBeenCalledWith('/models/voice/realtime', {
      sdp: expect.stringContaining('m=audio'), voice: selected,
    }, expect.anything());
  });

  it('keeps partial recognition separate, then automatically dispatches two endpointed turns', async () => {
    await voice.start();
    frame({ type: 'input_transcript.added', item: { text: 'First request' } });
    expect(emit.mock.calls.filter(([e]) => e.type === 'request')).toHaveLength(0);
    frame({ type: 'turn.done', turn: { id: 't1', role: 'user', transcript: 'First request' } });
    frame({ type: 'delegation.created', item: { id: 'd1', type: 'delegation', target: 'client', content: [{ type: 'input_text', text: 'First request' }] } });
    frame({ type: 'turn.done', turn: { id: 't2', role: 'user', transcript: 'Second request' } });
    expect(emit.mock.calls.filter(([e]) => e.type === 'request').map(([e]) => e.text)).toEqual(['First request', 'Second request']);
  });

  it('dispatches a client delegation when no final transcript event arrives', async () => {
    await voice.start();
    frame({ type: 'delegation.created', item: { id: 'd1', type: 'delegation', target: 'client', content: [{ type: 'input_text', text: 'Delegated request' }] } });
    expect(emit).toHaveBeenCalledWith({ type: 'request', text: 'Delegated request' });
  });

  it('keeps unsolicited audio muted and unmutes only explicit reply playback', async () => {
    await voice.start();
    frame({ type: 'session.started' });
    expect(output.muted).toBe(true);
    voice.speak('Verified employee reply');
    expect(output.muted).toBe(false);
    expect(channel.send).toHaveBeenCalledWith(expect.stringContaining('speakable'));
    frame({ type: 'turn.done', turn: { role: 'assistant' } });
    await jest.advanceTimersByTimeAsync(500);
    expect(output.muted).toBe(true);
  });

  it('surfaces capture denial before connecting', async () => {
    capture.mockRejectedValue(new DOMException('Permission denied', 'NotAllowedError'));
    await expect(voice.start()).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('surfaces missing readiness and tears down the microphone', async () => {
    await voice.start();
    await jest.advanceTimersByTimeAsync(20000);
    expect(emit).toHaveBeenCalledWith({ type: 'error', message: expect.stringContaining('too long') });
    expect(track.stop).toHaveBeenCalled();
    expect(peer.close).toHaveBeenCalled();
  });

  it('bounds a stalled SDP request and ignores its late answer', async () => {
    let answer!: (value: { sdp: string }) => void;
    invoke.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    const starting = voice.start();
    await jest.advanceTimersByTimeAsync(20000);
    expect(emit).toHaveBeenCalledWith({ type: 'error', message: expect.stringContaining('too long') });
    expect(track.stop).toHaveBeenCalled();
    expect(invoke.mock.calls[0][2].signal.aborted).toBe(true);
    answer({ sdp: 'late answer' });
    await starting;
    expect(peer.setRemoteDescription).not.toHaveBeenCalled();
  });

  it('does not submit an offer when stopped during offer creation', async () => {
    let offer!: (value: { type: string; sdp: string }) => void;
    peer.createOffer.mockImplementation(() => new Promise(resolve => { offer = resolve; }));
    const starting = voice.start();
    await jest.advanceTimersByTimeAsync(0);
    voice.stop();
    offer({ type: 'offer', sdp: 'v=0' });
    await starting;
    expect(peer.setLocalDescription).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('does not let an idle assistant completion mute a newly authorized reply', async () => {
    await voice.start();
    frame({ type: 'session.started' });
    frame({ type: 'turn.done', turn: { role: 'assistant' } });
    voice.speak('Verified employee reply');
    await jest.advanceTimersByTimeAsync(500);
    expect(output.muted).toBe(false);
    frame({ type: 'turn.done', turn: { role: 'assistant' } });
    await jest.advanceTimersByTimeAsync(500);
    expect(output.muted).toBe(true);
  });

  it('drains a queued reply when the data channel becomes writable', async () => {
    channel.readyState = 'connecting';
    await voice.start();
    frame({ type: 'session.started' });
    voice.speak('Verified employee reply');
    expect(channel.send).not.toHaveBeenCalled();
    channel.readyState = 'open';
    channel.onopen();
    expect(channel.send).toHaveBeenCalledWith(expect.stringContaining('Verified employee reply'));
  });

  it('stops microphone, speaker and transport and ignores late speech events', async () => {
    await voice.start();
    voice.stop();
    frame({ type: 'turn.done', turn: { id: 'late', role: 'user', transcript: 'Do not dispatch' } });
    expect(emit.mock.calls.filter(([e]) => e.type === 'request')).toHaveLength(0);
    expect(track.stop).toHaveBeenCalled();
    expect(output.pause).toHaveBeenCalled();
    expect(channel.close).toHaveBeenCalled();
    expect(peer.close).toHaveBeenCalled();
  });
});
