import { useState } from 'react';
import type { SessionPausedAction } from '@aglit-ai/types';
import { ApprovalCard } from '../components/approvals/ApprovalCard';

/* The shared approval card in place in a chat window, on fixed data. */
const screen = `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800">
<rect width="1280" height="800" fill="#f4f4f5"/><rect width="1280" height="56" fill="#e4e4e7"/>
<rect x="140" y="12" width="1000" height="32" rx="16" fill="#fff"/>
<text x="164" y="34" font-family="sans-serif" font-size="16" fill="#525252">staging.aglit.ai/settings/billing</text>
<rect x="80" y="110" width="1120" height="600" rx="18" fill="#fff"/>
<text x="120" y="170" font-family="sans-serif" font-size="30" font-weight="700" fill="#171717">Billing</text>
<rect x="120" y="210" width="520" height="22" rx="6" fill="#e4e4e7"/><rect x="120" y="250" width="420" height="22" rx="6" fill="#e4e4e7"/>
<rect x="880" y="600" width="260" height="64" rx="32" fill="#dc2626"/>
<text x="928" y="641" font-family="sans-serif" font-size="22" font-weight="700" fill="#fff">Cancel plan</text>
</svg>`)}`;

const approval = {
  id: 'preview-approval', type: 'tool', status: 'pending', sessionId: 'preview', employeeId: 'preview',
  tool: { name: 'p1_browser_click', arguments: { action: 'click', x: 1010, y: 632 } }, riskScore: 78,
} as unknown as SessionPausedAction;
/* ?case=terminal: an approval with no screen, shown with the chat's tool preview. */
const terminalApproval = {
  id: 'preview-terminal', type: 'tool', status: 'pending', sessionId: 'preview', employeeId: 'preview',
  tool: { name: 'p1_terminal', arguments: { command: 'bash scripts/release.sh --staging' } },
} as unknown as SessionPausedAction;
const terminalCase = new URLSearchParams(window.location.search).get('case') === 'terminal';

function Message({ from, children }: { from: 'you' | 'employee'; children: string }) {
  return <div className={`flex ${from === 'you' ? 'justify-end' : 'justify-start'}`}>
    <p className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${from === 'you' ? 'bg-[var(--aglit-color-primary)] text-[var(--aglit-color-on-primary)]' : `bg-[var(--aglit-color-raised)] text-[var(--aglit-color-text)]`}`}>{children}</p>
  </div>;
}

export default function ApprovalCardPreview() {
  const [state, setState] = useState<'pending' | 'approved' | 'rejected'>('pending');
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const decide = (action: 'approve' | 'reject') => {
    setBusy(action);
    window.setTimeout(() => { setBusy(null); setState(action === 'approve' ? 'approved' : 'rejected'); }, 700);
  };
  return <main className="flex min-h-screen justify-center bg-[var(--aglit-color-canvas)] p-4">
    <section className="flex w-full max-w-md flex-col gap-3 rounded-3xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] p-4 shadow-xl" aria-label="Chat window">
      <header className="text-sm font-semibold text-[var(--aglit-color-text)]">Mike · Downgrade the test account</header>
      <Message from="you">Downgrade the QA account to the free plan.</Message>
      <Message from="employee">Opening Billing. The plan is cancelled from the red button, so I need your OK first.</Message>
      {state === 'pending' ? terminalCase ? <ApprovalCard approval={terminalApproval} question="Run the Staging release script?"
        canDecide busy={busy} onApprove={() => decide('approve')} onReject={() => decide('reject')} onDetails={() => undefined} />
        : <ApprovalCard approval={approval} question="Click “Cancel plan” on the QA account?"
        preview={{ frameSrc: screen, overlay: { xPercent: 78.9, yPercent: 79 }, streamLabel: 'Chrome\nBilling', streamIcon: null, streamId: null, streamSessionId: null, terminalSessionId: null }}
        canDecide busy={busy} onApprove={() => decide('approve')} onReject={() => decide('reject')} onDetails={() => undefined} />
        : <p role="status" className="text-center text-xs text-[var(--aglit-color-secondary)]">{state === 'approved' ? 'Approved. The employee is continuing.' : 'Rejected with your reason.'}
          <button type="button" className="ml-2 underline" onClick={() => setState('pending')}>Show again</button></p>}
      <div className="mt-auto rounded-full border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] px-4 py-2 text-sm text-[var(--aglit-color-secondary)]">Message Mike…</div>
    </section>
  </main>;
}
