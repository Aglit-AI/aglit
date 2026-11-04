import {
  MAX_WEB_AUTHN_MESSAGE_BYTES,
  parseWebAuthnViewerMessage,
  type WebAuthnHostMessage,
} from '../../../../desktop-app/shared/auth/desktop-webauthn-protocol';

type NativeReply = {
  success?: boolean;
  error?: string;
  requests?: Array<{ requestId: number; type: 'create' | 'get' | 'isUvpaa'; requestDetailsJson?: string }>;
  cancelledRequestIds?: number[];
};

/** One private ordered channel, one viewer, one native lease. Never use a fanout bus. */
export function attachDesktopWebAuthnHost(options: {
  channel: RTCDataChannel;
  peer: RTCPeerConnection;
  scope: { webrtcSessionId: string; chatSessionId: string; streamId: string };
  invoke: (channel: string, payload: unknown) => Promise<unknown>;
  isCurrent: () => boolean;
  onClosed?: () => void;
}): () => void {
  const { channel, peer } = options;
  const leaseId = crypto.randomUUID();
  let enabled = false;
  let closed = false;
  let attaching = false;
  let pendingRequestId: number | null = null;
  let pendingSince = 0;
  let lastHeartbeat = Date.now();
  let pollInFlight = false;
  let timer: number | null = null;
  const retiredRequests = new Set<number>();
  const retire = (requestId: number) => {
    retiredRequests.add(requestId);
    if (retiredRequests.size > 32) retiredRequests.delete(retiredRequests.values().next().value!);
  };
  const invoke = (command: Record<string, unknown>) => options.invoke('remote-desktop:webauthn', {
    ...options.scope,
    command: { ...command, leaseId },
  }) as Promise<NativeReply>;
  const send = (message: WebAuthnHostMessage) => {
    if (closed || channel.readyState !== 'open') return;
    const json = JSON.stringify(message);
    const negotiatedMax = peer.sctp?.maxMessageSize;
    const maxBytes = negotiatedMax && negotiatedMax > 0
      ? Math.min(MAX_WEB_AUTHN_MESSAGE_BYTES, negotiatedMax) : MAX_WEB_AUTHN_MESSAGE_BYTES;
    if (new TextEncoder().encode(json).length > maxBytes ||
        channel.bufferedAmount > MAX_WEB_AUTHN_MESSAGE_BYTES) {
      close();
      return;
    }
    try { channel.send(json); } catch { close(); }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    enabled = false;
    if (timer !== null) window.clearInterval(timer);
    timer = null;
    pendingRequestId = null;
    channel.removeEventListener('message', onMessage);
    channel.removeEventListener('close', close);
    channel.removeEventListener('error', close);
    peer.removeEventListener('connectionstatechange', onPeerState);
    peer.removeEventListener('iceconnectionstatechange', onPeerState);
    // Also releases an attach that is currently awaiting the native extension.
    void invoke({ action: 'detach' }).catch(() => undefined);
    channel.close();
    options.onClosed?.();
  };
  const fail = (message: string) => {
    send({ type: 'status', state: 'error', message });
    close();
  };
  const onPeerState = () => {
    if (['disconnected', 'failed', 'closed'].includes(peer.connectionState) ||
        ['disconnected', 'failed', 'closed'].includes(peer.iceConnectionState)) close();
  };
  const poll = async () => {
    if (closed || !enabled || pollInFlight) return;
    if (!options.isCurrent() || Date.now() - lastHeartbeat > 10_000) {
      close();
      return;
    }
    pollInFlight = true;
    try {
      if (pendingRequestId !== null && Date.now() - pendingSince >= 120_000) {
        const requestId = pendingRequestId;
        pendingRequestId = null;
        retire(requestId);
        send({ type: 'cancel', requestId });
        await invoke({ action: 'complete', requestId, error: { name: 'NotAllowedError', message: 'Authentication timed out' } });
      }
      const result = await invoke({ action: 'poll' });
      if (closed) return;
      if (!result.success) { fail(result.error || 'Authentication bridge is unavailable'); return; }
      for (const requestId of result.cancelledRequestIds ?? []) {
        if (pendingRequestId === requestId) {
          pendingRequestId = null;
          retire(requestId);
          send({ type: 'cancel', requestId });
        }
      }
      for (const request of result.requests ?? []) {
        if (request.type === 'isUvpaa') continue; // Native extension answers capability probes.
        if (request.requestId === pendingRequestId) continue;
        if (pendingRequestId !== null || !request.requestDetailsJson) {
          await invoke({ action: 'complete', requestId: request.requestId,
            error: { name: 'NotAllowedError', message: 'Another authentication request is active' } });
          continue;
        }
        pendingRequestId = request.requestId;
        pendingSince = Date.now();
        send({ type: 'request', requestId: request.requestId, operation: request.type,
          requestDetailsJson: request.requestDetailsJson });
      }
    } catch {
      if (!closed) fail('Authentication bridge disconnected');
    } finally {
      pollInFlight = false;
    }
  };
  const onMessage = (event: MessageEvent) => {
    if (closed || !options.isCurrent() || typeof event.data !== 'string') return;
    const message = parseWebAuthnViewerMessage(event.data);
    if (!message) { fail('Invalid authentication message'); return; }
    if (message.type === 'disable') { close(); return; }
    if (message.type === 'heartbeat') { if (enabled || attaching) lastHeartbeat = Date.now(); return; }
    if (message.type === 'enable') {
      if (enabled || attaching) return;
      attaching = true;
      lastHeartbeat = Date.now();
      void invoke({ action: 'attach', isUvpaa: message.isUvpaa }).then(result => {
        attaching = false;
        if (closed) { void invoke({ action: 'detach' }).catch(() => undefined); return; }
        if (!result.success) { fail(result.error || 'Connect the Aglit authentication extension on the remote desktop'); return; }
        enabled = true;
        send({ type: 'status', state: 'ready' });
        timer = window.setInterval(() => { void poll(); }, 1_000);
        void poll();
      }).catch(() => { if (!closed) fail('Authentication bridge is unavailable'); });
      return;
    }
    if (message.type !== 'result') return;
    if (!enabled || message.requestId !== pendingRequestId) {
      // Browser completion can already be in flight when host cancellation wins.
      if (retiredRequests.has(message.requestId)) return;
      fail('Stale authentication response');
      return;
    }
    pendingRequestId = null;
    retire(message.requestId);
    void invoke({ action: 'complete', requestId: message.requestId,
      ...(message.error ? { error: message.error } : { responseJson: message.responseJson }),
    }).then(result => {
      if (!closed && !result.success) fail('The authentication request is no longer active');
    }).catch(() => { if (!closed) fail('Authentication bridge disconnected'); });
  };
  channel.addEventListener('message', onMessage);
  channel.addEventListener('close', close);
  channel.addEventListener('error', close);
  peer.addEventListener('connectionstatechange', onPeerState);
  peer.addEventListener('iceconnectionstatechange', onPeerState);
  return close;
}
