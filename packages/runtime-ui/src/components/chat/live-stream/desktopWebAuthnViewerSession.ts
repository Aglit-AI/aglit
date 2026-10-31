import {
  MAX_WEB_AUTHN_MESSAGE_BYTES,
  WEB_AUTHN_CHANNEL_LABEL,
  parseWebAuthnHostMessage,
  parseWebAuthnViewerMessage,
  type WebAuthnError,
  type WebAuthnViewerMessage,
} from '../../../../../desktop-app/shared/auth/desktop-webauthn-protocol';
import {
  desktopWebAuthnIsUvpaa,
  performDesktopWebAuthnRequest,
  readDesktopWebAuthnRequest,
  serializeDesktopWebAuthnCredential,
  type DesktopWebAuthnRequest,
  hasNativeWebAuthnProvider,
  WEB_AUTHN_APP_GUIDANCE,
} from './desktopWebAuthnClient';

export type DesktopWebAuthnViewerState = {
  phase: 'off' | 'connecting' | 'ready' | 'working';
  message: string | null;
  request: Pick<DesktopWebAuthnRequest, 'requestId' | 'operation' | 'origin'> | null;
};

type PendingRequest = {
  request: DesktopWebAuthnRequest;
  abort: AbortController;
  timer: ReturnType<typeof setTimeout>;
  processing: boolean;
};

const toError = (error: unknown): WebAuthnError => ({
  name: (error instanceof Error ? error.name : 'UnknownError').slice(0, 128) || 'UnknownError',
  message: (error instanceof Error ? error.message : 'The browser could not complete this request.').slice(0, 1024),
});

/** A session owns one private channel and never resumes credential consent after loss. */
export class DesktopWebAuthnViewerSession {
  private readonly channel: RTCDataChannel;
  private disposed = false;
  private ready = false;
  private enableSent = false;
  private pending: PendingRequest | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private handshakeTimeout: ReturnType<typeof setTimeout> | null = null;
  private capabilityTimeout: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: {
    peer: RTCPeerConnection;
    isConsentCurrent: () => boolean;
    onState: (state: DesktopWebAuthnViewerState) => void;
    onRevoked: (message: string) => void;
  }) {
    this.channel = options.peer.createDataChannel(WEB_AUTHN_CHANNEL_LABEL, { ordered: true });
    this.channel.addEventListener('open', this.handleOpen);
    this.channel.addEventListener('message', this.handleMessage);
    this.channel.addEventListener('close', this.handleLoss);
    this.channel.addEventListener('error', this.handleLoss);
    options.peer.addEventListener('connectionstatechange', this.handlePeerState);
    options.peer.addEventListener('iceconnectionstatechange', this.handlePeerState);
    this.handshakeTimeout = setTimeout(
      () => this.dispose('Passkey forwarding did not connect. Check the extension on the remote desktop.'),
      30_000
    );
    if (this.channel.readyState === 'open') this.handleOpen();
  }

  private publish(message: string | null = null): void {
    if (this.disposed) return;
    const request = this.pending?.request;
    this.options.onState({
      phase: this.pending ? 'working' : this.ready ? 'ready' : 'connecting',
      message,
      request: request
        ? { requestId: request.requestId, operation: request.operation, origin: request.origin }
        : null,
    });
  }

  private hasConsent(): boolean {
    if (this.disposed) return false;
    const current = this.options.isConsentCurrent();
    if (this.disposed) return false;
    if (current) return true;
    this.dispose('Passkey forwarding stopped because the account or desktop changed.');
    return false;
  }

  private send(message: WebAuthnViewerMessage): void {
    if (message.type !== 'disable' && !this.hasConsent()) {
      throw new Error('Passkey forwarding consent has ended.');
    }
    if (this.channel.readyState !== 'open' || !parseWebAuthnViewerMessage(message)) {
      throw new Error('The private passkey connection is unavailable or the response is too large.');
    }
    if (this.channel.bufferedAmount > MAX_WEB_AUTHN_MESSAGE_BYTES) {
      throw new Error('The private passkey connection is congested.');
    }
    const serialized = JSON.stringify(message);
    const transportLimit = this.options.peer.sctp?.maxMessageSize;
    if (
      typeof transportLimit === 'number' && transportLimit > 0 &&
      new TextEncoder().encode(serialized).byteLength > transportLimit
    ) {
      throw new Error('The passkey response exceeds this connection’s message size limit.');
    }
    this.channel.send(serialized);
  }

  private handleOpen = (): void => {
    if (!this.hasConsent() || this.enableSent) return;
    // Report the local authenticator capability without claiming browser policy access.
    const capability = Promise.resolve().then(desktopWebAuthnIsUvpaa).catch(() => false);
    const bounded = new Promise<boolean>(resolve => {
      this.capabilityTimeout = setTimeout(() => resolve(false), 5_000);
      void capability.then(resolve);
    });
    void bounded.then(isUvpaa => {
      if (this.capabilityTimeout !== null) clearTimeout(this.capabilityTimeout);
      this.capabilityTimeout = null;
      if (!this.hasConsent() || this.enableSent) return;
      try {
        this.send({ type: 'enable', isUvpaa });
        this.enableSent = true;
        this.heartbeat = setInterval(() => {
          if (!this.hasConsent()) return;
          try {
            this.send({ type: 'heartbeat' });
          } catch {
            this.handleLoss();
          }
        }, 3_000);
      } catch {
        this.handleLoss();
      }
    });
  };

  private handlePeerState = (): void => {
    if (
      ['disconnected', 'failed', 'closed'].includes(this.options.peer.connectionState) ||
      ['disconnected', 'failed', 'closed'].includes(this.options.peer.iceConnectionState)
    ) {
      this.handleLoss();
    }
  };

  private handleLoss = (): void => {
    console.info('[security-key] private-channel-lost');
    this.dispose('Passkey forwarding stopped when the stream connection ended. Enable it again to reconnect.');
  };

  private handleMessage = (event: MessageEvent): void => {
    if (!this.hasConsent()) return;
    const message = typeof event.data === 'string' ? parseWebAuthnHostMessage(event.data) : null;
    if (!message) {
      this.dispose('The remote desktop sent an invalid passkey message.');
      return;
    }
    if (message.type === 'status') {
      console.info('[security-key] private-channel-status', message.state);
      if (message.state === 'error') {
        this.dispose(message.message || 'Passkey forwarding is unavailable on this desktop.');
        return;
      }
      if (!this.enableSent) {
        this.dispose('The remote desktop returned an unexpected passkey response.');
        return;
      }
      this.ready = true;
      if (this.handshakeTimeout !== null) clearTimeout(this.handshakeTimeout);
      this.handshakeTimeout = null;
      this.publish();
      return;
    }
    if (message.type === 'cancel') {
      if (this.pending?.request.requestId === message.requestId) {
        this.clearPending();
        this.publish('The website canceled its passkey request.');
      }
      return;
    }
    if (!this.ready) {
      this.dispose('The remote desktop requested a passkey before forwarding was ready.');
      return;
    }
    if (this.pending) {
      if (this.pending.request.requestId === message.requestId) {
        this.dispose('The remote desktop repeated an active passkey request.');
        return;
      }
      this.replyError(message.requestId, { name: 'InvalidStateError', message: 'Another passkey request is already pending.' });
      return;
    }
    try {
      const request = readDesktopWebAuthnRequest(message);
      const pending: PendingRequest = {
        request,
        abort: new AbortController(),
        processing: false,
        timer: setTimeout(() => {
          if (this.pending !== pending) return;
          this.reject('The passkey request timed out.');
        }, request.timeoutMs),
      };
      this.pending = pending;
      // Forwarding belongs to the current authenticated stream.
      // Send the real website challenge directly to its browser/provider prompt;
      // do not insert another Aglit credential-consent dialog.
      this.performPendingRequest();
    } catch (error) {
      this.replyError(message.requestId, toError(error));
      this.publish('The remote website did not provide a valid HTTPS passkey request.');
    }
  };

  private replyError(requestId: number, error: WebAuthnError): void {
    try {
      this.send({ type: 'result', requestId, error });
    } catch {
      this.handleLoss();
    }
  }

  private performPendingRequest(): void {
    const pending = this.pending;
    if (!pending || pending.processing || !this.hasConsent() || !this.ready) return;
    pending.processing = true;
    this.publish();
    try {
      const operation = performDesktopWebAuthnRequest(pending.request, pending.abort.signal);
      void operation.then(credential => {
        if (this.pending !== pending || !this.hasConsent()) return;
        const responseJson = serializeDesktopWebAuthnCredential(credential, pending.request);
        this.send({ type: 'result', requestId: pending.request.requestId, responseJson });
        console.info('[security-key] response-sent');
        this.clearPending();
        this.publish('The passkey response was sent to the remote website.');
      }).catch(error => this.failOperation(pending, error));
    } catch (error) {
      this.failOperation(pending, error);
    }
  }

  private failOperation(pending: PendingRequest, error: unknown): void {
    if (this.pending !== pending || !this.hasConsent()) return;
    const failure = toError(error);
    const name = ['AbortError', 'NotAllowedError', 'NotSupportedError', 'SecurityError', 'DataError', 'InvalidStateError'].includes(failure.name) ? failure.name : 'UnknownError';
    console.info('[security-key] forwarding-failed', name);
    this.replyError(pending.request.requestId, failure);
    this.clearPending();
    const browserRejectedProxy = !hasNativeWebAuthnProvider() && (
      failure.name === 'SecurityError' ||
      /remoteDesktopClientOverride|origin.*not permitted|remote desktop policy/i.test(failure.message)
    );
    this.publish(browserRejectedProxy ? WEB_AUTHN_APP_GUIDANCE
      : failure.message || 'The security-key request was canceled.');
  }

  reject(message = 'The passkey request was canceled.'): void {
    const pending = this.pending;
    if (!pending || !this.hasConsent()) return;
    this.replyError(pending.request.requestId, { name: 'NotAllowedError', message });
    this.clearPending();
    this.publish(message);
  }

  private clearPending(): void {
    const pending = this.pending;
    this.pending = null;
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.abort.abort();
  }

  dispose(message = 'Passkey forwarding is off.'): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearPending();
    if (this.heartbeat !== null) clearInterval(this.heartbeat);
    if (this.handshakeTimeout !== null) clearTimeout(this.handshakeTimeout);
    if (this.capabilityTimeout !== null) clearTimeout(this.capabilityTimeout);
    this.channel.removeEventListener('open', this.handleOpen);
    this.channel.removeEventListener('message', this.handleMessage);
    this.channel.removeEventListener('close', this.handleLoss);
    this.channel.removeEventListener('error', this.handleLoss);
    this.options.peer.removeEventListener('connectionstatechange', this.handlePeerState);
    this.options.peer.removeEventListener('iceconnectionstatechange', this.handlePeerState);
    try {
      if (this.enableSent && this.channel.readyState === 'open') this.send({ type: 'disable' });
    } catch {
      // The host's bounded lease also expires if the channel cannot deliver disable.
    }
    this.channel.close();
    this.options.onRevoked(message);
  }
}
