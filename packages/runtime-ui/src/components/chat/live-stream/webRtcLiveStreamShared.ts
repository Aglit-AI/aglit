import type { LiveStream, ToolAnnotation, VisualFrame } from '@aglit-ai/types';

import { hasRemoteWorkspaceContext, isPublicRemoteRuntime } from '../../../config/remote-runtime';

export const CHROME_APP_ID = 'com.google.Chrome';
const ICE_GATHERING_TIMEOUT_MS = 1_500;
export const WEBRTC_FIRST_ICE_CANDIDATE_TIMEOUT_MS = 350;
export const FUNCTION_KEYS = Array.from({ length: 12 }, (_, index) => `F${index + 1}`);
export const EDITING_KEYS = [
  ['tab', 'Tab'],
  ['escape', 'Esc'],
  ['backspace', '⌫'],
  ['delete', 'Del'],
  ['space', 'Space'],
] as const;
export const NAVIGATION_KEYS = [
  ['home', 'Home'],
  ['up', '↑'],
  ['pageup', 'PgUp'],
  ['left', '←'],
  ['down', '↓'],
  ['right', '→'],
  ['end', 'End'],
  ['enter', 'Enter'],
  ['pagedown', 'PgDn'],
] as const;
export const WEBRTC_SOFT_RETRY_DELAY_MS = 450;
export const WEBRTC_SOFT_RETRY_LIMIT = 3;
export const WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL = 'aglit-input-reliable';
export const WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL = 'aglit-input-volatile';
export const WEBRTC_HOST_CURSOR_CHANNEL_LABEL = 'aglit-host-cursor';

export type WebRtcHostCursorShape =
  | 'default'
  | 'pointer'
  | 'text'
  | 'crosshair'
  | 'grab'
  | 'grabbing'
  | 'move'
  | 'not-allowed'
  | 'ew-resize'
  | 'ns-resize'
  | 'nesw-resize'
  | 'nwse-resize';

export type WebRtcHostCursorMessage = {
  type: 'hostCursor';
  x: number;
  y: number;
  cursorShape?: WebRtcHostCursorShape | null;
  displayId?: number | null;
  displayBounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
  updatedAt: number;
};

export const isWebRtcHostCursorMessage = (value: unknown): value is WebRtcHostCursorMessage => {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record.type !== 'hostCursor') {
    return false;
  }
  return (
    typeof record.x === 'number' &&
    Number.isFinite(record.x) &&
    typeof record.y === 'number' &&
    Number.isFinite(record.y) &&
    typeof record.updatedAt === 'number' &&
    Number.isFinite(record.updatedAt)
  );
};

export const isWebRtcHostCursorShape = (value: unknown): value is WebRtcHostCursorShape =>
  value === 'default' ||
  value === 'pointer' ||
  value === 'text' ||
  value === 'crosshair' ||
  value === 'grab' ||
  value === 'grabbing' ||
  value === 'move' ||
  value === 'not-allowed' ||
  value === 'ew-resize' ||
  value === 'ns-resize' ||
  value === 'nesw-resize' ||
  value === 'nwse-resize';

export const DEFAULT_WEBRTC_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
];

const isAllowedIceServerUrl = (url: string): boolean => /^(stun|stuns|turn|turns):/i.test(url);

const normalizeIceServerUrls = (urls: unknown): string | string[] | null => {
  if (typeof urls === 'string') {
    const value = urls.trim();
    return isAllowedIceServerUrl(value) ? value : null;
  }
  if (!Array.isArray(urls)) {
    return null;
  }
  const normalized = urls
    .filter((url): url is string => typeof url === 'string')
    .map(url => url.trim())
    .filter(isAllowedIceServerUrl);
  if (normalized.length === 0) {
    return null;
  }
  return normalized;
};

export const normalizeWebRtcIceServers = (value: unknown): RTCIceServer[] => {
  // The authenticated local bridge explicitly disables public STUN/TURN.
  // Missing or malformed legacy configuration retains the remote default.
  if (Array.isArray(value) && value.length === 0) return [];
  if (!Array.isArray(value)) {
    return DEFAULT_WEBRTC_ICE_SERVERS.map(server => ({ ...server }));
  }

  const normalized = value
    .map(server => {
      if (!server || typeof server !== 'object') {
        return null;
      }
      const record = server as Record<string, unknown>;
      const urls = normalizeIceServerUrls(record.urls);
      if (!urls) {
        return null;
      }
      const nextServer: RTCIceServer = { urls };
      if (typeof record.username === 'string' && record.username.length > 0) {
        nextServer.username = record.username;
      }
      if (typeof record.credential === 'string' && record.credential.length > 0) {
        nextServer.credential = record.credential;
      }
      if (record.credentialType === 'oauth' || record.credentialType === 'password') {
        (nextServer as RTCIceServer & { credentialType?: 'oauth' | 'password' }).credentialType =
          record.credentialType;
      }
      return nextServer;
    })
    .filter((server): server is RTCIceServer => Boolean(server));

  return normalized.length > 0
    ? normalized
    : DEFAULT_WEBRTC_ICE_SERVERS.map(server => ({ ...server }));
};

export const summarizeWebRtcIceServers = (iceServers: RTCIceServer[]) =>
  iceServers.map(server => ({
    urls: server.urls,
    hasUsername: typeof server.username === 'string' && server.username.length > 0,
    hasCredential: server.credential != null,
  }));

export const getWebRtcIceServerUrls = (server: RTCIceServer): string[] => {
  if (typeof server.urls === 'string') {
    return [server.urls];
  }
  return Array.isArray(server.urls)
    ? server.urls.filter((url): url is string => typeof url === 'string')
    : [];
};

export const isWebRtcTurnIceServerUrl = (url: string): boolean => /^turns?:/i.test(url);

export const hasWebRtcTurnIceServer = (iceServers: RTCIceServer[]): boolean =>
  iceServers.some(server => getWebRtcIceServerUrls(server).some(isWebRtcTurnIceServerUrl));

export const createWebRtcPeerConnectionConfiguration = (
  iceServers: RTCIceServer[]
): RTCConfiguration => {
  const config: RTCConfiguration = {
    iceServers,
  };
  if (hasWebRtcTurnIceServer(iceServers)) {
    config.iceTransportPolicy = 'relay';
  }
  return config;
};

const cloneIceServerWithUrl = (server: RTCIceServer, url: string): RTCIceServer => ({
  urls: url,
  ...(server.username ? { username: server.username } : {}),
  ...(server.credential ? { credential: server.credential } : {}),
  ...((server as RTCIceServer & { credentialType?: 'oauth' | 'password' }).credentialType
    ? {
        credentialType: (server as RTCIceServer & { credentialType?: 'oauth' | 'password' })
          .credentialType,
      }
    : {}),
});

const getMobileIceUrlPriority = (url: string): number => {
  if (!isWebRtcTurnIceServerUrl(url)) {
    return Number.POSITIVE_INFINITY;
  }
  const isUdp = /transport=udp/i.test(url) || !/transport=tcp/i.test(url);
  const isTcp = /transport=tcp/i.test(url);
  if (isUdp && /:3478\b/i.test(url)) {
    return 0;
  }
  if (isUdp) {
    return 1;
  }
  if (isTcp && /:443\b/i.test(url)) {
    return 2;
  }
  if (isTcp && /:5349\b/i.test(url)) {
    return 3;
  }
  if (isTcp && /:80\b/i.test(url)) {
    return 4;
  }
  if (isTcp && /:3478\b/i.test(url)) {
    return 5;
  }
  return 6;
};

export const compactMobileWebRtcIceServers = (iceServers: RTCIceServer[]): RTCIceServer[] => {
  const firstStunServer = iceServers.find(server =>
    getWebRtcIceServerUrls(server).some(url => /^stuns?:/i.test(url))
  );
  const turnEntries = iceServers.flatMap((server, serverIndex) =>
    getWebRtcIceServerUrls(server)
      .filter(isWebRtcTurnIceServerUrl)
      .map((url, urlIndex) => ({ server, url, serverIndex, urlIndex }))
  );

  if (turnEntries.length === 0) {
    return iceServers;
  }

  const uniqueTurnEntries = turnEntries.filter(
    (entry, index, entries) => entries.findIndex(candidate => candidate.url === entry.url) === index
  );
  uniqueTurnEntries.sort((a, b) => {
    const priorityDelta = getMobileIceUrlPriority(a.url) - getMobileIceUrlPriority(b.url);
    if (priorityDelta !== 0) {
      return priorityDelta;
    }
    const serverDelta = a.serverIndex - b.serverIndex;
    if (serverDelta !== 0) {
      return serverDelta;
    }
    return a.urlIndex - b.urlIndex;
  });

  return [
    ...(firstStunServer ? [{ ...firstStunServer }] : []),
    ...uniqueTurnEntries.map(entry => cloneIceServerWithUrl(entry.server, entry.url)),
  ];
};

export const summarizeWebRtcIceCandidate = (
  candidate: RTCIceCandidate | RTCIceCandidateInit | null | undefined
) => {
  const rawCandidate = typeof candidate?.candidate === 'string' ? candidate.candidate : '';
  const typeMatch = rawCandidate.match(/\btyp\s+([a-z0-9]+)/i);
  const protocolMatch = rawCandidate.match(/\b(udp|tcp)\b/i);
  const tcpTypeMatch = rawCandidate.match(/\btcptype\s+([a-z0-9]+)/i);
  return {
    candidateType: typeMatch?.[1]?.toLowerCase() ?? null,
    protocol: protocolMatch?.[1]?.toLowerCase() ?? null,
    tcpType: tcpTypeMatch?.[1]?.toLowerCase() ?? null,
    hasCandidate: rawCandidate.length > 0,
  };
};

export const summarizeWebRtcSdp = (sdp: string): Record<string, unknown> => {
  const candidateLines = sdp
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /^a=candidate:/i.test(line));
  const candidatesByType = candidateLines.reduce<Record<string, number>>((counts, line) => {
    const type = line.match(/\btyp\s+([a-z0-9]+)/i)?.[1]?.toLowerCase() ?? 'unknown';
    counts[type] = (counts[type] ?? 0) + 1;
    return counts;
  }, {});
  return {
    length: sdp.length,
    candidateCount: candidateLines.length,
    candidatesByType,
    hasRelayCandidate: (candidatesByType.relay ?? 0) > 0,
    hasHostCandidate: (candidatesByType.host ?? 0) > 0,
    hasSrflxCandidate: (candidatesByType.srflx ?? 0) > 0,
    hasUdpRelayCandidate: candidateLines.some(
      line => /\btyp\s+relay\b/i.test(line) && /\budp\b/i.test(line)
    ),
    hasTcpRelayCandidate: candidateLines.some(
      line => /\btyp\s+relay\b/i.test(line) && /\btcp\b/i.test(line)
    ),
  };
};

export const summarizeWebRtcSelectedCandidatePairs = async (peer: RTCPeerConnection) => {
  const stats = await peer.getStats();
  const candidatesById = new Map<string, RTCStats>();
  const selectedPairs: Array<Record<string, unknown>> = [];

  stats.forEach(report => {
    if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
      candidatesById.set(report.id, report);
    }
  });

  stats.forEach(report => {
    if (report.type !== 'candidate-pair' || !(report as any).selected) {
      return;
    }
    const localCandidate = candidatesById.get((report as any).localCandidateId);
    const remoteCandidate = candidatesById.get((report as any).remoteCandidateId);
    selectedPairs.push({
      state: (report as any).state ?? null,
      nominated: (report as any).nominated ?? null,
      localCandidateType: (localCandidate as any)?.candidateType ?? null,
      localProtocol: (localCandidate as any)?.protocol ?? null,
      localNetworkType: (localCandidate as any)?.networkType ?? null,
      remoteCandidateType: (remoteCandidate as any)?.candidateType ?? null,
      remoteProtocol: (remoteCandidate as any)?.protocol ?? null,
      currentRoundTripTime: (report as any).currentRoundTripTime ?? null,
      bytesSent: (report as any).bytesSent ?? null,
      bytesReceived: (report as any).bytesReceived ?? null,
    });
  });

  return selectedPairs;
};

export const formatWebRtcDebugPayload = (payload: unknown): string => {
  try {
    return JSON.stringify(payload);
  } catch {
    return String(payload);
  }
};

export const isChromeAppId = (value: string): boolean =>
  value.trim().toLowerCase() === CHROME_APP_ID.toLowerCase();

export const sdpHasIceCandidate = (sdp?: string | null): boolean =>
  typeof sdp === 'string' && /(?:^|\r?\n)a=candidate:/m.test(sdp);

export const waitForIceGatheringComplete = async (
  peer: RTCPeerConnection,
  options?: {
    timeoutMs?: number;
    sessionId?: string | null;
    streamId?: string | null;
    webrtcSessionId?: string | null;
    resolveOnFirstCandidate?: boolean;
  }
): Promise<void> => {
  const resolveOnFirstCandidate = options?.resolveOnFirstCandidate === true;
  if (peer.iceGatheringState === 'complete') {
    return;
  }
  if (resolveOnFirstCandidate && sdpHasIceCandidate(peer.localDescription?.sdp)) {
    return;
  }

  const timeoutMs = options?.timeoutMs ?? ICE_GATHERING_TIMEOUT_MS;

  await new Promise<void>(resolve => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      peer.removeEventListener('icegatheringstatechange', handleStateChange);
      peer.removeEventListener('icecandidate', handleCandidate);
      if (timeoutId != null) {
        globalThis.clearTimeout(timeoutId);
      }
      resolve();
    };

    const handleStateChange = () => {
      if (peer.iceGatheringState === 'complete') {
        finish();
      }
    };

    const handleCandidate = (event: Event) => {
      const candidateEvent = event as RTCPeerConnectionIceEvent;
      if (resolveOnFirstCandidate && candidateEvent.candidate) {
        finish();
      }
    };

    peer.addEventListener('icegatheringstatechange', handleStateChange);
    if (resolveOnFirstCandidate) {
      peer.addEventListener('icecandidate', handleCandidate);
    }
    timeoutId = globalThis.setTimeout(() => {
      console.warn('[WebRTCLiveStreamWindow] Timed out waiting for ICE gathering to complete', {
        sessionId: options?.sessionId,
        streamId: options?.streamId,
        webrtcSessionId: options?.webrtcSessionId,
        iceGatheringState: peer.iceGatheringState,
      });
      finish();
    }, timeoutMs);
  });
};

export const isMacPlatform = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false;
  }
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? '');
};

export const isPublicRemoteChat = (): boolean =>
  typeof window !== 'undefined' && isPublicRemoteRuntime();

export const isWorkspaceRemoteChat = (): boolean => {
  return typeof window !== 'undefined' && hasRemoteWorkspaceContext();
};

export const isScopedRemoteChat = (): boolean => isPublicRemoteChat() || isWorkspaceRemoteChat();

export const fixedDesktopModifierKeyRows = (platform: 'mac' | 'windows') => {
  if (platform === 'mac') {
    return [
      { key: 'escape', label: 'Esc' },
      { key: 'command', label: '⌘' },
      { key: 'option', label: '⌥' },
      { key: 'control', label: '⌃' },
      { key: 'shift', label: '⇧' },
      { key: 'fn', label: 'fn' },
    ];
  }

  return [
    { key: 'escape', label: 'Esc' },
    { key: 'command', label: 'Win' },
    { key: 'alt', label: 'Alt' },
    { key: 'control', label: 'Ctrl' },
    { key: 'shift', label: '⇧' },
    { key: 'fn', label: 'fn' },
  ];
};

export const mapSpecialKeyFromKeyboardEvent = (key: string): string | null => {
  const normalizedFunctionKey = key.toUpperCase();
  if (FUNCTION_KEYS.includes(normalizedFunctionKey)) {
    return normalizedFunctionKey.toLowerCase();
  }

  const normalized = key.toLowerCase();
  if (normalized === 'esc') {
    return 'escape';
  }

  const specialMap: Record<string, string> = {
    escape: 'escape',
    enter: 'enter',
    return: 'enter',
    home: 'home',
    end: 'end',
    pageup: 'pageup',
    pagedown: 'pagedown',
    arrowup: 'up',
    arrowdown: 'down',
    arrowleft: 'left',
    arrowright: 'right',
    meta: 'command',
    os: 'command',
    win: 'command',
    windows: 'command',
    command: 'command',
    control: 'control',
    ctrl: 'control',
    alt: 'option',
    option: 'option',
    shift: 'shift',
    fn: 'fn',
    ' ': 'space',
    spacebar: 'space',
    space: 'space',
    tab: 'tab',
    backspace: 'backspace',
    delete: 'delete',
  };

  return specialMap[normalized] ?? null;
};

export const isKeyboardCaptureEnterInputType = (inputType: string): boolean =>
  inputType === 'insertLineBreak' || inputType === 'insertParagraph';

export type InteractionCoordinateSet = {
  viewport?: { x: number; y: number };
  window?: { x: number; y: number };
  display?: { x: number; y: number };
  screen?: { x: number; y: number };
};

export type ResolvedInteractionTarget = {
  target: { x: number; y: number } | null;
  screen: { x: number; y: number } | null;
  coordinateSystem: 'viewport' | 'window' | 'display' | 'screen';
};

export type RemoteWindowInfo = {
  id: string;
  title: string;
  isFrontmost: boolean;
};

export type RemoteApplicationInfo = {
  name: string;
  appId: string;
  frontmost: boolean;
  windows: RemoteWindowInfo[];
  icon?: string | null;
};

export type RemoteAppWindowTarget = {
  appId: string;
  appName: string;
  windowId: string;
  windowTitle: string;
  isFrontmost: boolean;
};

export type ActiveTouchGestureState =
  | {
      kind: 'tap';
      startX: number;
      startY: number;
      moved: boolean;
    }
  | {
      kind: 'two-finger';
      initialDistance: number;
      initialPanX: number;
      initialPanY: number;
      initialZoom: number;
      initialCentroidX: number;
      initialCentroidY: number;
      lastCentroidX: number;
      lastCentroidY: number;
      mode: 'pending' | 'pan' | 'pinch';
    }
  | {
      kind: 'four-finger';
      initialSpread: number;
      initialCentroidX: number;
      initialCentroidY: number;
      triggered: boolean;
    }
  | {
      kind: 'pinch';
      initialDistance: number;
      initialZoom: number;
    };

export function getVisualFrames(frames: LiveStream['frames']): VisualFrame[] {
  if (!Array.isArray(frames) || frames.length === 0) {
    return [];
  }
  return frames.filter(
    (frame): frame is VisualFrame =>
      frame.type === 'visual' && typeof frame.path === 'string' && frame.path.length > 0
  );
}

export function getLatestAnnotation(
  annotations: ToolAnnotation[] | undefined
): ToolAnnotation | null {
  if (!Array.isArray(annotations) || annotations.length === 0) {
    return null;
  }
  return annotations[annotations.length - 1];
}

const LOW_LEVEL_INTERACTION_PATTERN =
  /\b(move(?:[_\s-]?cursor)?|click|double(?:[_\s-]?click)?|right(?:[_\s-]?click)?|scroll|drag|type|key(?:[_\s-]?press)?)\b/i;

export const isLowLevelInteractionAnnotation = (annotation: ToolAnnotation | null): boolean => {
  if (!annotation) {
    return false;
  }

  const candidates = [
    annotation.action,
    annotation.toolReason,
    (annotation as any).displayName,
    (annotation as any).actionLabel,
  ];

  return candidates.some(
    value => typeof value === 'string' && LOW_LEVEL_INTERACTION_PATTERN.test(value.trim())
  );
};

export function formatFooterText(
  annotation: ToolAnnotation | null,
  options?: {
    suppressLowLevelInteractions?: boolean;
  }
): string | null {
  if (!annotation) {
    return null;
  }
  if (options?.suppressLowLevelInteractions && isLowLevelInteractionAnnotation(annotation)) {
    return null;
  }

  const reason = annotation.toolReason || annotation.action || null;
  if (!reason) {
    return null;
  }

  const displayName = (annotation as any).displayName;
  if (displayName && typeof displayName === 'string' && displayName.trim()) {
    return `${displayName.trim()}: ${reason}`;
  }

  return reason;
}

export const getWebRtcErrorMessage = (error: unknown): string => {
  if (typeof error === 'string') {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    if (typeof record.message === 'string') {
      return record.message;
    }
    if (typeof record.reason === 'string') {
      return record.reason;
    }
    if (
      record.body &&
      typeof record.body === 'object' &&
      typeof (record.body as Record<string, unknown>).reason === 'string'
    ) {
      return String((record.body as Record<string, unknown>).reason);
    }
  }
  return '';
};

export const isHardWebRtcPollingFailure = (error: unknown): boolean => {
  const message = getWebRtcErrorMessage(error).toLowerCase();
  return message.includes('agent_error');
};

const getWebRtcErrorStatus = (error: unknown): number | null => {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const record = error as Record<string, unknown>;
  for (const value of [record.status, record.statusCode, record.code]) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === 'string') {
      const parsed = Number(value.trim());
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return null;
};

export const isStaleWebRtcSessionFailure = (error: unknown): boolean => {
  const message = getWebRtcErrorMessage(error).toLowerCase().trim();
  return (
    getWebRtcErrorStatus(error) === 404 ||
    message.includes('http 404') ||
    message.includes('404 not found') ||
    message.includes('webrtc session not found') ||
    message.includes('viewer session id missing')
  );
};

export const shouldScheduleWebRtcPollingFailureReconnect = ({
  staleSessionFailure,
  transientFailure,
  exceededFailureLimit,
  hardFailure,
}: {
  staleSessionFailure: boolean;
  transientFailure: boolean;
  exceededFailureLimit: boolean;
  hardFailure: boolean;
}): boolean => {
  if (staleSessionFailure || hardFailure) {
    return false;
  }
  return transientFailure || (exceededFailureLimit && !hardFailure);
};

export const shouldTerminateWebRtcSessionAfterPollingFailure = ({
  staleSessionFailure,
  transientFailure,
  exceededFailureLimit,
  hardFailure,
}: {
  staleSessionFailure: boolean;
  transientFailure: boolean;
  exceededFailureLimit: boolean;
  hardFailure: boolean;
}): boolean => staleSessionFailure || hardFailure || !transientFailure || exceededFailureLimit;

export const shouldKeepConnectedDesktopStaleWebRtcSession = ({
  staleSessionFailure: _staleSessionFailure,
  streamType: _streamType,
  connectionEstablished: _connectionEstablished,
}: {
  staleSessionFailure: boolean;
  streamType: string | null | undefined;
  connectionEstablished: boolean;
}): boolean => false;

export const isTransientWebRtcFailure = (error: unknown): boolean => {
  const errorRecord =
    error && typeof error === 'object' ? (error as Record<string, unknown>) : null;
  const body =
    errorRecord?.body && typeof errorRecord.body === 'object'
      ? (errorRecord.body as Record<string, unknown>)
      : null;
  const payload =
    errorRecord?.payload && typeof errorRecord.payload === 'object'
      ? (errorRecord.payload as Record<string, unknown>)
      : null;
  const code =
    (typeof errorRecord?.code === 'string' ? errorRecord.code : null) ||
    (typeof body?.error === 'string' ? body.error : null) ||
    (typeof body?.code === 'string' ? body.code : null) ||
    (typeof payload?.error === 'string' ? payload.error : null) ||
    (typeof payload?.code === 'string' ? payload.code : null);
  // The typed public client preserves HTTP status while using the server's
  // human-readable message. A generic SFU 502 therefore need not contain
  // "HTTP 502" or "bad gateway". Keep temporary transport failures on the
  // existing reconnect path without retrying denied or unconfigured sessions.
  const status = getWebRtcErrorStatus(error);
  if (status === 401 || status === 403 || code === 'cloudflare_realtime_unconfigured') {
    return false;
  }
  if (status != null && [408, 429, 502, 503, 504, 524, 530].includes(status)) {
    return true;
  }
  if (
    code === 'publisher_not_ready' ||
    code === 'runtime_unavailable' ||
    code === 'source_unavailable' ||
    code === 'stream_source_unavailable' ||
    code === 'authentication_required' ||
    code === 'user_not_found'
  ) {
    return true;
  }
  const message = getWebRtcErrorMessage(error).toLowerCase().trim();
  return (
    message.length === 0 ||
    message.includes('tunnel_unreachable') ||
    message.includes('remote tunnel') ||
    message.includes('remote tunnel not ready') ||
    message.includes('bad gateway') ||
    message.includes('gateway timeout') ||
    message.includes('http 502') ||
    message.includes('http 503') ||
    message.includes('http 504') ||
    message.includes('http 524') ||
    message.includes('http 530') ||
    message.includes('dns') ||
    message.includes('client_key_mismatch') ||
    message.includes('no_encryption_key') ||
    message.includes('encryption_required') ||
    message.includes('encrypted payload') ||
    message.includes('failed to decrypt') ||
    message.includes('webrtc stream not ready') ||
    message.includes('no healthy runtime generation is available') ||
    message.includes('no ready publisher exists') ||
    message.includes('stream source unavailable') ||
    message.includes('live stream unavailable') ||
    message.includes('no longer active') ||
    // Cloudflare can briefly expose a newly-published session before its media
    // track is subscribable. Keep discovering the replacement publisher instead
    // of leaving the viewer permanently unavailable during a rotation.
    message.includes('not_found_track') ||
    message.includes('track not found') ||
    isStaleWebRtcSessionFailure(error) ||
    message.includes('load failed') ||
    message.includes('failed to fetch') ||
    message.includes('network request failed') ||
    message.includes('timed out') ||
    message.includes('peer connection disconnected') ||
    message.includes('peer connection failed') ||
    message.includes('ice connection failed') ||
    message.includes('ice connection closed') ||
    message.includes('invalid state') ||
    message.includes('aborted')
  );
};

export const isUsablePeerConnection = (
  peer: RTCPeerConnection | null | undefined
): peer is RTCPeerConnection => peer != null && peer.signalingState !== 'closed';

export const shouldImmediatelyReconnectTerminalWebRtcPeer = ({
  connectionState,
  iceConnectionState,
}: {
  connectionState: RTCPeerConnectionState;
  iceConnectionState: RTCIceConnectionState;
}): boolean =>
  connectionState === 'failed' ||
  connectionState === 'closed' ||
  iceConnectionState === 'failed' ||
  iceConnectionState === 'closed';

export type WebRtcInputTarget = {
  registeredDeviceId?: string;
  streamType: 'desktop' | 'app' | 'browser';
  chatSessionId: string;
  streamId: string;
  webrtcSessionId: string;
  appId?: string;
  windowId?: string;
  tabId?: number;
  displayId?: number;
};

export type WebRtcInputCoordinateSystem = 'viewport' | 'window' | 'display' | 'screen';

export type WebRtcInputModifiers = {
  shift?: boolean;
  control?: boolean;
  option?: boolean;
  command?: boolean;
};

type WebRtcInputMessageBase = {
  seq: number;
  sentAt: number;
  clientSentAtEpochMs?: number;
  inputDebugId?: string;
  target: WebRtcInputTarget;
};

export type WebRtcInputFocusMessage = WebRtcInputMessageBase & {
  type: 'focus';
  focused: boolean;
};

export type WebRtcInputMoveMessage = WebRtcInputMessageBase & {
  type: 'move';
  x: number;
  y: number;
  coordinateSystem: WebRtcInputCoordinateSystem;
};

export type WebRtcInputClickMessage = WebRtcInputMessageBase & {
  type: 'click';
  x: number;
  y: number;
  coordinateSystem: WebRtcInputCoordinateSystem;
  clickType: 'left' | 'right' | 'double';
};

export type WebRtcInputMouseButtonMessage = WebRtcInputMessageBase & {
  type: 'mouseDown' | 'mouseDrag' | 'mouseUp';
  x: number;
  y: number;
  coordinateSystem: WebRtcInputCoordinateSystem;
  clickType: 'left' | 'right';
};

export type WebRtcInputDragMessage = WebRtcInputMessageBase & {
  type: 'drag';
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  coordinateSystem: WebRtcInputCoordinateSystem;
};

export type WebRtcInputScrollMessage = WebRtcInputMessageBase & {
  type: 'scroll';
  deltaX?: number;
  deltaY?: number;
  x?: number;
  y?: number;
  coordinateSystem?: WebRtcInputCoordinateSystem;
};

export type WebRtcInputGestureMessage = WebRtcInputMessageBase & {
  type: 'gesture';
  gestureType: 'touchpad_expand' | 'show_desktop';
  x?: number;
  y?: number;
  coordinateSystem?: WebRtcInputCoordinateSystem;
};

export type WebRtcInputTypeMessage = WebRtcInputMessageBase & {
  type: 'type';
  text: string;
  sensitive?: boolean;
};

export type WebRtcInputClipboardMessage = WebRtcInputMessageBase & {
  type: 'clipboard';
  text: string;
  sensitive?: boolean;
};

export type WebRtcInputKeyMessage = WebRtcInputMessageBase & {
  type: 'key';
  key: string;
  keyEvent?: 'press' | 'down' | 'up';
  keyHoldId?: string;
  keyHoldRenew?: true;
  modifiers?: WebRtcInputModifiers;
};

/**
 * File drop from viewer (local machine) onto the WebRTC remote stream.
 * Delivers the file to the remote FS (for the focused app/terminal to receive as input)
 * and (when attachmentSessionId is available) registers it as a chat attachment.
 */
export type WebRtcInputFileDropMessage = WebRtcInputMessageBase & {
  type: 'fileDrop';
  name: string;
  mimeType?: string;
  size?: number;
  // For MVP we include base64 content inline (good for audio/docs up to a few MB).
  // Larger files or future optimization: send 'fileDropStart' JSON then binary ArrayBuffer
  // chunks on the same reliable data channel (host onmessage can branch on instanceof ArrayBuffer).
  dataBase64?: string;
  x?: number;
  y?: number;
  coordinateSystem?: WebRtcInputCoordinateSystem;
};

export type WebRtcInputMessage =
  | WebRtcInputFocusMessage
  | WebRtcInputMoveMessage
  | WebRtcInputMouseButtonMessage
  | WebRtcInputClickMessage
  | WebRtcInputDragMessage
  | WebRtcInputScrollMessage
  | WebRtcInputGestureMessage
  | WebRtcInputTypeMessage
  | WebRtcInputClipboardMessage
  | WebRtcInputKeyMessage
  | WebRtcInputFileDropMessage;

export const isWebRtcInputMessage = (value: unknown): value is WebRtcInputMessage => {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.type !== 'string' ||
    typeof record.seq !== 'number' ||
    typeof record.sentAt !== 'number' ||
    !record.target ||
    typeof record.target !== 'object'
  ) {
    return false;
  }
  const target = record.target as Record<string, unknown>;
  return (
    (target.streamType === 'desktop' ||
      target.streamType === 'app' ||
      target.streamType === 'browser') &&
    typeof target.chatSessionId === 'string' &&
    target.chatSessionId.trim().length > 0 &&
    typeof target.streamId === 'string' &&
    target.streamId.trim().length > 0 &&
    typeof target.webrtcSessionId === 'string' &&
    target.webrtcSessionId.trim().length > 0
  );
};
