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
  const consentRef = useRef<{ scope: string; auth: string } | null>(null);
  const currentScopeRef = useRef(scopeKey);
  currentScopeRef.current = scopeKey;
  const unavailableReason = getDesktopWebAuthnUnavailableReason();

  const revoke = useCallback((message: string | null = null) => {
    consentRef.current = null;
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
    consentRef.current = { scope: currentScopeRef.current, auth: readDesktopCredentialAuthFingerprint() };
    setGeneration(value => value + 1);
    setEnabled(true);
    setState({ phase: 'connecting', request: null, message: null });
  }, []);

  const attachPeer = useCallback((peer: RTCPeerConnection): (() => void) => {
    if (!consentIsCurrent()) return () => {};
    // Replace the private channel, canceling rather than migrating its ceremony.
    if (sessionRef.current) {
      const previous = sessionRef.current;
      sessionRef.current = null;
      previous.dispose();
    }
    let session: DesktopWebAuthnViewerSession;
    try {
      session = new DesktopWebAuthnViewerSession({
        peer,
        isConsentCurrent: consentIsCurrent,
        onState: next => {
          if (sessionRef.current !== session) return;
          setState(next);
        },
        onRevoked: message => {
          if (sessionRef.current !== session) return;
          sessionRef.current = null;
          if (!consentIsCurrent()) {
            consentRef.current = null;
            setEnabled(false);
          }
          setState(OFF);
        },
      });
      sessionRef.current = session;
    } catch {
      revoke('This connection could not create a private passkey channel.');
      return () => {};
    }
    return () => session.dispose('Passkey forwarding stopped because its stream connection ended.');
  }, [consentIsCurrent, revoke]);

  useEffect(() => {
    revoke();
    if (availableForStream && hasNativeWebAuthnProvider()) enable();
    return () => {
      consentRef.current = null;
      const session = sessionRef.current;
      sessionRef.current = null;
      session?.dispose();
    };
  }, [scopeKey, availableForStream, capabilityRevision, enable, revoke]);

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
