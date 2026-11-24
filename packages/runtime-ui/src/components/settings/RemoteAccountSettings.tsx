import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { getNativeRemoteDeviceId, isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import type { P1EmployeeFleetHealthOutput } from '@aglit-ai/types';
import { getRemoteSessionClientId, getRemoteUserEmail } from '../../config/api';
import { useSettingsStore } from '../../stores/settingsStore';
import { useRemoteBootstrapStore } from '../../stores/remoteBootstrapStore';
import { DeferredSettingsDialog } from '../chat/dialog/DeferredSettingsDialog';
import { isElectronDesktopContext } from '../../config/app-execution-context';
import { useAuth } from '../../hooks/useAuth';
import { executeTool } from '../../hooks/useToolsAPI';
import { useAgentSettingsDeviceId } from './agent-settings-action';
import { FleetHealthSettings } from './FleetHealthSettings';
import { SettingsLoginDialog } from './SettingsLoginDialog';

const loadSettings = () => import('./SettingsDialog').then(module => ({ default: module.SettingsDialog }));
const loadVerification = () => import('../../pages/RemoteTwoFactorPage').then(module => ({ default: module.RemoteTwoFactorPage }));

function RuntimeFleetHealthSettings() {
  const deviceId = useAgentSettingsDeviceId();
  const load = useCallback(async (signal: AbortSignal) => {
    const reply = await executeTool({ toolName: 'p1_employee', deviceId, args: { action: 'fleet_health' },
      persistExecution: false, signal, x_aglit_ai_tool_reason: 'Read team device health' });
    const snapshot = reply.data as P1EmployeeFleetHealthOutput | undefined;
    if (!reply.success || reply.isError || snapshot?.action !== 'fleet_health' || !Array.isArray(snapshot.devices)) {
      throw Error('Fleet health is unavailable from this computer. It may need a runtime update.');
    }
    return snapshot;
  }, [deviceId]);
  return <FleetHealthSettings load={load} />;
}

function LocalAccountSettings({ onClose, children }: { onClose(): void; children: ReactNode }) {
  const auth = useAuth();
  if (!auth.isAuthResolved || auth.isAuthenticated) return children;
  return <SettingsLoginDialog isOpen onClose={onClose} isSigningIn={auth.isSigningIn}
    onGoogleSignIn={auth.signIn} onXSignIn={auth.signInWithX}
    onFacebookSignIn={auth.signInWithFacebook} onAppleSignIn={auth.signInWithApple}
    onMicrosoftSignIn={auth.signInWithMicrosoft} onEmailSignIn={auth.checkAuth} />;
}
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
  const isAccountTab = useSettingsStore(state => state.defaultTab === 'account');
  const onClose = useSettingsStore(state => state.closeSettings);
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
  const settings = <DeferredSettingsDialog title="Settings" onClose={onClose} load={loadSettings}
    dialogProps={{ isOpen, onClose, remoteAccountLabel, onRemoteAccountLogout, onVerifyConnection: verifyConnection,
      fleetHealth: <RuntimeFleetHealthSettings /> }} />;
  return <>
    {isOpen && !verificationScope
      ? import.meta.env.DEV && isAccountTab && isElectronDesktopContext() && !remoteAccountLabel
        ? <LocalAccountSettings onClose={onClose}>{settings}</LocalAccountSettings>
        : settings
      : null}
    {verificationScope && verificationScope === currentScope ? <div role="dialog" aria-modal="true" aria-label="Verify connection" data-motion-state="open"
      className="aglit-motion-page fixed inset-0 z-[100020] overflow-y-auto bg-white">
      <DeferredSettingsDialog title="Verify connection" onClose={() => setVerificationScope(null)} load={loadVerification}
        dialogProps={{ onComplete: () => setVerificationScope(null), onCancel: () => setVerificationScope(null) }} />
    </div> : null}
  </>;
}
