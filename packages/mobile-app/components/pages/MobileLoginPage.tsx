import { MobileUnauthenticatedHero } from '../home/MobileUnauthenticatedHero';
import { useMobileLoginPageStore } from '../../stores/mobile-login-page-store';

export function MobileLoginPage() {
  const state = useMobileLoginPageStore(store => store.pageState);
  if (!state) {
    return null;
  }

  return <MobileUnauthenticatedHero {...state} />;
}
