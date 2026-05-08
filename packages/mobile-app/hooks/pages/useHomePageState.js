import { useEffect } from 'react';

import { useMobileDashboardPageStore } from '../../stores/mobile-dashboard-page-store';

export function useHomePageState(props) {
  const setPageState = useMobileDashboardPageStore(state => state.setPageState);
  useEffect(() => {
    setPageState(props);
  }, [props, setPageState]);
}
