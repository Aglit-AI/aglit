import { useEffect } from 'react';

import type { HomePageViewState } from '../../stores/mobile-dashboard-page-store';
import { useMobileDashboardPageStore } from '../../stores/mobile-dashboard-page-store';

type UseHomePageStateProps = HomePageViewState;

export function useHomePageState(
  props: UseHomePageStateProps,
  options?: { enabled?: boolean }
): void {
  const setPageState = useMobileDashboardPageStore(state => state.setPageState);
  const enabled = options?.enabled ?? true;

  useEffect(() => {
    if (!enabled) {
      return;
    }
    setPageState(props);
  }, [enabled, props, setPageState]);
}
