import { StartupSplash } from '../../../shared-ui/src/components/StartupSplash';
import { useEffect } from 'react';
import { reportStartupTiming } from '../utils/startupTiming';

/** One quiet splash across module loading and account restoration. Phase details stay in diagnostics. */
export function StartupPhaseStatus({ label }: { label: string; detail?: string }) {
  useEffect(() => {
    const startedAt = performance.now();
    reportStartupTiming(label);
    return () => reportStartupTiming(`${label} finished`, startedAt);
  }, [label]);

  return <StartupSplash />;
}
