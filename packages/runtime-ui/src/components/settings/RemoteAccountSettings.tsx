import type { ReactNode } from 'react';
import { useSettingsStore } from '../../stores/settingsStore';
import { useRemoteBootstrapStore } from '../../stores/remoteBootstrapStore';
import { DeferredSettingsDialog } from '../chat/dialog/DeferredSettingsDialog';
import { isElectronDesktopContext } from '../../config/app-execution-context';
import { useAuth } from '../../hooks/useAuth';
import { SettingsLoginDialog } from './SettingsLoginDialog';

const loadSettings = () => import('./SettingsDialog').then(module => ({ default: module.SettingsDialog }));

function LocalAccountSettings({ onClose, children }: { onClose(): void; children: ReactNode }) {
  const auth = useAuth();
  if (!auth.isAuthResolved || auth.isAuthenticated) return children;
  return <SettingsLoginDialog isOpen onClose={onClose} isSigningIn={auth.isSigningIn}
    onGoogleSignIn={auth.signIn} onXSignIn={auth.signInWithX}
    onFacebookSignIn={auth.signInWithFacebook} onAppleSignIn={auth.signInWithApple}
    onMicrosoftSignIn={auth.signInWithMicrosoft} onEmailSignIn={auth.checkAuth} />;
}
/** Account settings outlive selected-employee connection/recovery surfaces. */
export function RemoteAccountSettings() {
  const isOpen = useSettingsStore(state => state.isOpen && state.defaultTab !== 'menu');
  const isAccountTab = useSettingsStore(state => state.defaultTab === 'account');
  const onClose = useSettingsStore(state => state.closeSettings);
  const remoteAccountLabel = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const onRemoteAccountLogout = useRemoteBootstrapStore(state => state.onRemoteAccountLogout);
  const settings = <DeferredSettingsDialog title="Settings" onClose={onClose} load={loadSettings}
    dialogProps={{ isOpen, onClose, remoteAccountLabel, onRemoteAccountLogout }} />;
  return <>
    {isOpen
      ? import.meta.env.DEV && isAccountTab && isElectronDesktopContext() && !remoteAccountLabel
        ? <LocalAccountSettings onClose={onClose}>{settings}</LocalAccountSettings>
        : settings
      : null}
  </>;
}
