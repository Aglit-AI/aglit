/** @jest-environment jsdom */

import {
  applyWebRtcMediaElementAudioState,
  recoverConnectedWebRtcVideoElement,
} from './webRtcMediaElementRecovery';

describe('recoverConnectedWebRtcVideoElement', () => {
  it('reattaches and resumes a connected hidden viewer that lost decoded readiness', async () => {
    const remoteStream = {
      getVideoTracks: () => [{ readyState: 'live' }],
    } as unknown as MediaStream;
    const sourceAssignments: Array<MediaStream | null> = [];
    let attachedSource: MediaStream | null = remoteStream;
    let decodedFrameCallback: (() => void) | null = null;
    const onDecodedFrame = jest.fn();
    const play = jest.fn().mockResolvedValue(undefined);
    const video = {
      addEventListener: jest.fn(),
      defaultMuted: false,
      muted: false,
      play,
      readyState: HTMLMediaElement.HAVE_NOTHING,
      requestVideoFrameCallback: jest.fn((callback: () => void) => {
        decodedFrameCallback = callback;
        return 1;
      }),
      videoHeight: 0,
      videoWidth: 0,
      volume: 1,
    } as unknown as HTMLVideoElement;
    Object.defineProperty(video, 'srcObject', {
      configurable: true,
      get: () => attachedSource,
      set: (nextSource: MediaStream | null) => {
        sourceAssignments.push(nextSource);
        attachedSource = nextSource;
      },
    });

    const result = recoverConnectedWebRtcVideoElement({
      connected: true,
      onDecodedFrame,
      remoteStream,
      speakerAudioEnabled: false,
      video,
    });

    expect(result).toEqual({ attempted: true, reattached: true });
    expect(sourceAssignments).toEqual([null, remoteStream]);
    expect(video.srcObject).toBe(remoteStream);
    expect(video.muted).toBe(true);
    expect(video.defaultMuted).toBe(true);
    expect(video.volume).toBe(0);
    expect(play).toHaveBeenCalledTimes(1);
    expect(onDecodedFrame).not.toHaveBeenCalled();

    decodedFrameCallback?.();
    expect(onDecodedFrame).toHaveBeenCalledTimes(1);
    await Promise.resolve();
  });

  it('unmutes remote speaker playback when the user enables audio', () => {
    const video = {
      defaultMuted: true,
      muted: true,
      volume: 0,
    } as HTMLVideoElement;

    applyWebRtcMediaElementAudioState(video, true);

    expect(video.muted).toBe(false);
    expect(video.defaultMuted).toBe(false);
    expect(video.volume).toBe(1);
  });

  it('does not attempt recovery without a connected live video track', () => {
    const onDecodedFrame = jest.fn();
    const play = jest.fn().mockResolvedValue(undefined);
    const video = {
      addEventListener: jest.fn(),
      play,
      readyState: HTMLMediaElement.HAVE_NOTHING,
      videoHeight: 0,
      videoWidth: 0,
    } as unknown as HTMLVideoElement;
    const remoteStream = {
      getVideoTracks: () => [{ readyState: 'ended' }],
    } as unknown as MediaStream;

    expect(
      recoverConnectedWebRtcVideoElement({
        connected: true,
        onDecodedFrame,
        remoteStream,
        speakerAudioEnabled: false,
        video,
      })
    ).toEqual({ attempted: false, reattached: false });
    expect(play).not.toHaveBeenCalled();
    expect(onDecodedFrame).not.toHaveBeenCalled();
  });
});
