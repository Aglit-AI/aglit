import { attachRemoteAudioTrack, stopRemoteAudioPlayback } from './webRtcRemoteAudioPlayback';

describe('remote WebRTC audio playback', () => {
  it('plays an incoming microphone track through an unmuted audio element', () => {
    const stream = {} as MediaStream;
    const track = {} as MediaStreamTrack;
    const play = jest.fn().mockResolvedValue(undefined);
    const audio = {
      autoplay: false,
      muted: true,
      pause: jest.fn(),
      play,
      srcObject: null,
      volume: 0,
    } as unknown as HTMLAudioElement;

    expect(attachRemoteAudioTrack({ audio, streams: [stream], track })).toBe(stream);
    expect(audio.srcObject).toBe(stream);
    expect(audio.autoplay).toBe(true);
    expect(audio.muted).toBe(false);
    expect(audio.volume).toBe(1);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('stops and detaches audio during host cleanup', () => {
    const pause = jest.fn();
    const audio = { pause, srcObject: {} } as unknown as HTMLAudioElement;

    stopRemoteAudioPlayback(audio);

    expect(pause).toHaveBeenCalledTimes(1);
    expect(audio.srcObject).toBeNull();
  });
});
