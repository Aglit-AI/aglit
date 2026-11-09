import { useEffect, useState } from 'react';
import { getNativeRemoteDeviceId, isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { getRemoteSessionClientId, getRemoteUserEmail } from '../../config/api';
import { useSettingsStore } from '../../stores/settingsStore';
import { useRemoteBootstrapStore } from '../../stores/remoteBootstrapStore';
import { DeferredSettingsDialog } from '../chat/dialog/DeferredSettingsDialog';

const loadSettings = () => import('./SettingsDialog').then(module => ({ default: module.SettingsDialog }));
const loadVerification = () => import('../../pages/RemoteTwoFactorPage').then(module => ({ default: module.RemoteTwoFactorPage }));
const nativeVerificationScope = (): string | null => {
  if (!isNativeRemoteSessionContext()) return null;
  const deviceId = getNativeRemoteDeviceId(), account = getRemoteUserEmail()?.trim().toLowerCase();
  const clientInstanceId = getRemoteSessionClientId();
  const nativeScope = (window as unknown as { __AGLIT_NATIVE_SESSION_SCOPE__?: unknown }).__AGLIT_NATIVE_SESSION_SCOPE__;
  return deviceId && account && clientInstanceId && typeof nativeScope === 'string' && nativeScope
    ? JSON.stringify([account, deviceId, clientInstanceId, nativeScope]) : null;
};

/** Account settings outlive selected-employee connection/recovery surfaces. */
export function RemoteAccountSettings() {
  const isOpen = useSettingsStore(state => state.isOpen && state.defaultTab !== 'menu');
  const onClose = useSettingsStore(state => state.closeSettings);
  const pairingRequired = useRemoteBootstrapStore(state => state.status === 'needs_2fa');
  const remoteAccountLabel = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const onRemoteAccountLogout = useRemoteBootstrapStore(state => state.onRemoteAccountLogout);
  const [verificationScope, setVerificationScope] = useState<string | null>(null);
  const currentScope = nativeVerificationScope();
  useEffect(() => {
    if (!verificationScope) return;
    const check = () => { if (nativeVerificationScope() !== verificationScope) setVerificationScope(null); };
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
    const scope = nativeVerificationScope();
    if (!scope || scope !== currentScope) return;
    setVerificationScope(scope);
    onClose();
  } : undefined;
  // Preserve the requested section, but keep its modal off the pairing form.
  return <>
    {isOpen && !pairingRequired && !verificationScope ? <DeferredSettingsDialog title="Settings" onClose={onClose} load={loadSettings}
      dialogProps={{ isOpen, onClose, remoteAccountLabel, onRemoteAccountLogout, onVerifyConnection: verifyConnection }} /> : null}
    {verificationScope && verificationScope === currentScope ? <div role="dialog" aria-modal="true" aria-label="Verify connection"
      className="fixed inset-0 z-[100020] overflow-y-auto bg-white">
      <DeferredSettingsDialog title="Verify connection" onClose={() => setVerificationScope(null)} load={loadVerification}
        dialogProps={{ onComplete: () => setVerificationScope(null), onCancel: () => setVerificationScope(null) }} />
    </div> : null}
  </>;
}
