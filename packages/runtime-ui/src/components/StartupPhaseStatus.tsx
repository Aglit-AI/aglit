import { useEffect, useState } from 'react';
import { reportStartupTiming } from '../utils/startupTiming';

/** The label follows real startup work; elapsed time never pretends to be percent complete. */
export function StartupPhaseStatus({ label }: { label: string; detail?: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const startedAt = performance.now();
    reportStartupTiming(label);
    const timer = import.meta.env.DEV ? window.setTimeout(() => setVisible(true), 750) : undefined;
    return () => {
      window.clearTimeout(timer);
      reportStartupTiming(`${label} finished`, startedAt);
    };
  }, [label]);

  // Keep fast starts quiet while giving a slow bootstrap a visible state.
  return import.meta.env.DEV && visible ? (
    <p role="status" className="px-4 text-center text-sm opacity-75">{label}…</p>
  ) : null;
}
