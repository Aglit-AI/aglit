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
import { getDesktopWebAuthnUnavailableReason } from './desktopWebAuthnClient';
import {
  DesktopWebAuthnViewerSession,
  type DesktopWebAuthnViewerState,
} from './desktopWebAuthnViewerSession';

const OFF: DesktopWebAuthnViewerState = { phase: 'off', request: null, message: null };

// Kept only in memory, never shown or logged. A matching email is not authentication.
const readAuthFingerprint = (): string => JSON.stringify([
  getRemoteUserEmail(),
  getRemoteUserToken(),
  getPublicChatAuthSessionId(),
  getRemoteSessionBinding(),
  getRemoteSessionId(),
  getRemoteSessionToken(),
]);

export const useDesktopWebAuthnViewer = (scopeKey: string) => {
  const [, setCapabilityRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setCapabilityRevision(value => value + 1);
    window.addEventListener('aglit-native-webauthn-ready', refresh);
    return () => window.removeEventListener('aglit-native-webauthn-ready', refresh);
  }, []);
  const [enabled, setEnabled] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [state, setState] = useState<DesktopWebAuthnViewerState>(OFF);
  const sessionRef = useRef<DesktopWebAuthnViewerSession | null>(null);
  const consentRef = useRef<{ scope: string; auth: string } | null>(null);
  const currentScopeRef = useRef(scopeKey);
  currentScopeRef.current = scopeKey;
  const unavailableReason = getDesktopWebAuthnUnavailableReason();

  const revoke = useCallback((message = 'Passkey forwarding is off.') => {
    consentRef.current = null;
    const session = sessionRef.current;
    sessionRef.current = null;
    session?.dispose(message);
    setEnabled(false);
    setState({ ...OFF, message });
  }, []);

  const consentIsCurrent = useCallback(() => {
    const consent = consentRef.current;
    if (!consent || consent.scope !== currentScopeRef.current) return false;
    const fingerprint = readAuthFingerprint();
    return consentRef.current === consent && consent.auth === fingerprint;
  }, []);

  const enable = useCallback(() => {
    const reason = getDesktopWebAuthnUnavailableReason();
    if (reason) {
      setState({ ...OFF, message: reason });
      return;
    }
    consentRef.current = { scope: currentScopeRef.current, auth: readAuthFingerprint() };
    setEnabled(true);
    setState({ phase: 'connecting', request: null, message: null });
  }, []);

  const attachPeer = useCallback((peer: RTCPeerConnection): (() => void) => {
    if (!consentIsCurrent()) return () => {};
    // Only the explicit enabling reconnect may create a new credential session.
    // Existing session disposal revokes consent instead of migrating a live prompt.
    if (sessionRef.current) {
      revoke('Passkey forwarding stopped because its stream connection changed.');
      return () => {};
    }
    let session: DesktopWebAuthnViewerSession;
    try {
      session = new DesktopWebAuthnViewerSession({
        peer,
        isConsentCurrent: consentIsCurrent,
        onState: next => {
          if (sessionRef.current !== session) return;
          setState(next);
          if (next.request || next.message) setPanelOpen(true);
        },
        onRevoked: message => {
          if (sessionRef.current !== session) return;
          sessionRef.current = null;
          consentRef.current = null;
          setEnabled(false);
          setState({ ...OFF, message });
          setPanelOpen(true);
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
    setPanelOpen(false);
    return () => {
      consentRef.current = null;
      const session = sessionRef.current;
      sessionRef.current = null;
      session?.dispose();
    };
  }, [scopeKey, revoke]);

  useEffect(() => {
    if (!enabled) return;
    const timeout = window.setTimeout(() => {
      if (!sessionRef.current && consentRef.current) {
        revoke('Passkey forwarding could not connect. Wait for the stream to reconnect, then enable it again.');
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
      if (consentRef.current) revoke('Passkey forwarding stopped because authentication changed. Enable it again after signing in.');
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
  }, [consentIsCurrent, enabled, revoke]);

  return {
    enabled: enabled && consentIsCurrent(),
    panelOpen,
    state,
    unavailableReason,
    attachPeer,
    enable,
    disable: revoke,
    openPanel: () => setPanelOpen(true),
    closePanel: () => {
      sessionRef.current?.reject();
      setPanelOpen(false);
    },
    approve: () => sessionRef.current?.approve(),
    reject: () => sessionRef.current?.reject(),
  };
};

export type DesktopWebAuthnViewerControls = ReturnType<typeof useDesktopWebAuthnViewer>;
