import { useEffect } from 'react';

import type { HomePageViewState } from '../../stores/mobile-dashboard-page-store';
import { useMobileDashboardPageStore } from '../../stores/mobile-dashboard-page-store';

type UseHomePageStateProps = HomePageViewState;

export function useHomePageState(props: UseHomePageStateProps): void {
  const setPageState = useMobileDashboardPageStore(state => state.setPageState);

  useEffect(() => {
    setPageState(props);
  }, [props, setPageState]);
}
