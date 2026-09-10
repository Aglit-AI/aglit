import { ReadableStream, TransformStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream ??= ReadableStream;
(globalThis as any).TransformStream ??= TransformStream;
(globalThis as any).MessageChannel ??= MessageChannel;
(globalThis as any).MessagePort ??= MessagePort;

const {
  buildRemoteDesktopWebRtcRoutePath,
  getCloudflareStreamFanout,
  parseWebRtcInputMessage,
  resolveWebRtcRequestAgentId,
} =
  require('./remote-desktop-webrtc-subrouter') as typeof import('./remote-desktop-webrtc-subrouter');

const request = (input: {
  bodyAgentId?: string;
  queryAgentId?: string;
  resolvedAgentId?: string;
}) =>
  ({
    body: input.bodyAgentId ? { agentId: input.bodyAgentId } : {},
    query: input.queryAgentId ? { agentId: input.queryAgentId } : {},
    resolvedAgent: input.resolvedAgentId
      ? {
          agentId: input.resolvedAgentId,
          subdomainHash: input.resolvedAgentId,
          isVerified: true,
        }
      : undefined,
  }) as any;

describe('resolveWebRtcRequestAgentId', () => {
  it('uses the scoped resolved agent when a stale root-agent body is submitted', () => {
    expect(
      resolveWebRtcRequestAgentId(
        request({
          bodyAgentId: 'root-agent',
          queryAgentId: 'aglit-agle-agent',
          resolvedAgentId: 'aglit-agle-agent',
        })
      )
    ).toBe('aglit-agle-agent');
  });

  it('preserves an explicit non-root body agent', () => {
    expect(
      resolveWebRtcRequestAgentId(
        request({
          bodyAgentId: 'custom-agent',
          queryAgentId: 'aglit-agle-agent',
          resolvedAgentId: 'aglit-agle-agent',
        })
      )
    ).toBe('custom-agent');
  });
});

describe('getCloudflareStreamFanout', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('returns WHEP playback metadata when Cloudflare Stream fanout is configured', () => {
    process.env.AGLIT_WEBRTC_MEDIA_FANOUT = 'cloudflare-stream';
    process.env.AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL = 'https://example.com/publish';
    process.env.AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL = 'https://example.com/playback';

    expect(getCloudflareStreamFanout({ streamType: 'desktop' })).toEqual({
      transport: 'cloudflare-stream-whep',
      playbackUrl: 'https://example.com/playback',
    });
  });

  it.each(['device-agle-iphone', 'device-agle-android'])(
    'does not substitute laptop playback for registered device %s',
    registeredDeviceId => {
      process.env.AGLIT_WEBRTC_MEDIA_FANOUT = 'cloudflare-stream';
      process.env.AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL = 'https://example.com/publish';
      process.env.AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL = 'https://example.com/playback';

      expect(
        getCloudflareStreamFanout({
          streamType: 'desktop',
          registeredDeviceId,
          workspaceId: 'workspace-1',
          primaryLaptopDeviceId: 'laptop-1',
        })
      ).toBeNull();
    }
  );

  it('does not use WHEP media fanout when viewer microphone audio is required', () => {
    process.env.AGLIT_WEBRTC_MEDIA_FANOUT = 'cloudflare-stream';
    process.env.AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL = 'https://example.com/publish';
    process.env.AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL = 'https://example.com/playback';

    expect(
      getCloudflareStreamFanout({ streamType: 'desktop', sendViewerMicrophoneAudio: true })
    ).toBeNull();
  });
});

describe('buildRemoteDesktopWebRtcRoutePath', () => {
  it('defaults to root-level /chats routes', () => {
    expect(
      buildRemoteDesktopWebRtcRoutePath(undefined, '/:sessionId/remote-desktop/webrtc/sessions')
    ).toBe('/chats/:sessionId/remote-desktop/webrtc/sessions');
  });

  it('supports mounting the same handlers inside the chats router', () => {
    expect(
      buildRemoteDesktopWebRtcRoutePath('', '/:sessionId/remote-desktop/webrtc/sessions')
    ).toBe('/:sessionId/remote-desktop/webrtc/sessions');
  });
});

describe('parseWebRtcInputMessage', () => {
  it('accepts a bounded repeat count for ordered key packets', () => {
    const target = {
      streamType: 'desktop',
      chatSessionId: 'session-1',
      streamId: 'display-1',
      webrtcSessionId: 'webrtc-1',
      displayId: 1,
    };

    expect(parseWebRtcInputMessage({ type: 'key', key: 'backspace', repeat: 12, target })).toEqual(
      expect.objectContaining({ type: 'key', key: 'backspace', repeat: 12 })
    );
    expect(
      parseWebRtcInputMessage({ type: 'key', key: 'backspace', repeat: 33, target })
    ).toBeNull();
  });

  it('preserves correlation and timing fields on authenticated HTTP fallback input', () => {
    const message = parseWebRtcInputMessage({
      type: 'type',
      text: 'hello',
      seq: 42,
      sentAt: 1_784_657_000_000,
      clientSentAtEpochMs: 1_784_657_000_010,
      inputDebugId: 'type-debug-42',
      target: {
        streamType: 'desktop',
        chatSessionId: 'chat-1',
        streamId: 'display-1',
        webrtcSessionId: 'webrtc-1',
        displayId: 1,
      },
    }) as any;

    expect(message).toMatchObject({
      type: 'type',
      text: 'hello',
      seq: 42,
      sentAt: 1_784_657_000_000,
      clientSentAtEpochMs: 1_784_657_000_010,
      inputDebugId: 'type-debug-42',
    });
  });

  it('does not copy unknown input fields', () => {
    const message = parseWebRtcInputMessage({
      type: 'focus',
      seq: 7,
      unknownRoutingField: 'must-not-cross',
      target: {
        streamType: 'desktop',
        chatSessionId: 'chat-1',
        streamId: 'display-1',
        webrtcSessionId: 'webrtc-1',
      },
    }) as any;

    expect(message.seq).toBe(7);
    expect(message.unknownRoutingField).toBeUndefined();
  });
});
