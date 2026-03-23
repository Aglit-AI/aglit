import { singleton } from 'tsyringe';

type WebRtcRole = 'host' | 'viewer';
type RemoteDesktopWebRtcStreamType = 'desktop' | 'app' | 'browser';

export interface RemoteDesktopWebRtcSessionTarget {
  streamType?: RemoteDesktopWebRtcStreamType;
  appId?: string;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
  displayId?: number | null;
}

export interface RemoteDesktopWebRtcSignalEvent {
  type: 'offer' | 'answer' | 'ice' | 'created';
  from: WebRtcRole;
  payload: unknown;
  timestamp: number;
}

interface RemoteDesktopWebRtcSession {
  sessionId: string;
  chatSessionId: string;
  streamId: string;
  target?: RemoteDesktopWebRtcSessionTarget;
  createdAt: number;
  updatedAt: number;
  offerSdp?: string;
  answerSdp?: string;
  hostCandidates: unknown[];
  viewerCandidates: unknown[];
  events: RemoteDesktopWebRtcSignalEvent[];
}

// Keep stale sessions short-lived so abandoned remote viewers do not leave
// capture loops running indefinitely.
const SESSION_TTL_MS = 90 * 1000;
const HMR_STATE_KEY = '__aglit_remote_desktop_webrtc_hmr_state__';

const randomId = (): string =>
  `rdw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

type RemoteDesktopWebRtcHmrState = {
  sessions: Map<string, RemoteDesktopWebRtcSession>;
};

const globalWithState = globalThis as typeof globalThis & {
  [HMR_STATE_KEY]?: RemoteDesktopWebRtcHmrState;
};

if (!globalWithState[HMR_STATE_KEY]) {
  globalWithState[HMR_STATE_KEY] = {
    sessions: new Map<string, RemoteDesktopWebRtcSession>(),
  };
}

@singleton()
export class RemoteDesktopWebRtcService {
  // Persist active WebRTC sessions across API HMR so in-flight viewers do not lose their session.
  private readonly sessions = globalWithState[HMR_STATE_KEY]!.sessions;

  private cleanupExpiredSessions(now = Date.now()): void {
    for (const [id, session] of this.sessions) {
      if (now - session.updatedAt > SESSION_TTL_MS) {
        this.sessions.delete(id);
      }
    }
  }

  createSession(
    chatSessionId: string,
    streamId: string,
    target?: RemoteDesktopWebRtcSessionTarget
  ): RemoteDesktopWebRtcSession {
    this.cleanupExpiredSessions();
    const now = Date.now();
    const session: RemoteDesktopWebRtcSession = {
      sessionId: randomId(),
      chatSessionId,
      streamId,
      target,
      createdAt: now,
      updatedAt: now,
      hostCandidates: [],
      viewerCandidates: [],
      events: [
        {
          type: 'created',
          from: 'viewer',
          payload: { streamId },
          timestamp: now,
        },
      ],
    };
    this.sessions.set(session.sessionId, session);
    return session;
  }

  getSession(sessionId: string): RemoteDesktopWebRtcSession | null {
    this.cleanupExpiredSessions();
    return this.sessions.get(sessionId) ?? null;
  }

  deleteSession(sessionId: string): RemoteDesktopWebRtcSession | null {
    const session = this.getSession(sessionId);
    if (!session) {
      return null;
    }
    this.sessions.delete(sessionId);
    return session;
  }

  setOffer(sessionId: string, from: WebRtcRole, sdp: string): RemoteDesktopWebRtcSession | null {
    const session = this.getSession(sessionId);
    if (!session) return null;
    session.offerSdp = sdp;
    session.updatedAt = Date.now();
    session.events.push({
      type: 'offer',
      from,
      payload: { sdp },
      timestamp: session.updatedAt,
    });
    return session;
  }

  setAnswer(sessionId: string, from: WebRtcRole, sdp: string): RemoteDesktopWebRtcSession | null {
    const session = this.getSession(sessionId);
    if (!session) return null;
    session.answerSdp = sdp;
    session.updatedAt = Date.now();
    session.events.push({
      type: 'answer',
      from,
      payload: { sdp },
      timestamp: session.updatedAt,
    });
    return session;
  }

  addIceCandidate(
    sessionId: string,
    from: WebRtcRole,
    candidate: unknown
  ): RemoteDesktopWebRtcSession | null {
    const session = this.getSession(sessionId);
    if (!session) return null;
    if (from === 'host') {
      session.hostCandidates.push(candidate);
    } else {
      session.viewerCandidates.push(candidate);
    }
    session.updatedAt = Date.now();
    session.events.push({
      type: 'ice',
      from,
      payload: { candidate },
      timestamp: session.updatedAt,
    });
    return session;
  }

  getEventsSince(
    sessionId: string,
    since: number,
    forRole: WebRtcRole
  ): { events: RemoteDesktopWebRtcSignalEvent[]; session: RemoteDesktopWebRtcSession } | null {
    const session = this.getSession(sessionId);
    if (!session) return null;

    // Viewer polling acts as a heartbeat for active sessions.
    // Do not refresh on host-only polling so abandoned viewers can expire quickly.
    if (forRole === 'viewer') {
      session.updatedAt = Date.now();
    }

    const oppositeRole: WebRtcRole = forRole === 'host' ? 'viewer' : 'host';
    const events = session.events.filter(
      event => event.timestamp > since && event.from === oppositeRole
    );
    return { events, session };
  }

  listSessionsForChat(
    chatSessionId: string,
    since: number
  ): Array<{
    sessionId: string;
    chatSessionId: string;
    streamId: string;
    createdAt: number;
    target?: RemoteDesktopWebRtcSessionTarget;
  }> {
    this.cleanupExpiredSessions();
    const threshold = Number.isFinite(since) ? since : 0;
    return Array.from(this.sessions.values())
      .filter(session => session.chatSessionId === chatSessionId && session.createdAt > threshold)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(session => ({
        sessionId: session.sessionId,
        chatSessionId: session.chatSessionId,
        streamId: session.streamId,
        createdAt: session.createdAt,
        target: session.target,
      }));
  }

  listSessionsSince(since: number): Array<{
    sessionId: string;
    chatSessionId: string;
    streamId: string;
    createdAt: number;
    target?: RemoteDesktopWebRtcSessionTarget;
  }> {
    this.cleanupExpiredSessions();
    const threshold = Number.isFinite(since) ? since : 0;
    return Array.from(this.sessions.values())
      .filter(session => session.createdAt > threshold)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(session => ({
        sessionId: session.sessionId,
        chatSessionId: session.chatSessionId,
        streamId: session.streamId,
        createdAt: session.createdAt,
        target: session.target,
      }));
  }
}
