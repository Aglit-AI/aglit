import { isRemoteClientLeaseRevoked } from '../../remote/remote-client-revocation-lease';
import { remoteClientRequestContext } from '../../remote/remote-client-request-context';
import { RemoteSessionService } from '../../remote/remote-session-service';
import * as fs from 'node:fs';
import { getLocalSdkAuthorizationHeaders } from '../../sdk/local-sdk-authorization';
import * as path from 'node:path';
import { container, singleton } from 'tsyringe';

import { PathManager } from '../../../utils/path-manager';
import { FileStorageManager } from '../file-storage-manager';

type WebRtcRole = 'host' | 'viewer';
type RemoteDesktopWebRtcStreamType = 'desktop' | 'app' | 'browser';

type SupervisorRoutingState = {
  activeGenerationId: string | null;
};

type WebRtcSessionRoutingKeys = {
  sessionId: string;
  chatSessionId: string;
  streamId: string;
};

export interface RemoteDesktopWebRtcIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
  credentialType?: 'password' | 'oauth';
}

export interface RemoteDesktopWebRtcSessionTarget {
  registeredDeviceId?: string;
  attachmentOwnerKey?: string;
  primaryLaptopDeviceId?: string;
  streamType?: RemoteDesktopWebRtcStreamType;
  appId?: string;
  /** Native process pinned by the admitted app adapter, never a caller-selected PID. */
  appProcessId?: number;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
  displayId?: number | null;
  captureSpeakerAudio?: boolean;
  sendViewerMicrophoneAudio?: boolean;
  fanoutOnly?: boolean;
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
  viewerEmail?: string;
  remoteClientSessionId?: string;
  chatSessionId: string;
  employeeId?: string;
  streamId: string;
  target?: RemoteDesktopWebRtcSessionTarget;
  iceServers?: RemoteDesktopWebRtcIceServer[];
  hostUfrag?: string;
  createdAt: number;
  updatedAt: number;
  discoveryUpdatedAt: number;
  hostLastSeenAt?: number;
  viewerLastSeenAt?: number;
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
const ANSWERED_SESSION_VIEWER_IDLE_TTL_MS = 2 * 60 * 1000;
const VIEWER_HEARTBEAT_PERSIST_INTERVAL_MS = 5 * 1000;

const HOST_DISCOVERY_PENDING_WINDOW_MS = 2 * 60 * 1000;
const UNANSWERED_SESSION_VIEWER_IDLE_TTL_MS = HOST_DISCOVERY_PENDING_WINDOW_MS + 30 * 1000;
const SIGNALING_HEARTBEAT_PERSIST_INTERVAL_MS = 15 * 1000;
const DISK_SESSION_CACHE_TTL_MS = 100;
const HMR_STATE_KEY = '__aglit_remote_desktop_webrtc_hmr_state__';

// Unified storage (FileStorageManager) coordinates for remote/E2E-related webrtc signaling state.
// Using the same storage abstraction as remote-session-service so there is no ad-hoc plaintext
// remote-desktop-webrtc.json separate from the db files that back E2E remote access flows.
// The legacy dedicated file path (if present) is read once for migration then unlinked.
const WEBRTC_STORAGE_DB = 'remote-access';
const WEBRTC_STORAGE_KEY = 'remote-desktop-webrtc';
const DEFAULT_WEBRTC_ICE_SERVERS: RemoteDesktopWebRtcIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
];
const CLOUDFLARE_TURN_CREDENTIAL_TIMEOUT_MS = 8000;
const SUPERVISOR_ROUTING_STATUS_TTL_MS = 500;

let supervisorRoutingStatusCache: {
  fetchedAt: number;
  state: SupervisorRoutingState | null;
} | null = null;

const randomId = (): string =>
  `rdw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const currentRuntimeGenerationId = (): string | null => {
  const generationId = process.env.AGLIT_DEPLOY_GENERATION_ID?.trim();
  return generationId || null;
};

const writeJsonFileAtomicSync = (filePath: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
  const serialized = JSON.stringify(value, null, 2);
  fs.writeFileSync(tempPath, serialized, 'utf8');
  try {
    fs.renameSync(tempPath, filePath);
  } catch (renameError) {
    fs.writeFileSync(filePath, serialized, 'utf8');
    console.warn(
      '⚠️ [RemoteDesktopWebRtcService] Falling back to direct write after atomic rename failure:',
      renameError
    );
  } finally {
    try {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    } catch {
      // Best-effort temp cleanup.
    }
  }
};

const shouldFilterBySupervisorGeneration = (): boolean =>
  process.env.AGLIT_SUPERVISED_GENERATION === '1' && Boolean(currentRuntimeGenerationId());

const fetchSupervisorRoutingState = async (): Promise<SupervisorRoutingState | null> => {
  const now = Date.now();
  if (
    supervisorRoutingStatusCache &&
    now - supervisorRoutingStatusCache.fetchedAt < SUPERVISOR_ROUTING_STATUS_TTL_MS
  ) {
    return supervisorRoutingStatusCache.state;
  }

  const supervisorPort = Number.parseInt(process.env.AGLIT_RUNTIME_SUPERVISOR_PORT || '49118', 10);
  const supervisorHost = process.env.AGLIT_RUNTIME_SUPERVISOR_HOST || '127.0.0.1';
  if (!Number.isFinite(supervisorPort) || supervisorPort <= 0) {
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 750);
  timeout.unref?.();
  try {
    const response = await fetch(
      `http://${supervisorHost}:${supervisorPort}/__aglit/deploy/status`,
      {
        signal: controller.signal,
        headers: { Accept: 'application/json', ...getLocalSdkAuthorizationHeaders() },
      }
    );
    if (!response.ok) {
      supervisorRoutingStatusCache = { fetchedAt: now, state: null };
      return null;
    }
    const payload = (await response.json()) as {
      supervisor?: {
        activeGenerationId?: unknown;
      };
    };
    const state: SupervisorRoutingState = {
      activeGenerationId:
        typeof payload.supervisor?.activeGenerationId === 'string'
          ? payload.supervisor.activeGenerationId
          : null,
    };
    supervisorRoutingStatusCache = { fetchedAt: now, state };
    return state;
  } catch {
    supervisorRoutingStatusCache = { fetchedAt: now, state: null };
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

export const filterWebRtcSessionsForCurrentRuntimeGeneration = async <
  T extends WebRtcSessionRoutingKeys,
>(
  sessions: T[]
): Promise<T[]> => {
  if (!shouldFilterBySupervisorGeneration()) {
    return sessions;
  }
  const currentGeneration = currentRuntimeGenerationId();
  if (!currentGeneration) {
    return sessions;
  }
  const supervisor = await fetchSupervisorRoutingState();
  if (!supervisor) {
    return sessions;
  }
  return supervisor.activeGenerationId === currentGeneration ? sessions : [];
};

const splitDelimitedEnvList = (value: string | undefined): string[] =>
  typeof value === 'string'
    ? value
        .split(/[\n,]/)
        .map(entry => entry.trim())
        .filter(Boolean)
    : [];

const isValidIceServerUrl = (url: string): boolean => /^(stun|stuns|turn|turns):/i.test(url);

const normalizeIceUrls = (urls: unknown): string | string[] | null => {
  if (typeof urls === 'string') {
    const value = urls.trim();
    return isValidIceServerUrl(value) ? value : null;
  }
  if (!Array.isArray(urls)) {
    return null;
  }
  const normalized = urls
    .filter((url): url is string => typeof url === 'string')
    .map(url => url.trim())
    .filter(isValidIceServerUrl);
  if (normalized.length === 0) {
    return null;
  }
  return normalized;
};

const normalizeIceServer = (server: unknown): RemoteDesktopWebRtcIceServer | null => {
  if (!server || typeof server !== 'object') {
    return null;
  }
  const record = server as Record<string, unknown>;
  const urls = normalizeIceUrls(record.urls);
  if (!urls) {
    return null;
  }
  const normalized: RemoteDesktopWebRtcIceServer = { urls };
  if (typeof record.username === 'string' && record.username.length > 0) {
    normalized.username = record.username;
  }
  if (typeof record.credential === 'string' && record.credential.length > 0) {
    normalized.credential = record.credential;
  }
  if (record.credentialType === 'oauth' || record.credentialType === 'password') {
    normalized.credentialType = record.credentialType;
  }
  return normalized;
};

const iceServerHasTurnUrl = (server: RemoteDesktopWebRtcIceServer): boolean => {
  const urls = typeof server.urls === 'string' ? [server.urls] : server.urls;
  return urls.some(url => /^turns?:/i.test(url));
};

const isRemoteDesktopTurnRequired = (): boolean =>
  process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_REQUIRE_TURN === '1';

const hasCloudflareTurnProviderConfigured = (): boolean =>
  Boolean(
    process.env.AGLIT_CLOUDFLARE_TURN_KEY_ID?.trim() &&
    process.env.AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN?.trim()
  );

const iceServerUrls = (server: RemoteDesktopWebRtcIceServer): string[] =>
  typeof server.urls === 'string' ? [server.urls] : server.urls;

const isCloudflareStunUrl = (url: string): boolean =>
  /^stuns?:/i.test(url) && /(?:^|:)stun\.cloudflare\.com|(?:^|:)turn\.cloudflare\.com/i.test(url);

const isTurnUrl = (url: string): boolean => /^turns?:/i.test(url);

const cloudflareTurnUrlPriority = (url: string): number => {
  const isUdp = /transport=udp/i.test(url) || !/transport=tcp/i.test(url);
  const isTcp = /transport=tcp/i.test(url);
  if (isUdp && /:3478\b/i.test(url)) {
    return 0;
  }
  if (isTcp && /:443\b/i.test(url)) {
    return 1;
  }
  if (isTcp && /:5349\b/i.test(url)) {
    return 2;
  }
  if (isTcp && /:80\b/i.test(url)) {
    return 3;
  }
  if (isTcp && /:3478\b/i.test(url)) {
    return 4;
  }
  return 5;
};

const compactWorkerIceServers = (
  iceServers: readonly RemoteDesktopWebRtcIceServer[]
): RemoteDesktopWebRtcIceServer[] => {
  const stunServers = iceServers
    .map(server => ({
      ...server,
      urls: iceServerUrls(server).filter(url => /^stuns?:/i.test(url) && !isCloudflareStunUrl(url)),
    }))
    .filter(server => server.urls.length > 0)
    .map(server => ({
      ...server,
      urls: server.urls.length === 1 ? server.urls[0] : server.urls,
    }));

  const turnEntries = iceServers.flatMap((server, serverIndex) =>
    iceServerUrls(server)
      .filter(isTurnUrl)
      .map((url, urlIndex) => ({ server, url, serverIndex, urlIndex }))
  );
  const uniqueTurnEntries = turnEntries.filter(
    (entry, index, entries) => entries.findIndex(candidate => candidate.url === entry.url) === index
  );
  uniqueTurnEntries.sort((left, right) => {
    const priorityDelta =
      cloudflareTurnUrlPriority(left.url) - cloudflareTurnUrlPriority(right.url);
    if (priorityDelta !== 0) {
      return priorityDelta;
    }
    const serverDelta = left.serverIndex - right.serverIndex;
    if (serverDelta !== 0) {
      return serverDelta;
    }
    return left.urlIndex - right.urlIndex;
  });

  const compactTurnServers = uniqueTurnEntries.slice(0, 2).map(entry => ({
    urls: entry.url,
    ...(entry.server.username ? { username: entry.server.username } : {}),
    ...(entry.server.credential ? { credential: entry.server.credential } : {}),
    ...(entry.server.credentialType ? { credentialType: entry.server.credentialType } : {}),
  }));

  const hasStun = stunServers.length > 0;
  return cloneIceServers([
    ...(hasStun ? stunServers : DEFAULT_WEBRTC_ICE_SERVERS),
    ...compactTurnServers,
  ]);
};

const cloneIceServers = (
  iceServers: readonly RemoteDesktopWebRtcIceServer[]
): RemoteDesktopWebRtcIceServer[] =>
  iceServers.map(server => ({
    urls: Array.isArray(server.urls) ? [...server.urls] : server.urls,
    ...(server.username ? { username: server.username } : {}),
    ...(server.credential ? { credential: server.credential } : {}),
    ...(server.credentialType ? { credentialType: server.credentialType } : {}),
  }));

const parseIceServersJson = (value: string | undefined): RemoteDesktopWebRtcIceServer[] | null => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) {
      console.warn(
        '[RemoteDesktopWebRtcService] Ignoring ICE server JSON because it is not an array'
      );
      return null;
    }
    const normalized = parsed
      .map(normalizeIceServer)
      .filter(Boolean) as RemoteDesktopWebRtcIceServer[];
    if (normalized.length === 0) {
      console.warn(
        '[RemoteDesktopWebRtcService] Ignoring ICE server JSON because no valid ICE server URLs remained'
      );
      return null;
    }
    return normalized;
  } catch (error) {
    console.warn('[RemoteDesktopWebRtcService] Ignoring invalid ICE server JSON:', error);
    return null;
  }
};

export const getRemoteDesktopWebRtcIceServers = (): RemoteDesktopWebRtcIceServer[] => {
  const jsonConfigured =
    parseIceServersJson(process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_ICE_SERVERS_JSON) ??
    parseIceServersJson(process.env.AGLIT_WEBRTC_ICE_SERVERS_JSON);
  if (jsonConfigured) {
    return cloneIceServers(jsonConfigured);
  }

  const stunUrls = [
    ...splitDelimitedEnvList(process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_STUN_URLS),
    ...splitDelimitedEnvList(process.env.AGLIT_WEBRTC_STUN_URLS),
  ].filter(isValidIceServerUrl);
  const turnUrls = [
    ...splitDelimitedEnvList(process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_URLS),
    ...splitDelimitedEnvList(process.env.AGLIT_WEBRTC_TURN_URLS),
  ].filter(isValidIceServerUrl);
  const turnUsername =
    process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_USERNAME ?? process.env.AGLIT_WEBRTC_TURN_USERNAME;
  const turnCredential =
    process.env.AGLIT_REMOTE_DESKTOP_WEBRTC_TURN_CREDENTIAL ??
    process.env.AGLIT_WEBRTC_TURN_CREDENTIAL;

  const configured: RemoteDesktopWebRtcIceServer[] = [
    ...(stunUrls.length > 0 ? [{ urls: stunUrls }] : []),
    ...(turnUrls.length > 0 && turnUsername && turnCredential
      ? [
          {
            urls: turnUrls,
            username: turnUsername,
            credential: turnCredential,
          },
        ]
      : []),
  ];

  return configured.length > 0
    ? cloneIceServers([...DEFAULT_WEBRTC_ICE_SERVERS, ...configured])
    : cloneIceServers(DEFAULT_WEBRTC_ICE_SERVERS);
};

const fetchCloudflareTurnIceServers = async (): Promise<RemoteDesktopWebRtcIceServer[] | null> => {
  const keyId = process.env.AGLIT_CLOUDFLARE_TURN_KEY_ID?.trim();
  const apiToken = process.env.AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN?.trim();
  if (!keyId || !apiToken) {
    return null;
  }

  const ttlSeconds = Number.parseInt(process.env.AGLIT_CLOUDFLARE_TURN_TTL_SECONDS || '', 10);
  const ttl = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : 3600;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CLOUDFLARE_TURN_CREDENTIAL_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(
        keyId
      )}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl }),
        signal: controller.signal,
      }
    );
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      console.warn('[RemoteDesktopWebRtcService] Failed to generate Cloudflare TURN credentials', {
        status: response.status,
        body: body.slice(0, 300),
      });
      return null;
    }
    const payload = (await response.json().catch(() => null)) as { iceServers?: unknown } | null;
    const iceServers = Array.isArray(payload?.iceServers)
      ? (payload.iceServers
          .map(normalizeIceServer)
          .filter(Boolean) as RemoteDesktopWebRtcIceServer[])
      : [];
    return iceServers.length > 0 ? cloneIceServers(iceServers) : null;
  } catch (error) {
    console.warn('[RemoteDesktopWebRtcService] Unable to generate Cloudflare TURN credentials', {
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

export const summarizeRemoteDesktopWebRtcIceServers = (
  iceServers: readonly RemoteDesktopWebRtcIceServer[]
): Array<Record<string, unknown>> =>
  iceServers.map(server => ({
    urls: server.urls,
    hasUsername: Boolean(server.username),
    hasCredential: Boolean(server.credential),
    credentialType: server.credentialType ?? null,
  }));

export const resolveRemoteDesktopWebRtcIceServers = (
  candidateIceServers?: unknown
): RemoteDesktopWebRtcIceServer[] => {
  if (Array.isArray(candidateIceServers)) {
    const normalized = candidateIceServers
      .map(normalizeIceServer)
      .filter(Boolean) as RemoteDesktopWebRtcIceServer[];
    if (normalized.length > 0) {
      return compactWorkerIceServers(normalized);
    }
  }
  return getRemoteDesktopWebRtcIceServers();
};

export const resolveRemoteDesktopWebRtcIceServersAsync = async (
  candidateIceServers?: unknown
): Promise<RemoteDesktopWebRtcIceServer[]> => {
  if (Array.isArray(candidateIceServers)) {
    const normalized = candidateIceServers
      .map(normalizeIceServer)
      .filter(Boolean) as RemoteDesktopWebRtcIceServer[];
    if (normalized.length > 0) {
      return compactWorkerIceServers(normalized);
    }
  }

  const configured = getRemoteDesktopWebRtcIceServers();
  if (configured.some(iceServerHasTurnUrl)) {
    return configured;
  }

  const cloudflareIceServers = await fetchCloudflareTurnIceServers();
  if (cloudflareIceServers) {
    return compactWorkerIceServers(cloudflareIceServers);
  }

  if (isRemoteDesktopTurnRequired() || hasCloudflareTurnProviderConfigured()) {
    throw new Error(
      'Remote desktop WebRTC requires TURN, but no TURN ICE servers could be resolved'
    );
  }

  return configured;
};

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

const summarizeSdpForDiagnostics = (sdp: string): Record<string, unknown> => ({
  length: sdp.length,
  hasVideo: /\r?\nm=video\s/i.test(sdp),
  hasDataChannel: /\r?\nm=application\s/i.test(sdp),
  hasIceUfrag: Boolean(parseIceUfragFromSdp(sdp)),
  hasCandidateLines: /\r?\na=candidate:/i.test(sdp),
});

const summarizeIceCandidateForDiagnostics = (candidate: unknown): Record<string, unknown> => {
  if (!candidate || typeof candidate !== 'object') {
    return { hasCandidate: false };
  }
  const record = candidate as Record<string, unknown>;
  const rawCandidate = typeof record.candidate === 'string' ? record.candidate : '';
  const typeMatch = rawCandidate.match(/\btyp\s+([^\s]+)/i);
  const protocolMatch = rawCandidate.match(/\s(udp|tcp)\s/i);
  const tcpTypeMatch = rawCandidate.match(/\btcptype\s+([^\s]+)/i);
  const sdpMid = typeof record.sdpMid === 'string' ? record.sdpMid : null;
  const sdpMLineIndex =
    typeof record.sdpMLineIndex === 'number' && Number.isFinite(record.sdpMLineIndex)
      ? record.sdpMLineIndex
      : null;

  return {
    hasCandidate: rawCandidate.length > 0,
    candidateType: typeMatch?.[1] ?? null,
    protocol: protocolMatch?.[1]?.toLowerCase() ?? null,
    tcpType: tcpTypeMatch?.[1] ?? null,
    sdpMid,
    sdpMLineIndex,
    hasUsernameFragment: Boolean(parseIceUfragFromCandidate(candidate)),
  };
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
  userDataPath?: string;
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
  private readonly explicitStorageFilePath: boolean;
  private readonly processStartedAt: number;
  private readonly explicitProcessStartedAt: boolean;
  private readonly userDataPath: string;
  private readonly storageManager: FileStorageManager;
  private diskSessionCache: {
    loadedAt: number;
    mtimeMs: number;
    size: number;
    sessions: Map<string, RemoteDesktopWebRtcSession>;
  } | null = null;

  constructor(options: RemoteDesktopWebRtcServiceOptions = {}) {
    this.explicitProcessStartedAt = options.processStartedAt !== undefined;
    this.processStartedAt = options.processStartedAt ?? Date.now();
    this.explicitStorageFilePath = options.storageFilePath !== undefined;
    this.userDataPath = options.userDataPath ?? PathManager.getUserDataPath();
    this.storageFilePath =
      options.storageFilePath !== undefined
        ? options.storageFilePath
        : process.env.NODE_ENV === 'test' && options.userDataPath === undefined
          ? null
          : path.join(this.userDataPath, 'remote-access', 'remote-desktop-webrtc.json');
    this.storageManager = this.resolveStorageManagerSafe();
    container.resolve(RemoteSessionService).onClientRevoked(summary => {
      const active = new Set(summary.sessions.filter(session => session.status === 'active').map(session => session.sessionId));
      this.syncSessions();
      for (const session of this.sessions.values()) {
        if (session.remoteClientSessionId && !active.has(session.remoteClientSessionId)) this.deleteSession(session.sessionId);
      }
    });
    if (this.explicitProcessStartedAt) {
      this.sessions.clear();
    }
  }

  private resolveStorageManagerSafe(): FileStorageManager {
    try {
      return container.resolve(FileStorageManager);
    } catch {
      return new FileStorageManager();
    }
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
      hostLastSeenAt: Math.max(base.hostLastSeenAt ?? 0, incoming.hostLastSeenAt ?? 0) || undefined,
      viewerLastSeenAt:
        Math.max(base.viewerLastSeenAt ?? 0, incoming.viewerLastSeenAt ?? 0) || undefined,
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

  private getWebrtcStorageDbPath(): string {
    const normalized = WEBRTC_STORAGE_DB.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
    return path.join(this.userDataPath, `${normalized}.json`);
  }

  private claimStalePersistedOwner(reason: string, dbPath?: string): void {
    this.diskSessionCache = null;
    const payload: PersistedRemoteDesktopWebRtcState = {
      version: 2,
      ownerPid: process.pid,
      processStartedAt: this.processStartedAt,
      sessions: {},
    };

    try {
      if (this.explicitStorageFilePath && this.storageFilePath) {
        writeJsonFileAtomicSync(this.storageFilePath, payload);
        return;
      }

      const targetDbPath = dbPath ?? this.getWebrtcStorageDbPath();
      let dbContent: Record<string, unknown> = {};
      try {
        if (fs.existsSync(targetDbPath)) {
          const raw = fs.readFileSync(targetDbPath, 'utf8').trim();
          dbContent = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        }
      } catch (readError) {
        console.warn(
          '[RemoteDesktopWebRtcService] Failed to read storage while claiming stale webrtc owner:',
          readError
        );
      }
      dbContent[WEBRTC_STORAGE_KEY] = payload;
      writeJsonFileAtomicSync(targetDbPath, dbContent);
      console.warn('[RemoteDesktopWebRtcService] Claimed stale persisted WebRTC owner', {
        reason,
        ownerPid: payload.ownerPid,
      });
    } catch (error) {
      console.warn('[RemoteDesktopWebRtcService] Failed to claim stale persisted WebRTC owner:', {
        reason,
        error,
      });
    }
  }

  private async migrateWebrtcStateToStorage(
    parsed: PersistedRemoteDesktopWebRtcState | null
  ): Promise<void> {
    if (!parsed || !this.storageFilePath) return;
    try {
      await this.storageManager.put(WEBRTC_STORAGE_DB, WEBRTC_STORAGE_KEY, parsed);
      try {
        if (fs.existsSync(this.storageFilePath)) {
          fs.unlinkSync(this.storageFilePath);
          console.log(
            '[RemoteDesktopWebRtcService] Migrated webrtc signaling state from legacy plaintext remote-desktop-webrtc.json into unified FileStorageManager. Legacy file removed.'
          );
        }
      } catch (unlinkErr) {
        console.warn(
          '[RemoteDesktopWebRtcService] Migrated webrtc state but failed to unlink legacy file:',
          unlinkErr
        );
      }
    } catch (putErr) {
      console.warn(
        '[RemoteDesktopWebRtcService] Failed to migrate webrtc state into storage:',
        putErr
      );
    }
  }

  private loadSessionsFromDisk(): Map<string, RemoteDesktopWebRtcSession> {
    // Explicit storageFilePath provided (unit tests, overrides): use dedicated file exactly as before.
    // This keeps the "does not reuse across process restart" test using its temp file unchanged.
    if (this.explicitStorageFilePath && this.storageFilePath) {
      if (!this.storageFilePath) {
        return new Map(this.sessions);
      }
      try {
        let stat: fs.Stats;
        try {
          stat = fs.statSync(this.storageFilePath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
            this.diskSessionCache = null;
            return new Map();
          }
          throw error;
        }
        const now = Date.now();
        if (
          this.diskSessionCache &&
          this.diskSessionCache.mtimeMs === stat.mtimeMs &&
          this.diskSessionCache.size === stat.size
        ) {
          this.diskSessionCache.loadedAt = now;
          return new Map(this.diskSessionCache.sessions);
        }
        if (
          this.diskSessionCache &&
          now - this.diskSessionCache.loadedAt < DISK_SESSION_CACHE_TTL_MS
        ) {
          return new Map(this.diskSessionCache.sessions);
        }
        if (!stat.isFile()) {
          this.diskSessionCache = null;
          return new Map();
        }
        const raw = fs.readFileSync(this.storageFilePath, 'utf8').trim();
        if (!raw) {
          this.diskSessionCache = {
            loadedAt: now,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            sessions: new Map(),
          };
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
          this.claimStalePersistedOwner('explicit-storage-dead-owner');
          return new Map();
        }
        if (
          samePid &&
          parsed.processStartedAt !== this.processStartedAt &&
          this.explicitProcessStartedAt
        ) {
          return new Map();
        }
        const entries =
          parsed &&
          typeof parsed === 'object' &&
          parsed.sessions &&
          typeof parsed.sessions === 'object'
            ? Object.entries(parsed.sessions)
            : [];
        const loadedSessions = new Map(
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
        this.diskSessionCache = {
          loadedAt: now,
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          sessions: new Map(loadedSessions),
        };
        return loadedSessions;
      } catch (error) {
        console.warn(
          '⚠️ [RemoteDesktopWebRtcService] Failed to load persisted sessions (explicit path):',
          error
        );
        return new Map(this.sessions);
      }
    }

    // Normal (prod/dev) path: prefer unified FileStorageManager-backed state (no separate plaintext file).
    // Fall back to reading legacy dedicated file (if present at default path), migrate it into storage,
    // then unlink the ad-hoc remote-desktop-webrtc.json. Load from storage db json directly for sync callers.
    if (!this.storageFilePath) {
      return new Map(this.sessions);
    }

    try {
      // Legacy dedicated file present? Read it (for cross-proc/HMR compat + migration), then migrate.
      if (fs.existsSync(this.storageFilePath)) {
        const now0 = Date.now();
        const rawLegacy = fs.readFileSync(this.storageFilePath, 'utf8').trim();
        if (rawLegacy) {
          try {
            const parsedLegacy = JSON.parse(
              rawLegacy
            ) as Partial<PersistedRemoteDesktopWebRtcState>;
            if (
              parsedLegacy.version === 2 &&
              typeof parsedLegacy.ownerPid === 'number' &&
              typeof parsedLegacy.processStartedAt === 'number'
            ) {
              // Schedule migration (fire and forget); load will continue from this parse result.
              void this.migrateWebrtcStateToStorage(
                parsedLegacy as PersistedRemoteDesktopWebRtcState
              );
              // Treat as the source for this load (ownerPid / process checks same as before).
              const ownerPid = parsedLegacy.ownerPid;
              const samePid = ownerPid === process.pid;
              if (!samePid && !isProcessAlive(ownerPid)) {
                // Stale owner, treat as empty and let the current runtime own fresh signaling.
                this.claimStalePersistedOwner('legacy-storage-dead-owner');
                return new Map();
              }
              if (
                samePid &&
                parsedLegacy.processStartedAt !== this.processStartedAt &&
                this.explicitProcessStartedAt
              ) {
                return new Map();
              }
              const entries =
                parsedLegacy.sessions && typeof parsedLegacy.sessions === 'object'
                  ? Object.entries(parsedLegacy.sessions)
                  : [];
              const loaded = new Map(
                entries.filter((entry): entry is [string, RemoteDesktopWebRtcSession] => {
                  const [sid, s] = entry;
                  return (
                    typeof sid === 'string' &&
                    !!s &&
                    typeof s === 'object' &&
                    typeof (s as any).sessionId === 'string' &&
                    typeof (s as any).chatSessionId === 'string' &&
                    typeof (s as any).streamId === 'string'
                  );
                })
              );
              // Update cache using the legacy file stat (will be unlinked soon).
              try {
                const st = fs.statSync(this.storageFilePath);
                this.diskSessionCache = {
                  loadedAt: now0,
                  mtimeMs: st.mtimeMs,
                  size: st.size,
                  sessions: new Map(loaded),
                };
              } catch {}
              return loaded;
            }
          } catch {}
        }
        // If legacy existed but was unusable, fall through to try storage db (or empty).
      }

      // Read from the unified storage db file directly (keeps this sync method working for signaling paths).
      // The data for webrtc lives under the same storage mechanism as other remote/E2E state.
      const dbPath = this.getWebrtcStorageDbPath();
      let dbStat: fs.Stats | null = null;
      try {
        dbStat = fs.statSync(dbPath);
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e;
      }
      const now = Date.now();
      if (dbStat) {
        if (
          this.diskSessionCache &&
          this.diskSessionCache.mtimeMs === dbStat.mtimeMs &&
          this.diskSessionCache.size === dbStat.size
        ) {
          this.diskSessionCache.loadedAt = now;
          return new Map(this.diskSessionCache.sessions);
        }
        if (
          this.diskSessionCache &&
          now - this.diskSessionCache.loadedAt < DISK_SESSION_CACHE_TTL_MS
        ) {
          return new Map(this.diskSessionCache.sessions);
        }
      }
      if (!dbStat || !dbStat.isFile()) {
        this.diskSessionCache = null;
        return new Map();
      }
      const dbRaw = fs.readFileSync(dbPath, 'utf8').trim();
      if (!dbRaw) {
        this.diskSessionCache = {
          loadedAt: now,
          mtimeMs: dbStat.mtimeMs,
          size: dbStat.size,
          sessions: new Map(),
        };
        return new Map();
      }
      const dbContent = JSON.parse(dbRaw) as Record<string, any>;
      const parsed = (dbContent && dbContent[WEBRTC_STORAGE_KEY]) as
        | Partial<PersistedRemoteDesktopWebRtcState>
        | undefined;
      if (
        !parsed ||
        parsed.version !== 2 ||
        typeof parsed.ownerPid !== 'number' ||
        typeof parsed.processStartedAt !== 'number'
      ) {
        this.diskSessionCache = {
          loadedAt: now,
          mtimeMs: dbStat.mtimeMs,
          size: dbStat.size,
          sessions: new Map(),
        };
        return new Map();
      }
      const ownerPid = parsed.ownerPid;
      const samePid = ownerPid === process.pid;
      if (!samePid && !isProcessAlive(ownerPid)) {
        this.claimStalePersistedOwner('unified-storage-dead-owner', dbPath);
        return new Map();
      }
      if (
        samePid &&
        parsed.processStartedAt !== this.processStartedAt &&
        this.explicitProcessStartedAt
      ) {
        return new Map();
      }
      const entries =
        parsed.sessions && typeof parsed.sessions === 'object'
          ? Object.entries(parsed.sessions)
          : [];
      const loadedSessions = new Map(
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
      this.diskSessionCache = {
        loadedAt: now,
        mtimeMs: dbStat.mtimeMs,
        size: dbStat.size,
        sessions: new Map(loadedSessions),
      };
      return loadedSessions;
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

      // storageFilePath is non-null here (early return above if it was null).
      const persistPath = this.storageFilePath!;

      if (this.explicitStorageFilePath) {
        // Test/override path: keep exact prior dedicated-file behavior (temp+rename to the provided path).
        fs.mkdirSync(path.dirname(persistPath), { recursive: true });
        const tempPath = `${persistPath}.${process.pid}.${Date.now()}.tmp`;
        const serialized = JSON.stringify(payload);
        fs.writeFileSync(tempPath, serialized, 'utf8');
        try {
          fs.renameSync(tempPath, persistPath);
        } catch (renameError) {
          fs.writeFileSync(persistPath, serialized, 'utf8');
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
        try {
          const stat = fs.statSync(persistPath);
          this.diskSessionCache = {
            loadedAt: Date.now(),
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            sessions: new Map(merged),
          };
        } catch {}
        return;
      }

      // Normal path: write through unified storage (primary). Data lands in the storage db file
      // (remote-access.json under key), not a dedicated plaintext remote-desktop-webrtc.json.
      // This matches the contract for remote/E2E session and key state used by the
      // remote-access middleware and remote-session-service.
      const dbPath = this.getWebrtcStorageDbPath();
      let dbContent: Record<string, unknown> = {};
      try {
        if (fs.existsSync(dbPath)) {
          const raw = fs.readFileSync(dbPath, 'utf8').trim();
          dbContent = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        }
      } catch (readError) {
        console.warn(
          '[RemoteDesktopWebRtcService] Failed to read remote-access storage before webrtc write; preserving only webrtc key:',
          readError
        );
        dbContent = {};
      }
      dbContent[WEBRTC_STORAGE_KEY] = payload;
      writeJsonFileAtomicSync(dbPath, dbContent);
      try {
        const stat = fs.statSync(dbPath);
        this.diskSessionCache = {
          loadedAt: Date.now(),
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          sessions: new Map(merged),
        };
      } catch {}
    } catch (error) {
      console.warn('⚠️ [RemoteDesktopWebRtcService] Failed to persist sessions:', error);
    }
  }

  private syncSessions(now = Date.now()): void {
    const diskSessions = this.loadSessionsFromDisk();
    const merged = new Map<string, RemoteDesktopWebRtcSession>(this.sessions);
    for (const [sessionId, session] of diskSessions) {
      const existingSession = merged.get(sessionId);
      merged.set(
        sessionId,
        existingSession ? this.mergeSessions(existingSession, session) : session
      );
    }
    this.sessions.clear();
    let removedRevoked = false;
    for (const [sessionId, session] of merged) {
      if (session.remoteClientSessionId && isRemoteClientLeaseRevoked(this.userDataPath, session.remoteClientSessionId)) {
        removedRevoked = true;
        continue;
      }
      this.sessions.set(sessionId, session);
    }
    this.cleanupExpiredSessions(now);
    if (removedRevoked) this.persistSessionsToDisk();
  }

  private cleanupExpiredSessions(now = Date.now()): void {
    let removed = false;
    for (const [id, session] of this.sessions) {
      const pendingAgeMs = now - session.createdAt;
      const answeredViewerIdle =
        Boolean(session.answerSdp) &&
        typeof session.viewerLastSeenAt === 'number' &&
        now - session.viewerLastSeenAt > ANSWERED_SESSION_VIEWER_IDLE_TTL_MS;
      const unansweredViewerIdle =
        !session.answerSdp &&
        (typeof session.viewerLastSeenAt === 'number'
          ? now - session.viewerLastSeenAt > UNANSWERED_SESSION_VIEWER_IDLE_TTL_MS
          : pendingAgeMs > UNANSWERED_SESSION_VIEWER_IDLE_TTL_MS);
      if (answeredViewerIdle || unansweredViewerIdle || now - session.updatedAt > SESSION_TTL_MS) {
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
    if (session.events.some(event => event.type === 'error' && event.from === 'host')) {
      return false;
    }
    if (now - session.createdAt > HOST_DISCOVERY_PENDING_WINDOW_MS) {
      return false;
    }
    if (session.offerSdp) {
      return true;
    }
    return now - session.createdAt <= HOST_DISCOVERY_PENDING_WINDOW_MS;
  }

  createSession(
    employeeId: string | null | undefined,
    chatSessionId: string,
    streamId: string,
    target?: RemoteDesktopWebRtcSessionTarget,
    iceServers?: RemoteDesktopWebRtcIceServer[]
  ): RemoteDesktopWebRtcSession {
    this.syncSessions();
    const now = Date.now();
    const normalizedEmployeeId = typeof employeeId === 'string' ? employeeId.trim() : '';
    if (!normalizedEmployeeId) {
      throw new Error('employeeId is required');
    }
    const session: RemoteDesktopWebRtcSession = {
      sessionId: randomId(),
      remoteClientSessionId: remoteClientRequestContext.getStore(),
      viewerEmail: remoteClientRequestContext.getStore()
        ? container.resolve(RemoteSessionService).getAdmittedSessionEmail(remoteClientRequestContext.getStore()!)
        : undefined,
      chatSessionId,
      employeeId: normalizedEmployeeId,
      streamId,
      target,
      // An explicit empty list is the authenticated local guest's host-only
      // policy. Persist it so discovery and reconnect never restore public ICE.
      ...(Array.isArray(iceServers)
        ? { iceServers: cloneIceServers(iceServers) }
        : {}),
      createdAt: now,
      updatedAt: now,
      discoveryUpdatedAt: now,
      viewerLastSeenAt: now,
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
    const session = this.sessions.get(sessionId) ?? null;
    const principal = remoteClientRequestContext.getStore();
    if (session && principal) {
      if (session.remoteClientSessionId && session.remoteClientSessionId !== principal) return null;
      if (!session.remoteClientSessionId) {
        session.remoteClientSessionId = principal;
        this.persistSessionsToDisk();
      }
    }
    return session;
  }

  private nextSignalEventTimestamp(session: RemoteDesktopWebRtcSession, now = Date.now()): number {
    const lastEvent = session.events[session.events.length - 1];
    const lastTimestamp =
      lastEvent && typeof lastEvent.timestamp === 'number' ? lastEvent.timestamp : 0;
    return Math.max(now, lastTimestamp + 1);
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
    const eventTimestamp = this.nextSignalEventTimestamp(session);
    session.offerSdp = sdp;
    session.updatedAt = eventTimestamp;
    session.discoveryUpdatedAt = eventTimestamp;
    if (from === 'viewer') {
      session.viewerLastSeenAt = session.updatedAt;
    } else {
      session.hostLastSeenAt = session.updatedAt;
    }
    session.events.push({
      type: 'offer',
      from,
      payload: { sdp },
      timestamp: eventTimestamp,
    });
    this.persistSessionsToDisk();
    console.log('[RemoteDesktopWebRtcService] set-offer', {
      sessionId,
      chatSessionId: session.chatSessionId,
      employeeId: session.employeeId ?? null,
      streamId: session.streamId,
      from,
      sdp: summarizeSdpForDiagnostics(sdp),
      viewerCandidateCount: session.viewerCandidates.length,
      hostCandidateCount: session.hostCandidates.length,
    });
    return session;
  }

  setAnswer(sessionId: string, from: WebRtcRole, sdp: string): RemoteDesktopWebRtcSession | null {
    this.syncSessions();
    const session = this.sessions.get(sessionId) ?? null;
    if (!session) return null;
    if (from === 'host') {
      const nextUfrag = parseIceUfragFromSdp(sdp);
      if (session.hostUfrag && nextUfrag && session.hostUfrag !== nextUfrag) {
        console.warn('[RemoteDesktopWebRtcService] ignored stale host answer', {
          sessionId,
          chatSessionId: session.chatSessionId,
          streamId: session.streamId,
          hasExistingHostUfrag: true,
          hasNextHostUfrag: true,
        });
        return session;
      }
      if (session.answerSdp) {
        console.warn('[RemoteDesktopWebRtcService] ignored duplicate answer', {
          sessionId,
          chatSessionId: session.chatSessionId,
          streamId: session.streamId,
          from,
        });
        return session;
      }
      if (nextUfrag) {
        session.hostUfrag = nextUfrag;
      }
    }
    const eventTimestamp = this.nextSignalEventTimestamp(session);
    session.answerSdp = sdp;
    session.updatedAt = eventTimestamp;
    if (from === 'viewer') {
      session.viewerLastSeenAt = session.updatedAt;
    } else {
      session.hostLastSeenAt = session.updatedAt;
    }
    session.events.push({
      type: 'answer',
      from,
      payload: { sdp },
      timestamp: eventTimestamp,
    });
    this.persistSessionsToDisk();
    console.log('[RemoteDesktopWebRtcService] set-answer', {
      sessionId,
      chatSessionId: session.chatSessionId,
      employeeId: session.employeeId ?? null,
      streamId: session.streamId,
      from,
      sdp: summarizeSdpForDiagnostics(sdp),
      viewerCandidateCount: session.viewerCandidates.length,
      hostCandidateCount: session.hostCandidates.length,
    });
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
    const eventTimestamp = this.nextSignalEventTimestamp(session);
    if (from === 'host') {
      const candidateUfrag = parseIceUfragFromCandidate(candidate);
      if (session.hostUfrag && candidateUfrag && session.hostUfrag !== candidateUfrag) {
        console.warn('[RemoteDesktopWebRtcService] ignored stale host ICE candidate', {
          sessionId,
          chatSessionId: session.chatSessionId,
          streamId: session.streamId,
          candidate: summarizeIceCandidateForDiagnostics(candidate),
          hasExistingHostUfrag: true,
          hasCandidateUfrag: true,
        });
        return session;
      }
      if (!session.hostUfrag && candidateUfrag) {
        session.hostUfrag = candidateUfrag;
      }
      session.hostCandidates.push(candidate);
    } else {
      session.viewerCandidates.push(candidate);
    }
    session.updatedAt = eventTimestamp;
    if (from === 'viewer') {
      session.viewerLastSeenAt = session.updatedAt;
    } else {
      session.hostLastSeenAt = session.updatedAt;
    }
    session.events.push({
      type: 'ice',
      from,
      payload: { candidate },
      timestamp: eventTimestamp,
    });
    this.persistSessionsToDisk();
    console.log('[RemoteDesktopWebRtcService] add-ice-candidate', {
      sessionId,
      chatSessionId: session.chatSessionId,
      employeeId: session.employeeId ?? null,
      streamId: session.streamId,
      from,
      candidate: summarizeIceCandidateForDiagnostics(candidate),
      viewerCandidateCount: session.viewerCandidates.length,
      hostCandidateCount: session.hostCandidates.length,
    });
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
    const eventTimestamp = this.nextSignalEventTimestamp(session);
    session.updatedAt = eventTimestamp;
    if (from === 'viewer') {
      session.viewerLastSeenAt = session.updatedAt;
    } else {
      session.hostLastSeenAt = session.updatedAt;
    }
    session.events.push({
      type: 'error',
      from,
      payload,
      timestamp: eventTimestamp,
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
    const previousViewerLastSeenAt = session.viewerLastSeenAt ?? 0;
    if (forRole === 'viewer') {
      session.viewerLastSeenAt = now;
    } else {
      session.hostLastSeenAt = now;
    }
    const shouldPersistViewerHeartbeat =
      forRole === 'viewer' &&
      now - previousViewerLastSeenAt >= VIEWER_HEARTBEAT_PERSIST_INTERVAL_MS;
    if (
      shouldPersistViewerHeartbeat ||
      now - session.updatedAt >= SIGNALING_HEARTBEAT_PERSIST_INTERVAL_MS
    ) {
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
    viewerEmail?: string;
    chatSessionId: string;
    employeeId?: string;
    streamId: string;
    createdAt: number;
    updatedAt: number;
    discoveryUpdatedAt: number;
    target?: RemoteDesktopWebRtcSessionTarget;
    iceServers: RemoteDesktopWebRtcIceServer[];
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
        viewerEmail: session.viewerEmail,
        chatSessionId: session.chatSessionId,
        ...(session.employeeId ? { employeeId: session.employeeId } : {}),
        streamId: session.streamId,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        discoveryUpdatedAt:
          typeof session.discoveryUpdatedAt === 'number'
            ? session.discoveryUpdatedAt
            : session.updatedAt,
        target: session.target,
        iceServers: cloneIceServers(session.iceServers ?? getRemoteDesktopWebRtcIceServers()),
      }));
  }

  listSessionsSince(since: number): Array<{
    sessionId: string;
    viewerEmail?: string;
    chatSessionId: string;
    employeeId?: string;
    streamId: string;
    createdAt: number;
    updatedAt: number;
    discoveryUpdatedAt: number;
    target?: RemoteDesktopWebRtcSessionTarget;
    iceServers: RemoteDesktopWebRtcIceServer[];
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
        viewerEmail: session.viewerEmail,
        chatSessionId: session.chatSessionId,
        ...(session.employeeId ? { employeeId: session.employeeId } : {}),
        streamId: session.streamId,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        discoveryUpdatedAt:
          typeof session.discoveryUpdatedAt === 'number'
            ? session.discoveryUpdatedAt
            : session.updatedAt,
        target: session.target,
        iceServers: cloneIceServers(session.iceServers ?? getRemoteDesktopWebRtcIceServers()),
      }));
  }

  listActiveSessions(now = Date.now()): Array<{
    sessionId: string;
    viewerEmail?: string;
    chatSessionId: string;
    employeeId?: string;
    streamId: string;
    createdAt: number;
    updatedAt: number;
    discoveryUpdatedAt: number;
    hostLastSeenAt?: number;
    viewerLastSeenAt?: number;
    hasAnswer: boolean;
    target?: RemoteDesktopWebRtcSessionTarget;
  }> {
    this.syncSessions(now);
    return Array.from(this.sessions.values())
      .filter(session => {
        if (this.shouldAdvertiseForHostDiscovery(session, now)) {
          return true;
        }
        if (!session.answerSdp) {
          return false;
        }
        const viewerRecent =
          typeof session.viewerLastSeenAt === 'number' &&
          now - session.viewerLastSeenAt <= ANSWERED_SESSION_VIEWER_IDLE_TTL_MS;
        const hostRecent =
          typeof session.hostLastSeenAt === 'number' &&
          now - session.hostLastSeenAt <= ANSWERED_SESSION_VIEWER_IDLE_TTL_MS;
        return viewerRecent || hostRecent;
      })
      .map(session => ({
        sessionId: session.sessionId,
        viewerEmail: session.viewerEmail,
        chatSessionId: session.chatSessionId,
        ...(session.employeeId ? { employeeId: session.employeeId } : {}),
        streamId: session.streamId,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        discoveryUpdatedAt:
          typeof session.discoveryUpdatedAt === 'number'
            ? session.discoveryUpdatedAt
            : session.updatedAt,
        ...(typeof session.hostLastSeenAt === 'number'
          ? { hostLastSeenAt: session.hostLastSeenAt }
          : {}),
        ...(typeof session.viewerLastSeenAt === 'number'
          ? { viewerLastSeenAt: session.viewerLastSeenAt }
          : {}),
        hasAnswer: Boolean(session.answerSdp),
        target: session.target,
      }));
  }
}
