import * as fs from 'node:fs';
import * as path from 'node:path';
import { singleton } from 'tsyringe';

import { PathManager } from '../../../utils/path-manager';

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
  type: 'offer' | 'answer' | 'ice' | 'created' | 'error';
  from: WebRtcRole;
  payload: unknown;
  timestamp: number;
}

export interface RemoteDesktopWebRtcErrorPayload {
  message: string;
  code?: string;
  recoverable?: boolean;
  permission?: string;
  openedSettings?: boolean;
}

interface RemoteDesktopWebRtcSession {
  sessionId: string;
  chatSessionId: string;
  agentId?: string;
  streamId: string;
  target?: RemoteDesktopWebRtcSessionTarget;
  hostUfrag?: string;
  createdAt: number;
  updatedAt: number;
  discoveryUpdatedAt: number;
  offerSdp?: string;
  answerSdp?: string;
  hostCandidates: unknown[];
  viewerCandidates: unknown[];
  events: RemoteDesktopWebRtcSignalEvent[];
}

// Keep sessions alive long enough for slow host startup, transient polling
// gaps, dev-server restarts, and remote-task idle periods without tearing
// down active viewers. The desktop host/viewer both heartbeat through
// getEventsSince(), so truly abandoned sessions will still age out.
const SESSION_TTL_MS = 10 * 60 * 1000;
const SESSION_CREATE_DEDUPE_WINDOW_MS = 5 * 1000;
const HOST_DISCOVERY_PENDING_WINDOW_MS = 2 * 60 * 1000;
const SIGNALING_HEARTBEAT_PERSIST_INTERVAL_MS = 15 * 1000;
const HMR_STATE_KEY = '__aglit_remote_desktop_webrtc_hmr_state__';

const randomId = (): string =>
  `rdw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const isProcessAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  if (pid === process.pid) {
    return true;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (
      !!error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as NodeJS.ErrnoException).code === 'EPERM'
    );
  }
};

const parseIceUfragFromSdp = (sdp: string | undefined): string | null => {
  if (typeof sdp !== 'string' || sdp.length === 0) {
    return null;
  }
  const match = sdp.match(/^a=ice-ufrag:([^\r\n]+)$/m);
  if (!match || typeof match[1] !== 'string') {
    return null;
  }
  const value = match[1].trim();
  return value.length > 0 ? value : null;
};

const parseIceUfragFromCandidate = (candidate: unknown): string | null => {
  if (!candidate || typeof candidate !== 'object') {
    return null;
  }
  const record = candidate as Record<string, unknown>;
  const explicit =
    typeof record.usernameFragment === 'string' ? record.usernameFragment.trim() : '';
  if (explicit.length > 0) {
    return explicit;
  }
  const rawCandidate = typeof record.candidate === 'string' ? record.candidate : '';
  const match = rawCandidate.match(/\bufrag\s+([^\s]+)/i);
  if (!match || typeof match[1] !== 'string') {
    return null;
  }
  const value = match[1].trim();
  return value.length > 0 ? value : null;
};

type RemoteDesktopWebRtcHmrState = {
  sessions: Map<string, RemoteDesktopWebRtcSession>;
};

type PersistedRemoteDesktopWebRtcState = {
  version: 2;
  ownerPid: number;
  processStartedAt: number;
  sessions: Record<string, RemoteDesktopWebRtcSession>;
};

export interface RemoteDesktopWebRtcServiceOptions {
  storageFilePath?: string | null;
  processStartedAt?: number;
}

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
  private readonly storageFilePath: string | null;
  private readonly processStartedAt: number;
  private readonly explicitProcessStartedAt: boolean;

  constructor(options: RemoteDesktopWebRtcServiceOptions = {}) {
    this.explicitProcessStartedAt = options.processStartedAt !== undefined;
    this.processStartedAt = options.processStartedAt ?? Date.now();
    this.storageFilePath =
      options.storageFilePath !== undefined
        ? options.storageFilePath
        : process.env.NODE_ENV === 'test'
          ? null
          : path.join(PathManager.getUserDataPath(), 'remote-access', 'remote-desktop-webrtc.json');
  }

  private getEventKey(event: RemoteDesktopWebRtcSignalEvent): string {
    return `${event.timestamp}:${event.type}:${event.from}:${JSON.stringify(event.payload ?? null)}`;
  }

  private mergeSessions(
    base: RemoteDesktopWebRtcSession,
    incoming: RemoteDesktopWebRtcSession
  ): RemoteDesktopWebRtcSession {
    const eventMap = new Map<string, RemoteDesktopWebRtcSignalEvent>();
    for (const event of base.events) {
      eventMap.set(this.getEventKey(event), event);
    }
    for (const event of incoming.events) {
      eventMap.set(this.getEventKey(event), event);
    }

    const mergeCandidates = (left: unknown[], right: unknown[]): unknown[] => {
      const merged = new Map<string, unknown>();
      for (const candidate of left) {
        merged.set(JSON.stringify(candidate ?? null), candidate);
      }
      for (const candidate of right) {
        merged.set(JSON.stringify(candidate ?? null), candidate);
      }
      return Array.from(merged.values());
    };

    return {
      ...base,
      ...incoming,
      target: incoming.target ?? base.target,
      hostUfrag: incoming.hostUfrag ?? base.hostUfrag,
      offerSdp: incoming.offerSdp ?? base.offerSdp,
      answerSdp: incoming.answerSdp ?? base.answerSdp,
      updatedAt: Math.max(base.updatedAt, incoming.updatedAt),
      discoveryUpdatedAt: Math.max(
        typeof base.discoveryUpdatedAt === 'number' ? base.discoveryUpdatedAt : base.updatedAt,
        typeof incoming.discoveryUpdatedAt === 'number'
          ? incoming.discoveryUpdatedAt
          : incoming.updatedAt
      ),
      hostCandidates: mergeCandidates(base.hostCandidates, incoming.hostCandidates),
      viewerCandidates: mergeCandidates(base.viewerCandidates, incoming.viewerCandidates),
      events: Array.from(eventMap.values()).sort((a, b) => a.timestamp - b.timestamp),
    };
  }

  private loadSessionsFromDisk(): Map<string, RemoteDesktopWebRtcSession> {
    if (!this.storageFilePath) {
      return new Map(this.sessions);
    }

    try {
      if (!fs.existsSync(this.storageFilePath)) {
        return new Map();
      }
      const raw = fs.readFileSync(this.storageFilePath, 'utf8').trim();
      if (!raw) {
        return new Map();
      }
      const parsed = JSON.parse(raw) as Partial<PersistedRemoteDesktopWebRtcState>;
      if (
        parsed.version !== 2 ||
        typeof parsed.ownerPid !== 'number' ||
        typeof parsed.processStartedAt !== 'number'
      ) {
        return new Map();
      }
      const ownerPid = parsed.ownerPid;
      const samePid = ownerPid === process.pid;
      if (!samePid && !isProcessAlive(ownerPid)) {
        return new Map();
      }
      // API HMR can re-evaluate this singleton within the same PID, producing a fresh
      // constructor-time processStartedAt while the global session map is still valid.
      // Treat same-PID state as compatible so a newer generation does not clear sessions
      // that an older route closure just created.
      // Electron main and the API server are separate live processes in dev/prod. They
      // intentionally share this file-backed signaling store so the viewer-created
      // session can be picked up by the local WebRTC host bridge.
      if (samePid && parsed.processStartedAt !== this.processStartedAt) {
        if (this.explicitProcessStartedAt) {
          return new Map();
        }
        return new Map(this.sessions);
      }
      const entries =
        parsed &&
        typeof parsed === 'object' &&
        parsed.sessions &&
        typeof parsed.sessions === 'object'
          ? Object.entries(parsed.sessions)
          : [];
      return new Map(
        entries.filter((entry): entry is [string, RemoteDesktopWebRtcSession] => {
          const [sessionId, session] = entry;
          return (
            typeof sessionId === 'string' &&
            !!session &&
            typeof session === 'object' &&
            typeof (session as RemoteDesktopWebRtcSession).sessionId === 'string' &&
            typeof (session as RemoteDesktopWebRtcSession).chatSessionId === 'string' &&
            typeof (session as RemoteDesktopWebRtcSession).streamId === 'string'
          );
        })
      );
    } catch (error) {
      console.warn('⚠️ [RemoteDesktopWebRtcService] Failed to load persisted sessions:', error);
      return new Map(this.sessions);
    }
  }

  private persistSessionsToDisk(): void {
    if (!this.storageFilePath) {
      return;
    }

    try {
      fs.mkdirSync(path.dirname(this.storageFilePath), { recursive: true });
      const existing = this.loadSessionsFromDisk();
      const merged = new Map<string, RemoteDesktopWebRtcSession>();
      for (const [sessionId, session] of this.sessions) {
        const prior = merged.get(sessionId);
        const existingSession = existing.get(sessionId);
        merged.set(sessionId, this.mergeSessions(prior ?? existingSession ?? session, session));
      }

      const payload: PersistedRemoteDesktopWebRtcState = {
        version: 2,
        ownerPid: process.pid,
        processStartedAt: this.processStartedAt,
        sessions: Object.fromEntries(merged.entries()),
      };
      const tempPath = `${this.storageFilePath}.${process.pid}.${Date.now()}.tmp`;
      const serialized = JSON.stringify(payload, null, 2);
      fs.writeFileSync(tempPath, serialized, 'utf8');
      try {
        fs.renameSync(tempPath, this.storageFilePath);
      } catch (renameError) {
        fs.writeFileSync(this.storageFilePath, serialized, 'utf8');
        console.warn(
          '⚠️ [RemoteDesktopWebRtcService] Falling back to direct write after rename failure:',
          renameError
        );
      } finally {
        try {
          if (fs.existsSync(tempPath)) {
            fs.unlinkSync(tempPath);
          }
        } catch {
          // ignore temp cleanup failures
        }
      }
    } catch (error) {
      console.warn('⚠️ [RemoteDesktopWebRtcService] Failed to persist sessions:', error);
    }
  }

  private syncSessions(now = Date.now()): void {
    const diskSessions = this.loadSessionsFromDisk();
    this.sessions.clear();
    for (const [sessionId, session] of diskSessions) {
      this.sessions.set(sessionId, session);
    }
    this.cleanupExpiredSessions(now);
  }

  private normalizeTargetValue(value: string | number | null | undefined): string {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value);
    }
    if (typeof value === 'string') {
      return value.trim();
    }
    return '';
  }

  private targetsMatch(
    left?: RemoteDesktopWebRtcSessionTarget,
    right?: RemoteDesktopWebRtcSessionTarget
  ): boolean {
    return (
      this.normalizeTargetValue(left?.streamType) ===
        this.normalizeTargetValue(right?.streamType) &&
      this.normalizeTargetValue(left?.appId) === this.normalizeTargetValue(right?.appId) &&
      this.normalizeTargetValue(left?.windowId) === this.normalizeTargetValue(right?.windowId) &&
      this.normalizeTargetValue(left?.displayId) === this.normalizeTargetValue(right?.displayId)
    );
  }

  private findReusableSession(
    agentId: string,
    chatSessionId: string,
    streamId: string,
    target: RemoteDesktopWebRtcSessionTarget | undefined,
    now: number
  ): RemoteDesktopWebRtcSession | null {
    let newestMatch: RemoteDesktopWebRtcSession | null = null;
    for (const session of this.sessions.values()) {
      if (
        session.chatSessionId !== chatSessionId ||
        session.streamId !== streamId ||
        session.agentId !== agentId
      ) {
        continue;
      }
      if (
        session.offerSdp ||
        session.answerSdp ||
        session.hostCandidates.length > 0 ||
        session.viewerCandidates.length > 0
      ) {
        continue;
      }
      if (!this.targetsMatch(session.target, target)) {
        continue;
      }
      if (now - session.createdAt > SESSION_CREATE_DEDUPE_WINDOW_MS) {
        continue;
      }
      if (!newestMatch || session.createdAt > newestMatch.createdAt) {
        newestMatch = session;
      }
    }
    return newestMatch;
  }

  private cleanupExpiredSessions(now = Date.now()): void {
    let removed = false;
    for (const [id, session] of this.sessions) {
      if (now - session.updatedAt > SESSION_TTL_MS) {
        this.sessions.delete(id);
        removed = true;
      }
    }
    if (removed) {
      this.persistSessionsToDisk();
    }
  }

  private shouldAdvertiseForHostDiscovery(
    session: RemoteDesktopWebRtcSession,
    now = Date.now()
  ): boolean {
    if (session.answerSdp) {
      return false;
    }
    if (session.offerSdp) {
      return true;
    }
    return now - session.createdAt <= HOST_DISCOVERY_PENDING_WINDOW_MS;
  }

  createSession(
    agentId: string | null | undefined,
    chatSessionId: string,
    streamId: string,
    target?: RemoteDesktopWebRtcSessionTarget
  ): RemoteDesktopWebRtcSession {
    this.syncSessions();
    const now = Date.now();
    const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
    if (!normalizedAgentId) {
      throw new Error('agentId is required');
    }
    const reusableSession = this.findReusableSession(
      normalizedAgentId,
      chatSessionId,
      streamId,
      target,
      now
    );
    if (reusableSession) {
      reusableSession.updatedAt = now;
      reusableSession.discoveryUpdatedAt = now;
      this.persistSessionsToDisk();
      return reusableSession;
    }
    const session: RemoteDesktopWebRtcSession = {
      sessionId: randomId(),
      chatSessionId,
      agentId: normalizedAgentId,
      streamId,
      target,
      createdAt: now,
      updatedAt: now,
      discoveryUpdatedAt: now,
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
    this.persistSessionsToDisk();
    return session;
  }

  getSession(sessionId: string): RemoteDesktopWebRtcSession | null {
    this.syncSessions();
    return this.sessions.get(sessionId) ?? null;
  }

  deleteSession(sessionId: string): RemoteDesktopWebRtcSession | null {
    this.syncSessions();
    const session = this.sessions.get(sessionId) ?? null;
    if (!session) {
      return null;
    }
    this.sessions.delete(sessionId);
    this.persistSessionsToDisk();
    return session;
  }

  setOffer(sessionId: string, from: WebRtcRole, sdp: string): RemoteDesktopWebRtcSession | null {
    this.syncSessions();
    const session = this.sessions.get(sessionId) ?? null;
    if (!session) return null;
    session.offerSdp = sdp;
    session.updatedAt = Date.now();
    session.events.push({
      type: 'offer',
      from,
      payload: { sdp },
      timestamp: session.updatedAt,
    });
    this.persistSessionsToDisk();
    return session;
  }

  setAnswer(sessionId: string, from: WebRtcRole, sdp: string): RemoteDesktopWebRtcSession | null {
    this.syncSessions();
    const session = this.sessions.get(sessionId) ?? null;
    if (!session) return null;
    if (from === 'host') {
      const nextUfrag = parseIceUfragFromSdp(sdp);
      if (session.hostUfrag && nextUfrag && session.hostUfrag !== nextUfrag) {
        return session;
      }
      if (session.answerSdp) {
        return session;
      }
      if (nextUfrag) {
        session.hostUfrag = nextUfrag;
      }
    }
    session.answerSdp = sdp;
    session.updatedAt = Date.now();
    session.events.push({
      type: 'answer',
      from,
      payload: { sdp },
      timestamp: session.updatedAt,
    });
    this.persistSessionsToDisk();
    return session;
  }

  addIceCandidate(
    sessionId: string,
    from: WebRtcRole,
    candidate: unknown
  ): RemoteDesktopWebRtcSession | null {
    this.syncSessions();
    const session = this.sessions.get(sessionId) ?? null;
    if (!session) return null;
    if (from === 'host') {
      const candidateUfrag = parseIceUfragFromCandidate(candidate);
      if (session.hostUfrag && candidateUfrag && session.hostUfrag !== candidateUfrag) {
        return session;
      }
      if (!session.hostUfrag && candidateUfrag) {
        session.hostUfrag = candidateUfrag;
      }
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
    this.persistSessionsToDisk();
    return session;
  }

  reportError(
    sessionId: string,
    from: WebRtcRole,
    payload: RemoteDesktopWebRtcErrorPayload
  ): RemoteDesktopWebRtcSession | null {
    this.syncSessions();
    const session = this.sessions.get(sessionId) ?? null;
    if (!session) return null;
    session.updatedAt = Date.now();
    session.events.push({
      type: 'error',
      from,
      payload,
      timestamp: session.updatedAt,
    });
    this.persistSessionsToDisk();
    return session;
  }

  getEventsSince(
    sessionId: string,
    since: number,
    forRole: WebRtcRole
  ): { events: RemoteDesktopWebRtcSignalEvent[]; session: RemoteDesktopWebRtcSession } | null {
    this.syncSessions();
    const session = this.sessions.get(sessionId) ?? null;
    if (!session) return null;

    // Polling from either side is an activity heartbeat, but persisting every
    // poll creates disk churn exactly while WebRTC is trying to attach.
    const now = Date.now();
    if (now - session.updatedAt >= SIGNALING_HEARTBEAT_PERSIST_INTERVAL_MS) {
      session.updatedAt = now;
      this.persistSessionsToDisk();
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
    agentId?: string;
    streamId: string;
    createdAt: number;
    updatedAt: number;
    discoveryUpdatedAt: number;
    target?: RemoteDesktopWebRtcSessionTarget;
  }> {
    this.syncSessions();
    const threshold = Number.isFinite(since) ? since : 0;
    const now = Date.now();
    return Array.from(this.sessions.values())
      .filter(session => {
        const discoveryUpdatedAt =
          typeof session.discoveryUpdatedAt === 'number'
            ? session.discoveryUpdatedAt
            : session.updatedAt;
        return (
          session.chatSessionId === chatSessionId &&
          discoveryUpdatedAt > threshold &&
          this.shouldAdvertiseForHostDiscovery(session, now)
        );
      })
      .sort((a, b) => {
        const left = typeof a.discoveryUpdatedAt === 'number' ? a.discoveryUpdatedAt : a.updatedAt;
        const right = typeof b.discoveryUpdatedAt === 'number' ? b.discoveryUpdatedAt : b.updatedAt;
        return left - right;
      })
      .map(session => ({
        sessionId: session.sessionId,
        chatSessionId: session.chatSessionId,
        ...(session.agentId ? { agentId: session.agentId } : {}),
        streamId: session.streamId,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        discoveryUpdatedAt:
          typeof session.discoveryUpdatedAt === 'number'
            ? session.discoveryUpdatedAt
            : session.updatedAt,
        target: session.target,
      }));
  }

  listSessionsSince(since: number): Array<{
    sessionId: string;
    chatSessionId: string;
    agentId?: string;
    streamId: string;
    createdAt: number;
    updatedAt: number;
    discoveryUpdatedAt: number;
    target?: RemoteDesktopWebRtcSessionTarget;
  }> {
    this.syncSessions();
    const threshold = Number.isFinite(since) ? since : 0;
    const now = Date.now();
    return Array.from(this.sessions.values())
      .filter(session => {
        const discoveryUpdatedAt =
          typeof session.discoveryUpdatedAt === 'number'
            ? session.discoveryUpdatedAt
            : session.updatedAt;
        return discoveryUpdatedAt > threshold && this.shouldAdvertiseForHostDiscovery(session, now);
      })
      .sort((a, b) => {
        const left = typeof a.discoveryUpdatedAt === 'number' ? a.discoveryUpdatedAt : a.updatedAt;
        const right = typeof b.discoveryUpdatedAt === 'number' ? b.discoveryUpdatedAt : b.updatedAt;
        return left - right;
      })
      .map(session => ({
        sessionId: session.sessionId,
        chatSessionId: session.chatSessionId,
        ...(session.agentId ? { agentId: session.agentId } : {}),
        streamId: session.streamId,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        discoveryUpdatedAt:
          typeof session.discoveryUpdatedAt === 'number'
            ? session.discoveryUpdatedAt
            : session.updatedAt,
        target: session.target,
      }));
  }
}
