import { useState } from 'react';
import { SwipeDecision } from '../components/SwipeDecision';
import { primaryApprovalActionClass, secondaryApprovalActionClass } from '../components/approvalActionStyles';

/** The Notifications swipe card with a stand-in approval body. */
export default function NotificationGesturesPreview() {
  const [log, setLog] = useState<string[]>([]);
  const record = (entry: string) => setLog(previous => [entry, ...previous].slice(0, 5));
  return <main className="mx-auto max-w-md space-y-3 p-4">
    <h1 className="text-sm font-semibold">Notification gestures</h1>
    <SwipeDecision onApprove={() => record('approved')} onReject={() => record('reject form opened')}>
      <section data-testid="swipe-card" className="space-y-3 rounded-xl border border-neutral-200 p-4">
        <p className="text-sm font-medium">Run git push origin dev-swarm?</p>
        <div className="max-h-24 overflow-y-auto rounded-md bg-neutral-50 p-2 text-xs">
          {Array.from({ length: 12 }, (_, index) => <p key={index}>Diff line {index + 1}</p>)}
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className={secondaryApprovalActionClass} onClick={() => record('reject form opened')}>Reject</button>
          <button type="button" className={primaryApprovalActionClass} onClick={() => record('approved')}>Approve</button>
        </div>
      </section>
    </SwipeDecision>
    <ol data-testid="gesture-log" className="text-xs text-neutral-600">{log.map((entry, index) => <li key={index}>{entry}</li>)}</ol>
  </main>;
}
