import { useEffect } from 'react';
import { reportStartupTiming } from '../utils/startupTiming';

/** The label follows real startup work; elapsed time never pretends to be percent complete. */
export function StartupPhaseStatus({ label }: { label: string; detail?: string }) {
  useEffect(() => {
    const startedAt = performance.now();
    reportStartupTiming(label);
    return () => reportStartupTiming(`${label} finished`, startedAt);
  }, [label]);
  // Keep startup instrumentation without flashing internal phases over the launch surface.
  return null;
}
