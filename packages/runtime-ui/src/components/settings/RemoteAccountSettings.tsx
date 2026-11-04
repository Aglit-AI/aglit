import { useSettingsStore } from '../../stores/settingsStore';
import { useRemoteBootstrapStore } from '../../stores/remoteBootstrapStore';
import { DeferredSettingsDialog } from '../chat/dialog/DeferredSettingsDialog';

const loadSettings = () => import('./SettingsDialog').then(module => ({ default: module.SettingsDialog }));

/** Account settings outlive selected-employee connection/recovery surfaces. */
export function RemoteAccountSettings() {
  const isOpen = useSettingsStore(state => state.isOpen && state.defaultTab !== 'menu');
  const onClose = useSettingsStore(state => state.closeSettings);
  const remoteAccountLabel = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const onRemoteAccountLogout = useRemoteBootstrapStore(state => state.onRemoteAccountLogout);
  return isOpen ? <DeferredSettingsDialog title="Settings" onClose={onClose} load={loadSettings}
    dialogProps={{ isOpen, onClose, remoteAccountLabel, onRemoteAccountLogout }} /> : null;
}
