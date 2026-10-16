import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getRemoteUserEmail,
  getRemoteUserToken,
  getRemoteSessionBinding,
  getRemoteSessionId,
  getRemoteSessionToken,
  getPublicChatAuthSessionId,
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT,
} from '../../../config/api-auth-storage';
import { getDesktopWebAuthnUnavailableReason, hasNativeWebAuthnProvider } from './desktopWebAuthnClient';
import {
  DesktopWebAuthnViewerSession,
  type DesktopWebAuthnViewerState,
} from './desktopWebAuthnViewerSession';

const OFF: DesktopWebAuthnViewerState = { phase: 'off', request: null, message: null };

// Kept only in memory, never shown or logged. A matching email is not authentication.
export const readDesktopCredentialAuthFingerprint = (): string => JSON.stringify([
  getRemoteUserEmail(),
  getRemoteUserToken(),
  getPublicChatAuthSessionId(),
  getRemoteSessionBinding(),
  getRemoteSessionId(),
  getRemoteSessionToken(),
]);

export const useDesktopWebAuthnViewer = (scopeKey: string, availableForStream = true) => {
  const [capabilityRevision, setCapabilityRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setCapabilityRevision(value => value + 1);
    window.addEventListener('aglit-native-webauthn-ready', refresh);
    return () => window.removeEventListener('aglit-native-webauthn-ready', refresh);
  }, []);
  const [enabled, setEnabled] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [state, setState] = useState<DesktopWebAuthnViewerState>(OFF);
  const sessionRef = useRef<DesktopWebAuthnViewerSession | null>(null);
  const peerCleanupRef = useRef<(() => void) | null>(null);
  const consentRef = useRef<{ scope: string; auth: string } | null>(null);
  const capabilityStartupRef = useRef({ scope: scopeKey, deadline: Date.now() + 60_000 });
  const currentScopeRef = useRef(scopeKey);
  currentScopeRef.current = scopeKey;
  const unavailableReason = getDesktopWebAuthnUnavailableReason();

  const revoke = useCallback((message: string | null = null) => {
    consentRef.current = null;
    peerCleanupRef.current?.();
    const session = sessionRef.current;
    sessionRef.current = null;
    session?.dispose(message || 'Passkey forwarding is off.');
    setEnabled(false);
    setState({ ...OFF, message });
  }, []);

  const consentIsCurrent = useCallback(() => {
    const consent = consentRef.current;
    if (!consent || consent.scope !== currentScopeRef.current) return false;
    const fingerprint = readDesktopCredentialAuthFingerprint();
    return consentRef.current === consent && consent.auth === fingerprint;
  }, []);

  const enable = useCallback(() => {
    const reason = getDesktopWebAuthnUnavailableReason();
    if (reason) {
      setState({ ...OFF, message: reason });
      return;
    }
    const auth = readDesktopCredentialAuthFingerprint();
    const consent = consentRef.current;
    if (consent?.scope === currentScopeRef.current && consent.auth === auth) return;
    consentRef.current = { scope: currentScopeRef.current, auth };
    setGeneration(value => value + 1);
    setEnabled(true);
    setState({ phase: 'connecting', request: null, message: null });
  }, []);

  const attachPeer = useCallback((peer: RTCPeerConnection): (() => void) => {
    if (!consentIsCurrent()) return () => {};
    peerCleanupRef.current?.();
    // Replace the private channel, canceling rather than migrating its ceremony.
    if (sessionRef.current) {
      const previous = sessionRef.current;
      sessionRef.current = null;
      previous.dispose();
    }
    let session: DesktopWebAuthnViewerSession | null = null;
    let retired = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retries = 0;
    const connect = (): void => {
      if (retired || !consentIsCurrent() ||
          ['closed', 'failed'].includes(peer.connectionState) ||
          ['closed', 'failed'].includes(peer.iceConnectionState)) return;
      try {
        let nextSession: DesktopWebAuthnViewerSession | undefined;
        nextSession = new DesktopWebAuthnViewerSession({
          peer,
          isConsentCurrent: consentIsCurrent,
          onState: next => {
            if (sessionRef.current !== nextSession) return;
            setState(next);
          },
          onRevoked: () => {
            if (sessionRef.current !== nextSession) return;
            sessionRef.current = null;
            setState(OFF);
            if (!consentIsCurrent()) {
              consentRef.current = null;
              setEnabled(false);
              return;
            }
            // The host releases the closed channel slot. Recover on this same
            // authenticated peer without renewing video or replaying a ceremony.
            const delay = [1000, 3000, 10000][retries++];
            if (!retired && delay !== undefined &&
                !['closed', 'failed', 'disconnected'].includes(peer.connectionState)) {
              retryTimer = setTimeout(() => { retryTimer = null; connect(); }, delay);
            }
            console.info('[security-key] private-channel-unavailable');
          },
        });
        session = nextSession;
        sessionRef.current = nextSession;
      } catch {
        revoke('This connection could not create a private passkey channel.');
      }
    };
    connect();
    const cleanup = () => {
      if (peerCleanupRef.current === cleanup) peerCleanupRef.current = null;
      retired = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
      const current = session;
      session = null;
      if (sessionRef.current === current) sessionRef.current = null;
      current?.dispose('Passkey forwarding stopped because its stream connection ended.');
    };
    peerCleanupRef.current = cleanup;
    return cleanup;
  }, [consentIsCurrent, revoke]);

  useEffect(() => {
    if (!availableForStream || !hasNativeWebAuthnProvider()) {
      revoke();
      return;
    }
    // A capability response may arrive before native authentication adoption.
    // Recheck local readiness for a bounded startup window; do not recreate a
    // ready channel when an unchanged capability notification arrives.
    let timer: ReturnType<typeof setInterval> | null = null;
    if (capabilityStartupRef.current.scope !== scopeKey) {
      capabilityStartupRef.current = { scope: scopeKey, deadline: Date.now() + 60_000 };
    }
    const deadline = capabilityStartupRef.current.deadline;
    const activate = () => {
      if (!getDesktopWebAuthnUnavailableReason()) {
        if (!consentIsCurrent()) { revoke(); enable(); }
        if (timer !== null) clearInterval(timer);
        timer = null;
        return;
      }
      if (consentRef.current) revoke();
      if (Date.now() >= deadline && timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    timer = setInterval(activate, 1000);
    activate();
    return () => { if (timer !== null) clearInterval(timer); };
  }, [scopeKey, availableForStream, capabilityRevision, consentIsCurrent, enable, revoke]);

  useEffect(() => () => {
    consentRef.current = null;
    peerCleanupRef.current?.();
    const session = sessionRef.current;
    sessionRef.current = null;
    session?.dispose();
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const timeout = window.setTimeout(() => {
      if (!sessionRef.current && consentRef.current) {
        setState(OFF);
      }
    }, 60_000);
    return () => window.clearTimeout(timeout);
  }, [enabled, revoke]);

  useEffect(() => {
    const checkAccount = () => {
      if (consentRef.current && !consentIsCurrent()) {
        revoke('Passkey forwarding stopped because the signed-in account changed.');
      }
    };
    const stopOnLeave = () => revoke('Passkey forwarding stopped when this page closed.');
    const credentialsChanged = () => {
      // Credential getters may synchronously notify while adopting stored values.
      // Read first, then compare the latest owner so reentrant or unrelated
      // notifications cannot renew an already-current peer.
      const auth = readDesktopCredentialAuthFingerprint();
      const consent = consentRef.current;
      if (consent?.scope === currentScopeRef.current && consent.auth === auth) return;
      revoke();
      if (availableForStream && hasNativeWebAuthnProvider()) enable();
    };
    const storageChanged = (event: StorageEvent) => {
      if (
        event.oldValue !== event.newValue &&
        (event.key === null || /^aglit\.(remoteSession\.|remoteUser\.|publicChat\.)/.test(event.key))
      ) {
        credentialsChanged();
      } else {
        checkAccount();
      }
    };
    window.addEventListener('storage', storageChanged);
    window.addEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, credentialsChanged);
    window.addEventListener('pagehide', stopOnLeave);
    // Also cover same-tab account changes that do not produce a storage event.
    const interval = enabled ? window.setInterval(checkAccount, 1_000) : null;
    return () => {
      window.removeEventListener('storage', storageChanged);
      window.removeEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, credentialsChanged);
      window.removeEventListener('pagehide', stopOnLeave);
      if (interval !== null) window.clearInterval(interval);
    };
  }, [availableForStream, consentIsCurrent, enable, enabled, revoke]);

  return {
    enabled: enabled && consentIsCurrent(),
    generation,
    state,
    unavailableReason,
    attachPeer,
    enable,
    disable: revoke,
    toggle: () => {
      if (enabled) revoke();
      else enable();
    },
  };
};

export type DesktopWebAuthnViewerControls = ReturnType<typeof useDesktopWebAuthnViewer>;
