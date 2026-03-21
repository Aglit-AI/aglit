import { useEffect, useState } from 'react';

import { useMobileAccountDrawerStore } from '../stores/mobile-account-drawer-store';

export function useMobileComputerMetrics(props: any) {
  const { hasSession, activeRemoteDeviceId, fetchComputerMetricsSnapshot } = props;
  const showAccountDrawer = useMobileAccountDrawerStore(state => state.showAccountDrawer);

  const [computerMetrics, setComputerMetrics] = useState<any | null>(null);
  const [computerMetricsLoading, setComputerMetricsLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!hasSession) {
      setComputerMetrics(null);
      setComputerMetricsLoading(false);
      return () => {
        cancelled = true;
      };
    }
    if (!showAccountDrawer) {
      setComputerMetricsLoading(false);
      return () => {
        cancelled = true;
      };
    }

    const refreshMetrics = async (initialLoad = false) => {
      if (initialLoad) {
        setComputerMetricsLoading(true);
      }
      try {
        const nextSnapshot = await fetchComputerMetricsSnapshot();
        if (!cancelled && nextSnapshot) {
          setComputerMetrics(nextSnapshot);
        }
      } catch {
        // Keep the last successful snapshot if a poll fails.
      } finally {
        if (initialLoad && !cancelled) {
          setComputerMetricsLoading(false);
        }
      }
    };

    void refreshMetrics(true);
    const interval = setInterval(() => {
      void refreshMetrics(false);
    }, 5000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [activeRemoteDeviceId, fetchComputerMetricsSnapshot, hasSession, showAccountDrawer]);

  return {
    computerMetrics,
    computerMetricsLoading,
  };
}
