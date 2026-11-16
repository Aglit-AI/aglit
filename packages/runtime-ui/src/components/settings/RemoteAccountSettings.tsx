import { useEffect, useState, type ReactNode } from 'react';
import { getNativeRemoteDeviceId, isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { getRemoteDeviceId, getRemoteSessionClientId, getRemoteUserEmail } from '../../config/api';
import { useSettingsStore } from '../../stores/settingsStore';
import { useRemoteBootstrapStore } from '../../stores/remoteBootstrapStore';
import { DeferredSettingsDialog } from '../chat/dialog/DeferredSettingsDialog';
import { isElectronDesktopContext } from '../../config/app-execution-context';
import { useAuth } from '../../hooks/useAuth';
import { SettingsLoginDialog } from './SettingsLoginDialog';

const loadSettings = () => import('./SettingsDialog').then(module => ({ default: module.SettingsDialog }));
const loadVerification = () => import('../../pages/RemoteTwoFactorPage').then(module => ({ default: module.RemoteTwoFactorPage }));

function LocalAccountSettings({ onClose, children }: { onClose(): void; children: ReactNode }) {
  const auth = useAuth();
  if (!auth.isAuthResolved || auth.isAuthenticated) return children;
  return <SettingsLoginDialog isOpen onClose={onClose} isSigningIn={auth.isSigningIn}
    onGoogleSignIn={auth.signIn} onXSignIn={auth.signInWithX}
    onFacebookSignIn={auth.signInWithFacebook} onAppleSignIn={auth.signInWithApple}
    onMicrosoftSignIn={auth.signInWithMicrosoft} onEmailSignIn={auth.checkAuth} />;
}
const accountVerificationScope = (): string | null => {
  if (!isNativeRemoteSessionContext()) {
    const email = getRemoteUserEmail()?.trim().toLowerCase();
    return email ? JSON.stringify([email, getRemoteDeviceId(), getRemoteSessionClientId()]) : null;
  }
  const deviceId = getNativeRemoteDeviceId(), account = getRemoteUserEmail()?.trim().toLowerCase();
  const clientInstanceId = getRemoteSessionClientId();
  const nativeScope = (window as unknown as { __AGLIT_NATIVE_SESSION_SCOPE__?: unknown }).__AGLIT_NATIVE_SESSION_SCOPE__;
  return deviceId && account && clientInstanceId && typeof nativeScope === 'string' && nativeScope
    ? JSON.stringify([account, deviceId, clientInstanceId, nativeScope]) : null;
};

/** Account settings outlive selected-employee connection/recovery surfaces. */
export function RemoteAccountSettings() {
  const isOpen = useSettingsStore(state => state.isOpen && state.defaultTab !== 'menu');
  const isAccountTab = useSettingsStore(state => state.defaultTab === 'account');
  const onClose = useSettingsStore(state => state.closeSettings);
  const pairingRequired = useRemoteBootstrapStore(state => state.status === 'needs_2fa');
  const remoteAccountLabel = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const onRemoteAccountLogout = useRemoteBootstrapStore(state => state.onRemoteAccountLogout);
  const [verificationScope, setVerificationScope] = useState<string | null>(null);
  const currentScope = accountVerificationScope();
  useEffect(() => {
    if (!verificationScope) return;
    const check = () => { if (accountVerificationScope() !== verificationScope) setVerificationScope(null); };
    check();
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', check);
    window.addEventListener('aglitMobileAccountChanged', check);
    return () => {
      window.removeEventListener('aglitMobileBridgeRuntimeUpdated', check);
      window.removeEventListener('aglitMobileAccountChanged', check);
    };
  }, [verificationScope, currentScope]);
  const verifyConnection = currentScope ? () => {
    // This explicit user action opens the existing strong pairing page. It does
    // not discard a pin, change keys, revoke a session or fabricate a failure.
    const scope = accountVerificationScope();
    if (!scope || scope !== currentScope) return;
    setVerificationScope(scope);
    onClose();
  } : undefined;
  const settings = <DeferredSettingsDialog title="Settings" onClose={onClose} load={loadSettings}
    dialogProps={{ isOpen, onClose, remoteAccountLabel, onRemoteAccountLogout, onVerifyConnection: verifyConnection }} />;
  // Preserve the requested section, but keep its modal off the pairing form.
  return <>
    {isOpen && !pairingRequired && !verificationScope
      ? import.meta.env.DEV && isAccountTab && isElectronDesktopContext() && !remoteAccountLabel
        ? <LocalAccountSettings onClose={onClose}>{settings}</LocalAccountSettings>
        : settings
      : null}
    {verificationScope && verificationScope === currentScope ? <div role="dialog" aria-modal="true" aria-label="Verify teams"
      className="fixed inset-0 z-[100020] overflow-y-auto bg-white">
      <DeferredSettingsDialog title="Verify teams" onClose={() => setVerificationScope(null)} load={loadVerification}
        dialogProps={{ allowPreviouslyVerified: true, onComplete: () => setVerificationScope(null), onCancel: () => setVerificationScope(null) }} />
    </div> : null}
  </>;
}
