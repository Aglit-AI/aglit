import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  RemoteDesktopWebRtcService,
  getRemoteDesktopWebRtcIceServers,
  resolveRemoteDesktopWebRtcIceServersAsync,
} from './remote-desktop-webrtc-service';

describe('RemoteDesktopWebRtcService.createSession', () => {
  let service: RemoteDesktopWebRtcService;
  const agentId = 'agent-1';

  beforeEach(() => {
    jest.useRealTimers();
    service = new RemoteDesktopWebRtcService();
    for (const session of service.listSessionsSince(0)) {
      service.deleteSession(session.sessionId);
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_ICE_SERVERS_JSON;
    delete process.env.AGLIT_WEBRTC_ICE_SERVERS_JSON;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_STUN_URLS;
    delete process.env.AGLIT_WEBRTC_STUN_URLS;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_URLS;
    delete process.env.AGLIT_WEBRTC_TURN_URLS;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_USERNAME;
    delete process.env.AGLIT_WEBRTC_TURN_USERNAME;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_CREDENTIAL;
    delete process.env.AGLIT_WEBRTC_TURN_CREDENTIAL;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_REQUIRE_TURN;
  });

  it('creates distinct sessions for concurrent viewers on the same chat stream target', () => {
    const first = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });
    const second = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    expect(second.sessionId).not.toBe(first.sessionId);
  });

  it('creates distinct sessions even when only presentation labels change', () => {
    const first = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'browser',
      appId: 'com.google.Chrome',
      appName: 'Google Chrome',
      windowId: 'window-1',
      windowTitle: 'Docs',
    });
    const second = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'browser',
      appId: 'com.google.Chrome',
      appName: 'Chrome',
      windowId: 'window-1',
      windowTitle: 'Docs - Edited',
    });

    expect(second.sessionId).not.toBe(first.sessionId);
  });

  it('creates a distinct session when the target changes', () => {
    const first = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });
    const second = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 2,
    });

    expect(second.sessionId).not.toBe(first.sessionId);
  });

  it('emits each concurrent viewer session from listSessionsSince', () => {
    jest.useFakeTimers();
    const now = new Date('2026-04-24T12:00:00.000Z');
    jest.setSystemTime(now);

    const first = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });
    const initialDiscoverySince = first.createdAt;

    jest.advanceTimersByTime(1_000);

    const second = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    expect(second.sessionId).not.toBe(first.sessionId);

    const sessions = service.listSessionsSince(initialDiscoverySince);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.sessionId).toBe(second.sessionId);
    expect(sessions[0]?.discoveryUpdatedAt).toBe(second.discoveryUpdatedAt);
  });

  it('does not re-emit a discovered session just because event polling refreshed its heartbeat', () => {
    jest.useFakeTimers();
    const now = new Date('2026-04-24T12:00:00.000Z');
    jest.setSystemTime(now);

    const first = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });
    const initialDiscoverySince = first.createdAt;

    jest.advanceTimersByTime(1_000);

    const hostPoll = service.getEventsSince(first.sessionId, 0, 'host');
    expect(hostPoll?.session.sessionId).toBe(first.sessionId);

    const sessions = service.listSessionsSince(initialDiscoverySince);
    expect(sessions).toHaveLength(0);
  });

  it('keeps sessions alive across short startup or polling gaps', () => {
    jest.useFakeTimers();
    const now = new Date('2026-04-24T12:00:00.000Z');
    jest.setSystemTime(now);

    const first = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    jest.advanceTimersByTime(2 * 60 * 1000);

    const stillPresent = service.getSession(first.sessionId);
    expect(stillPresent?.sessionId).toBe(first.sessionId);
  });

  it('expires abandoned sessions after the extended ttl', () => {
    jest.useFakeTimers();
    const now = new Date('2026-04-24T12:00:00.000Z');
    jest.setSystemTime(now);

    const first = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    jest.advanceTimersByTime(10 * 60 * 1000 + 1);

    const expired = service.getSession(first.sessionId);
    expect(expired).toBeNull();
  });

  it('expires unanswered viewer sessions after host discovery is stale', () => {
    jest.useFakeTimers();
    const now = new Date('2026-04-24T12:00:00.000Z');
    jest.setSystemTime(now);

    const first = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'browser',
      windowId: 'tab-1',
    });

    jest.advanceTimersByTime(2 * 60 * 1000);
    expect(service.getSession(first.sessionId)?.sessionId).toBe(first.sessionId);

    jest.advanceTimersByTime(30 * 1000 + 1);

    const expired = service.getSession(first.sessionId);
    expect(expired).toBeNull();
  });

  it('stops advertising unanswered offered sessions after host discovery is stale', () => {
    jest.useFakeTimers();
    const now = new Date('2026-04-24T12:00:00.000Z');
    jest.setSystemTime(now);

    const first = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });
    service.setOffer(
      first.sessionId,
      'viewer',
      ['v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 96', 'a=ice-ufrag:viewer'].join('\r\n')
    );

    expect(service.listSessionsSince(0).map(entry => entry.sessionId)).toContain(first.sessionId);

    jest.advanceTimersByTime(2 * 60 * 1000 + 1);

    expect(service.getSession(first.sessionId)?.sessionId).toBe(first.sessionId);
    expect(service.listSessionsSince(0).map(entry => entry.sessionId)).not.toContain(
      first.sessionId
    );
  });

  it('emits host error events to the viewer event stream', () => {
    const session = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    const reported = service.reportError(session.sessionId, 'host', {
      message: 'Screen recording permission required.',
      code: 'screen-recording-permission-required',
      permission: 'screen-recording',
      recoverable: false,
    });

    expect(reported).not.toBeNull();

    const events = service.getEventsSince(session.sessionId, 0, 'viewer');
    expect(events?.events.some(event => event.type === 'error')).toBe(true);
    expect(events?.events.find(event => event.type === 'error')?.payload).toMatchObject({
      message: 'Screen recording permission required.',
      code: 'screen-recording-permission-required',
      permission: 'screen-recording',
      recoverable: false,
    });
  });

  it('does not drop same-millisecond signaling events when polling by timestamp cursor', () => {
    jest.useFakeTimers();
    const now = new Date('2026-04-24T12:00:00.000Z');
    jest.setSystemTime(now);

    const session = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    service.addIceCandidate(session.sessionId, 'host', {
      candidate: 'candidate:1 1 udp 1 127.0.0.1 1 typ host',
    });
    service.addIceCandidate(session.sessionId, 'host', {
      candidate: 'candidate:2 1 udp 1 127.0.0.1 2 typ host',
    });
    service.addIceCandidate(session.sessionId, 'host', {
      candidate: 'candidate:3 1 udp 1 127.0.0.1 3 typ host',
    });

    const firstPoll = service.getEventsSince(session.sessionId, 0, 'viewer');
    expect(
      firstPoll?.events.map(event => (event.payload as any)?.candidate?.candidate)
    ).toEqual([
      'candidate:1 1 udp 1 127.0.0.1 1 typ host',
      'candidate:2 1 udp 1 127.0.0.1 2 typ host',
      'candidate:3 1 udp 1 127.0.0.1 3 typ host',
    ]);

    const firstCursor = Math.max(...(firstPoll?.events ?? []).map(event => event.timestamp));

    service.addIceCandidate(session.sessionId, 'host', {
      candidate: 'candidate:4 1 udp 1 127.0.0.1 4 typ host',
    });

    const secondPoll = service.getEventsSince(session.sessionId, firstCursor, 'viewer');
    expect(
      secondPoll?.events.map(event => (event.payload as any)?.candidate?.candidate)
    ).toEqual([
      'candidate:4 1 udp 1 127.0.0.1 4 typ host',
    ]);
  });

  it('stops advertising sessions after a host startup error', () => {
    const session = service.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });
    service.setOffer(
      session.sessionId,
      'viewer',
      ['v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 96', 'a=ice-ufrag:viewer'].join('\r\n')
    );

    expect(service.listSessionsSince(0).map(entry => entry.sessionId)).toContain(session.sessionId);

    service.reportError(session.sessionId, 'host', {
      message: 'Native capture failed.',
      code: 'native_capture_failed',
      recoverable: true,
    });

    expect(service.listSessionsSince(0).map(entry => entry.sessionId)).not.toContain(
      session.sessionId
    );
    expect(
      service
        .getEventsSince(session.sessionId, 0, 'viewer')
        ?.events.some(event => event.type === 'error' && event.from === 'host')
    ).toBe(true);
  });

  it('does not reuse persisted sessions across a full process restart', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-rdw-'));
    const storageFilePath = path.join(tempRoot, 'remote-desktop-webrtc.json');

    const firstRuntime = new RemoteDesktopWebRtcService({
      storageFilePath,
      processStartedAt: 1_000,
    });
    const persisted = firstRuntime.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    const secondRuntime = new RemoteDesktopWebRtcService({
      storageFilePath,
      processStartedAt: 2_000,
    });

    expect(secondRuntime.getSession(persisted.sessionId)).toBeNull();

    const recreated = secondRuntime.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });
    expect(recreated.sessionId).not.toBe(persisted.sessionId);
  });

  it('does not drop a live in-memory session when storage is momentarily stale', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-rdw-'));
    const storageFilePath = path.join(tempRoot, 'remote-desktop-webrtc.json');
    const processStartedAt = 1_000;

    const runtime = new RemoteDesktopWebRtcService({
      storageFilePath,
      processStartedAt,
    });
    const session = runtime.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    fs.writeFileSync(
      storageFilePath,
      JSON.stringify({
        version: 2,
        ownerPid: process.pid,
        processStartedAt,
        sessions: {},
      }),
      'utf8'
    );

    expect(runtime.getSession(session.sessionId)?.sessionId).toBe(session.sessionId);
  });

  it('claims stale dedicated storage when the previous owner process is dead', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-rdw-'));
    const storageFilePath = path.join(tempRoot, 'remote-desktop-webrtc.json');
    const deadOwnerPid = 999_999_999;

    fs.writeFileSync(
      storageFilePath,
      JSON.stringify({
        version: 2,
        ownerPid: deadOwnerPid,
        processStartedAt: 1_000,
        sessions: {},
      }),
      'utf8'
    );

    const runtime = new RemoteDesktopWebRtcService({
      storageFilePath,
      processStartedAt: 2_000,
    });
    const session = runtime.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    const persisted = JSON.parse(fs.readFileSync(storageFilePath, 'utf8')) as {
      ownerPid?: number;
      sessions?: Record<string, unknown>;
    };
    expect(persisted.ownerPid).toBe(process.pid);
    expect(persisted.sessions?.[session.sessionId]).toBeTruthy();
  });

  it('claims stale unified storage when the previous owner process is dead', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-rdw-'));
    const remoteAccessJsonPath = path.join(tempRoot, 'remote-access.json');
    const deadOwnerPid = 999_999_999;

    fs.writeFileSync(
      remoteAccessJsonPath,
      JSON.stringify({
        'remote-desktop-webrtc': {
          version: 2,
          ownerPid: deadOwnerPid,
          processStartedAt: 1_000,
          sessions: {},
        },
        otherRemoteAccessState: { preserved: true },
      }),
      'utf8'
    );

    const runtime = new RemoteDesktopWebRtcService({
      processStartedAt: 2_000,
      userDataPath: tempRoot,
    });
    const session = runtime.createSession(agentId, 'chat-1', 'display-1', {
      streamType: 'desktop',
      displayId: 1,
    });

    const persisted = JSON.parse(fs.readFileSync(remoteAccessJsonPath, 'utf8')) as {
      'remote-desktop-webrtc'?: {
        ownerPid?: number;
        sessions?: Record<string, unknown>;
      };
      otherRemoteAccessState?: { preserved?: boolean };
    };
    expect(persisted['remote-desktop-webrtc']?.ownerPid).toBe(process.pid);
    expect(persisted['remote-desktop-webrtc']?.sessions?.[session.sessionId]).toBeTruthy();
    expect(persisted.otherRemoteAccessState?.preserved).toBe(true);
  });
});

describe('getRemoteDesktopWebRtcIceServers', () => {
  afterEach(() => {
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_ICE_SERVERS_JSON;
    delete process.env.AGLIT_WEBRTC_ICE_SERVERS_JSON;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_STUN_URLS;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_URLS;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_USERNAME;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_CREDENTIAL;
    delete process.env.AGLIT_CLOUDFLARE_TURN_KEY_ID;
    delete process.env.AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_REQUIRE_TURN;
  });

  it('uses the existing STUN default when no relay is configured', () => {
    expect(getRemoteDesktopWebRtcIceServers()).toEqual([{ urls: 'stun:stun.l.google.com:19302' }]);
  });

  it('accepts managed ICE server JSON and preserves TURN credentials', () => {
    process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_ICE_SERVERS_JSON = JSON.stringify([
      { urls: 'stun:stun.aglit.ai:3478' },
      {
        urls: ['turn:turn.aglit.ai:3478?transport=udp', 'turns:turn.aglit.ai:5349'],
        username: 'managed-user',
        credential: 'managed-secret',
      },
    ]);

    expect(getRemoteDesktopWebRtcIceServers()).toEqual([
      { urls: 'stun:stun.aglit.ai:3478' },
      {
        urls: ['turn:turn.aglit.ai:3478?transport=udp', 'turns:turn.aglit.ai:5349'],
        username: 'managed-user',
        credential: 'managed-secret',
      },
    ]);
  });

  it('builds a backward-compatible list from structured env variables', () => {
    process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_STUN_URLS = 'stun:stun.aglit.ai:3478';
    process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_URLS =
      'turn:turn.aglit.ai:3478?transport=udp,turns:turn.aglit.ai:5349';
    process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_USERNAME = 'managed-user';
    process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_CREDENTIAL = 'managed-secret';

    expect(getRemoteDesktopWebRtcIceServers()).toEqual([
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: ['stun:stun.aglit.ai:3478'] },
      {
        urls: ['turn:turn.aglit.ai:3478?transport=udp', 'turns:turn.aglit.ai:5349'],
        username: 'managed-user',
        credential: 'managed-secret',
      },
    ]);
  });
});

describe('resolveRemoteDesktopWebRtcIceServersAsync', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_ICE_SERVERS_JSON;
    delete process.env.AGLIT_WEBRTC_ICE_SERVERS_JSON;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_STUN_URLS;
    delete process.env.AGLIT_WEBRTC_STUN_URLS;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_URLS;
    delete process.env.AGLIT_WEBRTC_TURN_URLS;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_USERNAME;
    delete process.env.AGLIT_WEBRTC_TURN_USERNAME;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_CREDENTIAL;
    delete process.env.AGLIT_WEBRTC_TURN_CREDENTIAL;
    delete process.env.AGLIT_CLOUDFLARE_TURN_KEY_ID;
    delete process.env.AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN;
    delete process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_REQUIRE_TURN;
  });

  it('compacts worker-provided Cloudflare ICE servers for lower signaling churn', async () => {
    await expect(
      resolveRemoteDesktopWebRtcIceServersAsync([
        { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
        {
          urls: [
            'turn:turn.cloudflare.com:3478?transport=udp',
            'turn:turn.cloudflare.com:3478?transport=tcp',
            'turns:turn.cloudflare.com:5349?transport=tcp',
            'turn:turn.cloudflare.com:53?transport=udp',
            'turn:turn.cloudflare.com:80?transport=tcp',
            'turns:turn.cloudflare.com:443?transport=tcp',
          ],
          username: 'cf-user',
          credential: 'cf-secret',
        },
      ])
    ).resolves.toEqual([
      { urls: 'stun:stun.l.google.com:19302' },
      {
        urls: 'turn:turn.cloudflare.com:3478?transport=udp',
        username: 'cf-user',
        credential: 'cf-secret',
      },
      {
        urls: 'turns:turn.cloudflare.com:443?transport=tcp',
        username: 'cf-user',
        credential: 'cf-secret',
      },
    ]);
  });

  it('fails remote desktop WebRTC setup instead of falling back to STUN-only ICE', async () => {
    delete process.env.AGLIT_CLOUDFLARE_TURN_KEY_ID;
    delete process.env.AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN;
    process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_REQUIRE_TURN = '1';

    await expect(resolveRemoteDesktopWebRtcIceServersAsync()).rejects.toThrow(
      'Remote desktop WebRTC requires TURN'
    );
  });

  it('fails remote desktop WebRTC setup when configured Cloudflare TURN credentials are unusable', async () => {
    process.env.AGLIT_CLOUDFLARE_TURN_KEY_ID = 'missing-key';
    process.env.AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN = 'missing-token';
    jest.spyOn(global, 'fetch' as any).mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => '{"error":"cannot find specified key"}',
    } as Response);

    await expect(resolveRemoteDesktopWebRtcIceServersAsync()).rejects.toThrow(
      'Remote desktop WebRTC requires TURN'
    );
  });

  it('allows STUN-only ICE only when the remote desktop TURN requirement is explicitly disabled', async () => {
    process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_REQUIRE_TURN = '0';

    await expect(resolveRemoteDesktopWebRtcIceServersAsync()).resolves.toEqual([
      { urls: 'stun:stun.l.google.com:19302' },
    ]);
  });
});
