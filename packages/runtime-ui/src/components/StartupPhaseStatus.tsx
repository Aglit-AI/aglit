import { useEffect, useState } from 'react';
import { reportStartupTiming } from '../utils/startupTiming';

/** The label follows real startup work; elapsed time never pretends to be percent complete. */
export function StartupPhaseStatus({ label, detail }: { label: string; detail?: string }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const startedAt = performance.now();
    setElapsed(0);
    reportStartupTiming(label);
    const timer = window.setInterval(() => setElapsed(Math.floor((performance.now() - startedAt) / 1000)), 1000);
    return () => { window.clearInterval(timer); reportStartupTiming(`${label} finished`, startedAt); };
  }, [label]);
  return <div className="flex min-h-32 w-full flex-col items-center justify-center gap-2 px-6 py-8 text-center text-neutral-700 dark:text-neutral-300">
    <p role="status" aria-live="polite" className="text-sm font-medium">{label}</p>
    {detail ? <p className="max-w-sm text-xs text-neutral-500">{detail}</p> : null}
    <p aria-hidden="true" className="text-xs tabular-nums text-neutral-500">{elapsed}s elapsed</p>
  </div>;
}
