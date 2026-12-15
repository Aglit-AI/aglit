import {
  getRemoteSessionId,
  getRemoteSessionToken,
  getRemoteUserEmail,
  PUBLIC_CHAT_AUTH_CHANGED_EVENT,
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT,
} from '../../../config/api-auth-storage';
import { readDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';

export const DIRECT_DESKTOP_STANDBY_CHANNEL = 'aglit-desktop-standby-v1';
// A parked peer has stopped capture on the computer, so it only holds an idle
// connection. Keep it long enough to cover switching employees and coming back.
export const DIRECT_DESKTOP_STANDBY_MS = 120_000;
const MAX_PARKED_DIRECT_PEERS = 3;

type StandbyAction = 'park' | 'resume';

export type DirectDesktopStandbyPeer = {
  key: string;
  peer: RTCPeerConnection;
  channel: RTCDataChannel;
  reliableInput: RTCDataChannel;
  volatileInput: RTCDataChannel;
  cursor: RTCDataChannel | null;
  media: MediaStream;
  sessionId: string;
  chatSessionId: string;
  employeeId: string;
  since: number;
};

type ParkedPeer = {
  connection: DirectDesktopStandbyPeer;
  parked: Promise<boolean>;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
};
const parked = new Map<string, ParkedPeer>();

export function directDesktopStandbyKey(deviceId: string, viewerBindingKey: string): string | null {
  const account = getRemoteUserEmail()?.trim().toLowerCase();
  const session = getRemoteSessionId();
  const { cacheEpoch } = useRemoteScopeStore.getState();
  return account && session && getRemoteSessionToken()
    ? JSON.stringify([account, session, cacheEpoch, deviceId, viewerBindingKey])
    : null;
}

export function isDirectDesktopPeerHealthy(connection: DirectDesktopStandbyPeer): boolean {
  return connection.peer.connectionState === 'connected' && connection.channel.readyState === 'open' &&
    connection.reliableInput.readyState === 'open' && connection.volatileInput.readyState === 'open' &&
    connection.media.getVideoTracks().some(track => track.readyState === 'live');
}

export function sendDirectDesktopStandbyAction(
  channel: RTCDataChannel,
  action: StandbyAction,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted || channel.readyState !== 'open') return Promise.resolve(false);
  return new Promise(resolve => {
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      channel.removeEventListener('message', message);
      channel.removeEventListener('close', closed);
      signal?.removeEventListener('abort', closed);
      resolve(ok);
    };
    const closed = () => finish(false);
    const message = (event: MessageEvent) => {
      if (event.data === action + ':ok') finish(true);
      else if (event.data === action + ':unavailable') finish(false);
    };
    const timer = setTimeout(closed, action === 'park' ? 1_000 : 2_500);
    channel.addEventListener('message', message);
    channel.addEventListener('close', closed);
    signal?.addEventListener('abort', closed, { once: true });
    try { channel.send(action); } catch { finish(false); }
  });
}

function detachParkedPeer(key: string): ParkedPeer | undefined {
  const entry = parked.get(key);
  if (!entry) return;
  parked.delete(key);
  clearTimeout(entry.timer);
  if (!parked.size) {
    window.removeEventListener('pagehide', clearParkedPeers);
    window.removeEventListener('remoteSessionAuthRequired', clearParkedPeers);
    window.removeEventListener(PUBLIC_CHAT_AUTH_CHANGED_EVENT, clearParkedPeers);
    window.removeEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, clearParkedPeersOnPrincipalChange);
    window.removeEventListener('aglitMobileAccountChanged', clearParkedPeers);
    window.removeEventListener('aglitMobileAppStateChange', clearParkedPeerWhenHidden);
    window.removeEventListener('storage', clearParkedPeerOnAccountChange);
    document.removeEventListener('visibilitychange', clearParkedPeerWhenHidden);
  }
  return entry;
}

function closeParkedPeer(key: string): void {
  detachParkedPeer(key)?.connection.peer.close();
}

function clearParkedPeers(): void {
  for (const key of parked.keys()) closeParkedPeer(key);
}

function clearParkedPeersOnPrincipalChange(event: Event): void {
  const key = (event as CustomEvent<{ key?: string }>).detail?.key;
  // Switching devices loads another connection's credentials. Its session ID
  // and current authorization are still checked before a peer can be claimed.
  if (!key || !/^aglit\.remoteSession\.(?:token|sessionId|binding\.v1)(?:\.scope\.v2\.|$)/.test(key)) {
    clearParkedPeers();
  }
}

function clearParkedPeerOnAccountChange(event: StorageEvent): void {
  if (!event.key || event.key === 'aglit.remoteUser.email' ||
      event.key.startsWith('aglit.publicChat.')) clearParkedPeers();
}

function clearParkedPeerWhenHidden(): void {
  if (document.visibilityState === 'hidden' || !readDocumentVisibility()) clearParkedPeers();
}

export function parkDirectDesktopPeer(connection: DirectDesktopStandbyPeer): void {
  const key = connection.key;
  closeParkedPeer(key);
  // During a return, the outgoing peer can finish parking before the incoming
  // one is claimed. Allow both to be capture-free until that claim.
  if (parked.size >= MAX_PARKED_DIRECT_PEERS) closeParkedPeer(parked.keys().next().value!);
  const pending = sendDirectDesktopStandbyAction(connection.channel, 'park');
  parked.set(key, {
    connection,
    parked: pending,
    expiresAt: Date.now() + DIRECT_DESKTOP_STANDBY_MS,
    timer: setTimeout(() => closeParkedPeer(key), DIRECT_DESKTOP_STANDBY_MS),
  });
  window.addEventListener('pagehide', clearParkedPeers);
  window.addEventListener('remoteSessionAuthRequired', clearParkedPeers);
  window.addEventListener(PUBLIC_CHAT_AUTH_CHANGED_EVENT, clearParkedPeers);
  window.addEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, clearParkedPeersOnPrincipalChange);
  window.addEventListener('aglitMobileAccountChanged', clearParkedPeers);
  window.addEventListener('aglitMobileAppStateChange', clearParkedPeerWhenHidden);
  window.addEventListener('storage', clearParkedPeerOnAccountChange);
  document.addEventListener('visibilitychange', clearParkedPeerWhenHidden);
  void pending.then(ok => {
    if (!ok && parked.get(key)?.connection === connection) closeParkedPeer(key);
  });
}

export async function takeDirectDesktopPeer(key: string): Promise<DirectDesktopStandbyPeer | null> {
  const entry = parked.get(key);
  if (!entry) {
    if (parked.size >= MAX_PARKED_DIRECT_PEERS) closeParkedPeer(parked.keys().next().value!);
    return null;
  }
  if (!await entry.parked || parked.get(key) !== entry) return null;
  const { connection } = entry;
  if (Date.now() >= entry.expiresAt || !isDirectDesktopPeerHealthy(connection)) {
    closeParkedPeer(key);
    return null;
  }
  return detachParkedPeer(key)?.connection ?? null;
}
