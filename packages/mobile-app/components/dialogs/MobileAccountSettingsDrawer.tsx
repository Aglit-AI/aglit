import { MobileAccountDrawerPanel } from '../account/MobileAccountDrawerPanel';
import { useMobileAccountSettingsDrawerStore } from '../../stores/mobile-account-settings-drawer-store';

export function MobileAccountSettingsDrawer() {
  const drawerState = useMobileAccountSettingsDrawerStore(store => store.drawerState);
  if (!drawerState) {
    return null;
  }

  return <MobileAccountDrawerPanel {...drawerState} />;
}
