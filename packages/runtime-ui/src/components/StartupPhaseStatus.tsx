import { useEffect } from 'react';
import { reportStartupTiming } from '../utils/startupTiming';

/** One quiet splash across module loading and account restoration. Phase details stay in diagnostics. */
export function StartupPhaseStatus({ label }: { label: string; detail?: string }) {
  useEffect(() => {
    const startedAt = performance.now();
    reportStartupTiming(label);
    return () => reportStartupTiming(`${label} finished`, startedAt);
  }, [label]);

  return <div role="status" aria-label="Loading Aglit" style={{
    position: 'fixed', inset: 0, display: 'grid', placeItems: 'center',
    background: 'var(--aglit-color-canvas)', color: 'var(--aglit-color-text)',
  }}>
    <img src="/logo-icon.png" alt="" width={72} height={72} />
  </div>;
}
