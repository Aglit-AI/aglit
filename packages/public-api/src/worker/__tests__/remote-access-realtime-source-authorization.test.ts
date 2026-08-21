import type { CloudflareRealtimeSessionRecord } from '../cloudflare-realtime-sfu';
import {
  authorizeRealtimeDataChannelSource,
  sameRealtimeTransportScope,
} from '../remote-access/realtime-source-authorization';

const record = (
  overrides: Partial<CloudflareRealtimeSessionRecord> = {}
): CloudflareRealtimeSessionRecord => ({
  realtimeSessionId: 'viewer-session',
  participantId: 'viewer',
  participantRole: 'viewer',
  participantSubject: 'user-1',
  deviceId: 'device-1',
  workspaceId: 'workspace-1',
  chatSessionId: 'chat-1',
  agentId: 'agent-1',
  streamId: 'display-1',
  createdAt: new Date(0).toISOString(),
  ...overrides,
});

describe('Realtime source authorization', () => {
  it('uses device and stream as the transport authorization scope', () => {
    expect(
      sameRealtimeTransportScope(
        record({ workspaceId: 'workspace-a', chatSessionId: 'chat-a' }),
        record({ workspaceId: 'workspace-b', chatSessionId: 'chat-b' })
      )
    ).toBe(true);
  });

  it('classifies a temporarily missing source as retryable instead of forbidden', () => {
    expect(authorizeRealtimeDataChannelSource({ source: null, subscriber: record() })).toEqual({
      allowed: false,
      code: 'source_missing',
      retryable: true,
      status: 409,
    });
  });

  it('allows a same-transport publisher source for a viewer', () => {
    expect(
      authorizeRealtimeDataChannelSource({
        source: record({ realtimeSessionId: 'publisher-session', participantRole: 'publisher' }),
        subscriber: record(),
      })
    ).toEqual({ allowed: true });
  });

  it('rejects a source on another device', () => {
    expect(
      authorizeRealtimeDataChannelSource({
        source: record({
          realtimeSessionId: 'publisher-session',
          participantRole: 'publisher',
          deviceId: 'device-2',
        }),
        subscriber: record(),
      })
    ).toMatchObject({ allowed: false, code: 'source_scope_mismatch', status: 403 });
  });
});
