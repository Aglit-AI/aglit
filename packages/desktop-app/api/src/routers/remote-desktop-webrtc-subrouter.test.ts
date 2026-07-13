import { ReadableStream, TransformStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream ??= ReadableStream;
(globalThis as any).TransformStream ??= TransformStream;
(globalThis as any).MessageChannel ??= MessageChannel;
(globalThis as any).MessagePort ??= MessagePort;

const {
  buildRemoteDesktopWebRtcRoutePath,
  getCloudflareStreamFanout,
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
    expect(buildRemoteDesktopWebRtcRoutePath('', '/:sessionId/remote-desktop/webrtc/sessions')).toBe(
      '/:sessionId/remote-desktop/webrtc/sessions'
    );
  });
});
