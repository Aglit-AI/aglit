// Project page Review tab: "Merge features" starts the merge coordinator chat
// (mergeCoordinator.ts) and opens it. Nothing is paused, locked or merged by the button.
import { useState } from 'react';
import { GitMerge } from 'lucide-react';
import { startMergeCoordinator } from './mergeCoordinator';

type Props = { employeeId: string; deviceId?: string; teamId?: string; path: string };

export function MergeFeatures({ employeeId, deviceId, teamId, path }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const start = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try { await startMergeCoordinator({ employeeId, deviceId, teamId, path }); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Couldn’t start the merge chat.'); }
    finally { setBusy(false); }
  };
  return <section aria-label="Merge features" className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--aglit-color-border)] p-3 text-xs">
    <p className="min-w-0 flex-1 text-sm text-[var(--aglit-color-secondary)]">
      Asks every chat working in this project to commit and push its work in a mergeable state, then reports back for your review. Chats keep running.
    </p>
    <button type="button" disabled={busy} onClick={() => void start()}
      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--aglit-color-primary)] px-4 text-sm font-semibold text-[var(--aglit-color-on-primary)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50">
      <GitMerge size={15} aria-hidden="true" />{busy ? 'Starting…' : 'Merge features'}
    </button>
    {error && <p role="alert" className="w-full text-[var(--aglit-color-danger)]">{error}</p>}
  </section>;
}
