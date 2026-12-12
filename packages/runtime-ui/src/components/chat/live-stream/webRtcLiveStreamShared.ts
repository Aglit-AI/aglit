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
  videoCursorFree?: boolean;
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
    Number.isFinite(record.updatedAt) &&
    (record.videoCursorFree === undefined || typeof record.videoCursorFree === 'boolean')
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

const isAllowedIceServerUrl = (url: string): boolean => /^stuns?:/i.test(url);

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
  return normalized.length > 0 ? normalized : null;
};

export const normalizeWebRtcIceServers = (value: unknown): RTCIceServer[] => {
  if (Array.isArray(value)) {
    if (value.length === 0) return [];
    const servers = value.flatMap(server => {
      const urls = normalizeIceServerUrls(server?.urls);
      return urls ? [{ urls }] : [];
    });
    if (servers.length > 0) return servers;
  }
  return DEFAULT_WEBRTC_ICE_SERVERS.map(server => ({ ...server }));
};

export const normalizeWebRtcViewerTurnServers = (value: unknown): RTCIceServer[] => {
  if (!Array.isArray(value)) return [];
  return value.flatMap(server => {
    if (typeof server?.username !== 'string' || !server.username ||
        typeof server?.credential !== 'string' || !server.credential) return [];
    const rawUrls: unknown[] = Array.isArray(server.urls) ? server.urls : [server.urls];
    const urls = rawUrls
      .filter((url): url is string => typeof url === 'string')
      .map(url => url.trim())
      .filter(url => /^turns?:/i.test(url));
    return urls.length ? [{ urls, username: server.username, credential: server.credential }] : [];
  });
};

export const summarizeWebRtcIceServers = (iceServers: RTCIceServer[]) =>
  iceServers.map(server => ({ urls: server.urls }));

export const createWebRtcPeerConnectionConfiguration = (
  iceServers: RTCIceServer[]
): RTCConfiguration => ({ iceServers: normalizeWebRtcIceServers(iceServers) });

type RouteCandidate = { candidateType?: string; address?: string; ip?: string };

const getRouteCandidateAddress = (candidate: RouteCandidate): string =>
  (candidate.address ?? candidate.ip ?? '').toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');

export const isWebRtcTailnetAddress = (address: string): boolean => {
  if (!address.includes(':')) {
    const octets = address.split('.');
    return octets.length === 4 && octets.every(octet => /^(?:0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255) &&
      octets[0] === '100' && Number(octets[1]) >= 64 && Number(octets[1]) <= 127;
  }
  if (!/^[0-9a-f:.]+$/i.test(address)) return false;
  try {
    const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    return /^fd7a:115c:a1e0:/.test(canonical) || /^::ffff:64[4-7][0-9a-f]:[0-9a-f]{1,4}$/.test(canonical);
  } catch {
    return false;
  }
};

const isWebRtcTailnetHostCandidateLine = (line: string): boolean => {
  const fields = line.trim().split(/[ \t]+/);
  return /^(?:a=)?candidate:/i.test(fields[0] ?? '') &&
    fields[6]?.toLowerCase() === 'typ' && fields[7]?.toLowerCase() === 'host' &&
    isWebRtcTailnetAddress(fields[4] ?? '');
};

export const filterWebRtcTailnetCandidate = (candidate: RTCIceCandidateInit): RTCIceCandidateInit | null =>
  !candidate.candidate || isWebRtcTailnetHostCandidateLine(candidate.candidate) ? candidate : null;

export const filterWebRtcTailnetSdp = (sdp: string): string =>
  sdp.replace(/^a=candidate:[^\r\n]*(?:\r?\n|$)/gim, line =>
    isWebRtcTailnetHostCandidateLine(line) ? line : '');

// `direct-or-relay` runs direct and account-relay candidates in one ICE session
// (iceTransportPolicy 'all'): ICE prefers a direct pair when one works and uses
// the relay otherwise, so NAT-isolated hosts no longer wait out a direct-only
// attempt first. It is used only when account relay servers are configured.
export type WebRtcDesktopIceAttempt = 'direct-or-relay' | 'direct-udp' | 'turn-udp' | 'turn-tcp' | 'tailnet';

export const WEBRTC_DESKTOP_ICE_ORDER: readonly WebRtcDesktopIceAttempt[] = [
  'direct-or-relay', 'direct-udp', 'turn-udp', 'turn-tcp', 'tailnet',
];

export const getWebRtcDesktopIceAttempts = (
  turnServers: RTCIceServer[],
  accountRelayServers: RTCIceServer[] = []
): WebRtcDesktopIceAttempt[] => {
  const attempts: WebRtcDesktopIceAttempt[] = accountRelayServers.length ? ['direct-or-relay'] : ['direct-udp'];
  for (const transport of ['udp', 'tcp'] as const) {
    if (getWebRtcTurnServersForTransport(turnServers, transport).length) attempts.push(`turn-${transport}`);
  }
  return attempts;
};

export const getWebRtcTurnServersForTransport = (
  servers: RTCIceServer[],
  transport: 'udp' | 'tcp'
): RTCIceServer[] => servers.flatMap(server => {
  const urls = (Array.isArray(server.urls) ? server.urls : [server.urls]).filter(url => {
    const requested = /[?&]transport=(udp|tcp)(?:&|$)/i.exec(url)?.[1]?.toLowerCase();
    return (requested ?? (/^turns:/i.test(url) ? 'tcp' : 'udp')) === transport;
  });
  return urls.length ? [{ ...server, urls }] : [];
});

export const filterWebRtcDesktopIceCandidate = (
  line: string,
  attempt: WebRtcDesktopIceAttempt,
  side: 'viewer' | 'host'
): boolean => {
  if (!line) return true;
  if (attempt === 'tailnet') return isWebRtcTailnetHostCandidateLine(line);
  const fields = line.trim().split(/[ \t]+/);
  if (fields[2]?.toLowerCase() !== 'udp' || fields[6]?.toLowerCase() !== 'typ') return false;
  const type = fields[7]?.toLowerCase();
  if (attempt === 'direct-or-relay') return type === 'host' || type === 'srflx' || type === 'prflx' || type === 'relay';
  return attempt !== 'direct-udp' && side === 'viewer'
    ? type === 'relay'
    : type === 'host' || type === 'srflx' || type === 'prflx';
};

export const filterWebRtcDesktopIceSdp = (
  sdp: string,
  attempt: WebRtcDesktopIceAttempt,
  side: 'viewer' | 'host'
): string => sdp.replace(/^a=candidate:[^\r\n]*(?:\r?\n|$)/gim, line =>
  filterWebRtcDesktopIceCandidate(line, attempt, side) ? line : '');

export const addWebRtcDesktopIceAttemptToOffer = (sdp: string, attempt: WebRtcDesktopIceAttempt): string =>
  sdp.replace(/^m=/m, `a=x-aglit-ice-attempt:${attempt}${sdp.includes('\r\n') ? '\r\n' : '\n'}m=`);

export const readWebRtcDesktopIceAttemptFromOffer = (sdp: string) => {
  let attempt: WebRtcDesktopIceAttempt | null = null;
  let count = 0;
  const offer = sdp.replace(/^a=x-aglit-ice-attempt:([^\r\n]*)(?:\r?\n|$)/gm, (_line, value: string) => {
    count += 1;
    attempt = WEBRTC_DESKTOP_ICE_ORDER.find(candidate => candidate === value) ?? null;
    return '';
  });
  return { sdp: offer, attempt: count === 1 ? attempt : null };
};

export const isWebRtcTailnetCandidatePair = (
  local: RouteCandidate | null,
  remote: RouteCandidate | null
): boolean => !!local && !!remote && [local, remote].every(candidate =>
  (candidate.candidateType === 'host' || candidate.candidateType === 'prflx') &&
  isWebRtcTailnetAddress(getRouteCandidateAddress(candidate)));

export const watchWebRtcTailnetPath = (
  peer: RTCPeerConnection,
  onVerificationChanged: (verified: boolean) => void
) => {
  const listeners = new AbortController();
  const watched = new Set<RTCIceTransport>();
  let verified = false;
  const asRouteCandidate = (candidate: RTCIceCandidate | undefined): RouteCandidate | null =>
    candidate ? { address: candidate.address ?? undefined, candidateType: candidate.type ?? undefined } : null;
  const refresh = (): boolean => {
    if (listeners.signal.aborted) return false;
    const transports = new Set<RTCIceTransport>();
    const sctpTransport = peer.sctp?.transport.iceTransport;
    if (sctpTransport) transports.add(sctpTransport);
    for (const transceiver of peer.getTransceivers()) {
      const sender = transceiver.sender.transport?.iceTransport;
      const receiver = transceiver.receiver.transport?.iceTransport;
      if (sender) transports.add(sender);
      if (receiver) transports.add(receiver);
    }
    for (const transport of transports) {
      if (watched.has(transport)) continue;
      watched.add(transport);
      transport.addEventListener('selectedcandidatepairchange', refresh, { signal: listeners.signal });
      transport.addEventListener('statechange', refresh, { signal: listeners.signal });
    }
    const next = peer.connectionState === 'connected' && transports.size > 0 &&
      [...transports].every(transport => {
        if (transport.state !== 'connected' && transport.state !== 'completed') return false;
        const pair = transport.getSelectedCandidatePair?.();
        return isWebRtcTailnetCandidatePair(asRouteCandidate(pair?.local), asRouteCandidate(pair?.remote));
      });
    if (verified !== next) {
      verified = next;
      onVerificationChanged(verified);
    }
    return next;
  };
  peer.addEventListener('signalingstatechange', refresh, { signal: listeners.signal });
  peer.addEventListener('connectionstatechange', refresh, { signal: listeners.signal });
  return { refresh, dispose: () => listeners.abort() };
};

export const classifyWebRtcCandidatePair = (
  local: RouteCandidate | null,
  remote: RouteCandidate | null
): 'direct-lan' | 'direct-public' | 'host-relay' | 'tailnet' | 'unknown' => {
  if (!local || !remote) return 'unknown';
  const candidates = [local, remote];
  if (candidates.some(candidate => candidate.candidateType === 'relay')) return 'host-relay';
  const addresses = candidates.map(getRouteCandidateAddress);
  if (addresses.some(isWebRtcTailnetAddress)) return 'tailnet';
  if (addresses.some(address => !address || address.endsWith('.local'))) return 'unknown';
  const isLanAddress = (address: string) =>
    /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|169\.254\.|f[cd][\da-f]{2}:|fe[89ab][\da-f]:)/.test(address);
  return addresses.every(isLanAddress) ? 'direct-lan' : 'direct-public';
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

type SelectedCandidatePair = RTCStats & {
  localCandidateId: string;
  remoteCandidateId: string;
  selected?: boolean;
  nominated?: boolean;
  state?: string;
  currentRoundTripTime?: number;
  availableOutgoingBitrate?: number;
  availableIncomingBitrate?: number;
  bytesSent?: number;
  bytesReceived?: number;
};

export const getWebRtcSelectedCandidatePairs = (stats: RTCStatsReport): SelectedCandidatePair[] => {
  const transportPairIds = new Set<string>();
  const candidatePairs: SelectedCandidatePair[] = [];
  stats.forEach(report => {
    if (report.type === 'transport' && typeof report.selectedCandidatePairId === 'string') {
      transportPairIds.add(report.selectedCandidatePairId);
    } else if (report.type === 'candidate-pair') {
      candidatePairs.push(report as SelectedCandidatePair);
    }
  });
  if (transportPairIds.size > 0) return candidatePairs.filter(pair => transportPairIds.has(pair.id));
  const selected = candidatePairs.filter(pair => pair.selected === true);
  if (selected.length > 0) return selected;
  const nominated = candidatePairs.filter(pair => pair.nominated === true && pair.state === 'succeeded');
  return nominated.length === 1 ? nominated : [];
};

export const summarizeWebRtcSelectedCandidatePairs = async (peer: RTCPeerConnection) => {
  const stats = await peer.getStats();
  return getWebRtcSelectedCandidatePairs(stats).map(report => {
    const localCandidate = stats.get(report.localCandidateId) ?? null;
    const remoteCandidate = stats.get(report.remoteCandidateId) ?? null;
    return {
      route: classifyWebRtcCandidatePair(localCandidate, remoteCandidate),
      state: report.state ?? null,
      nominated: report.nominated ?? null,
      localCandidateType: (localCandidate as any)?.candidateType ?? null,
      localProtocol: (localCandidate as any)?.protocol ?? null,
      localRelayProtocol: localCandidate?.relayProtocol ?? null,
      localNetworkType: (localCandidate as any)?.networkType ?? null,
      remoteCandidateType: (remoteCandidate as any)?.candidateType ?? null,
      remoteProtocol: (remoteCandidate as any)?.protocol ?? null,
      currentRoundTripTime: report.currentRoundTripTime ?? null,
      bytesSent: report.bytesSent ?? null,
      bytesReceived: report.bytesReceived ?? null,
    };
  });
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
    candidateGatheringWindowMs?: number;
  }
): Promise<void> => {
  const resolveOnFirstCandidate = options?.resolveOnFirstCandidate === true;
  if (peer.iceGatheringState === 'complete') {
    return;
  }
  const gatheringWindow = options?.candidateGatheringWindowMs ?? 0;
  const hasCandidate = () => sdpHasIceCandidate(peer.localDescription?.sdp);
  if (resolveOnFirstCandidate && !gatheringWindow && hasCandidate()) {
    return;
  }

  const timeoutMs = options?.timeoutMs ?? ICE_GATHERING_TIMEOUT_MS;

  await new Promise<void>(resolve => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    let gatheringTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      globalThis.clearTimeout(gatheringTimer);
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

    // Give candidates from the same burst a short window to join the
    // offer, still bounded by the original deadline and gathering completion.
    const firstCandidate = () => {
      if (!gatheringWindow) finish();
      else gatheringTimer ??= globalThis.setTimeout(finish, gatheringWindow);
    };
    const handleCandidate = (event: Event) => {
      if ((event as RTCPeerConnectionIceEvent).candidate) firstCandidate();
    };

    peer.addEventListener('icegatheringstatechange', handleStateChange);
    if (resolveOnFirstCandidate) {
      peer.addEventListener('icecandidate', handleCandidate);
      if (gatheringWindow && hasCandidate()) firstCandidate();
    }
    timeoutId = globalThis.setTimeout(() => {
      if (gatheringTimer == null) console.warn('[WebRTCLiveStreamWindow] Timed out waiting for ICE gathering to complete', {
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
  windowNormalized?: { x: number; y: number };
  display?: { x: number; y: number };
  screen?: { x: number; y: number };
};

export type ResolvedInteractionTarget = {
  target: { x: number; y: number } | null;
  screen: { x: number; y: number } | null;
  coordinateSystem: WebRtcInputCoordinateSystem;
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

// Viewer timing metadata augments the canonical desktop/device event contract.
import type { WebRtcInputMessage as ControlMessage, WebRtcInputCoordinateSystem } from '@aglit-ai/types/device-control';
export type { WebRtcInputTarget, WebRtcInputCoordinateSystem } from '@aglit-ai/types/device-control';
export type WebRtcInputModifiers = NonNullable<Extract<ControlMessage, { type: 'key' }>['modifiers']>;
type ViewerMessage<T extends ControlMessage['type']> = Extract<ControlMessage, { type: T }> & {
  seq: number; sentAt: number; clientSentAtEpochMs?: number; inputDebugId?: string;
};
export type WebRtcInputFocusMessage = ViewerMessage<'focus'> & { focused: boolean };
export type WebRtcInputMoveMessage = ViewerMessage<'move'> & { coordinateSystem: WebRtcInputCoordinateSystem };
export type WebRtcInputClickMessage = ViewerMessage<'click'> & { coordinateSystem: WebRtcInputCoordinateSystem; clickType: 'left' | 'right' | 'double' };
export type WebRtcInputMouseButtonMessage = ViewerMessage<'mouseDown' | 'mouseDrag' | 'mouseUp'> & { coordinateSystem: WebRtcInputCoordinateSystem; clickType: 'left' | 'right' };
export type WebRtcInputDragMessage = ViewerMessage<'drag'> & { coordinateSystem: WebRtcInputCoordinateSystem };
export type WebRtcInputScrollMessage = ViewerMessage<'scroll'>;
export type WebRtcInputGestureMessage = ViewerMessage<'gesture'>;
export type WebRtcInputTypeMessage = ViewerMessage<'type'>;
export type WebRtcInputClipboardMessage = ViewerMessage<'clipboard'>;
export type WebRtcInputKeyMessage = ViewerMessage<'key'>;
export type WebRtcInputFileDropMessage = ViewerMessage<'fileDrop'>;
export type WebRtcInputMessage = WebRtcInputFocusMessage | WebRtcInputMoveMessage | WebRtcInputClickMessage |
  WebRtcInputMouseButtonMessage | WebRtcInputDragMessage | WebRtcInputScrollMessage | WebRtcInputGestureMessage |
  WebRtcInputTypeMessage | WebRtcInputClipboardMessage | WebRtcInputKeyMessage | WebRtcInputFileDropMessage;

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
