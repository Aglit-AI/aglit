import {
  REMOTE_DESKTOP_MEDIA_PROFILE,
  buildRemoteDesktopDisplayMediaOptions,
  buildRemoteDesktopSendEncodings,
  orderWindowsRemoteDesktopPublisherCodecs,
  preferLowLatencyWindowsDesktopPublisherCodecs,
} from './remoteDesktopMediaProfile';

describe('remote desktop media profile', () => {
  it('bounds native capture pixels and frame rate', () => {
    expect(buildRemoteDesktopDisplayMediaOptions()).toEqual({
      audio: false,
      video: {
        width: { max: 1920 },
        height: { max: 1200 },
        frameRate: { ideal: 20, max: 24 },
      },
    });
  });

  it('uses the same frame-rate ceiling for the publisher encoding', () => {
    expect(buildRemoteDesktopSendEncodings()).toEqual([
      {
        maxBitrate: 10_000_000,
        maxFramerate: REMOTE_DESKTOP_MEDIA_PROFILE.maxFrameRate,
      },
    ]);
  });

  it('prefers H264 and VP8 ahead of VP9 for a Windows publisher', () => {
    const codecs = [
      { mimeType: 'video/VP9', clockRate: 90000, preferredPayloadType: 98 },
      { mimeType: 'video/rtx', clockRate: 90000, preferredPayloadType: 99, sdpFmtpLine: 'apt=98' },
      { mimeType: 'video/H264', clockRate: 90000, preferredPayloadType: 96 },
      { mimeType: 'video/rtx', clockRate: 90000, preferredPayloadType: 97, sdpFmtpLine: 'apt=96' },
      { mimeType: 'video/VP8', clockRate: 90000, preferredPayloadType: 100 },
    ] as RTCRtpCodec[];

    expect(orderWindowsRemoteDesktopPublisherCodecs(codecs).map(codec => codec.mimeType)).toEqual([
      'video/H264',
      'video/rtx',
      'video/VP8',
      'video/VP9',
      'video/rtx',
    ]);
  });

  it('changes codec preferences only for Windows runtimes', () => {
    const codecs = [{ mimeType: 'video/H264', clockRate: 90000 }] as RTCRtpCodec[];
    const originalSender = globalThis.RTCRtpSender;
    Object.defineProperty(globalThis, 'RTCRtpSender', {
      configurable: true,
      value: { getCapabilities: () => ({ codecs, headerExtensions: [] }) },
    });
    const setCodecPreferences = jest.fn();
    const transceiver = { setCodecPreferences } as unknown as RTCRtpTransceiver;
    try {
      expect(preferLowLatencyWindowsDesktopPublisherCodecs(transceiver, 'Win32')).toBe(true);
      expect(setCodecPreferences).toHaveBeenCalledWith(codecs);
      setCodecPreferences.mockClear();
      expect(preferLowLatencyWindowsDesktopPublisherCodecs(transceiver, 'MacIntel')).toBe(false);
      expect(setCodecPreferences).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(globalThis, 'RTCRtpSender', {
        configurable: true,
        value: originalSender,
      });
    }
  });
});
