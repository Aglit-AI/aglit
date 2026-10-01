/// <reference types="jest" />
import { createNativeRealtimeVoiceEnvironment } from './nativeRealtimeVoiceEnvironment';

describe('native realtime audio output', () => {
  const make = () => createNativeRealtimeVoiceEnvironment({
    mediaDevices: { getUserMedia: jest.fn() },
    RTCPeerConnection: class {},
    MediaStream: class { getTracks() { return []; } },
  }, jest.fn());

  it('disables remote audio before playback and enables it only for explicit speech', async () => {
    const output = make().createOutput();
    const audio = { enabled: true, kind: 'audio', stop: jest.fn() };
    const stream = { getTracks: () => [audio] };
    output.setStream(stream);
    await output.play();
    expect(audio.enabled).toBe(false);
    output.muted = false;
    expect(audio.enabled).toBe(true);
    output.muted = true;
    expect(audio.enabled).toBe(false);
  });

  it('disables replaced streams and keeps late arrivals disabled after teardown', async () => {
    const output = make().createOutput();
    const oldTrack = { enabled: true, stop: jest.fn() };
    const newTrack = { enabled: true, stop: jest.fn() };
    output.setStream({ getTracks: () => [oldTrack] });
    output.muted = false;
    output.setStream({ getTracks: () => [newTrack] });
    expect(oldTrack.enabled).toBe(false);
    expect(newTrack.enabled).toBe(true);
    output.pause();
    output.remove();
    output.setStream({ getTracks: () => [newTrack] });
    output.muted = false;
    await output.play();
    expect(newTrack.enabled).toBe(false);
  });
});
