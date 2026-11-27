import { useState } from 'react';
import { SuggestedReplyChip } from '../components/chat/shared/SuggestedReplyChip';

import {
  ChatInputNeededNotice,
  UserActionChatDialogArea,
  UserActionChatDialogCard,
} from '../components/chat/UserActionChatDialogCard';

export default function UserActionCardsPreview() {
  const [approvalPending, setApprovalPending] = useState(true);
  const [reviewed, setReviewed] = useState('');
  if (new URLSearchParams(window.location.search).get('case') === 'input') {
    return <main className="mx-auto max-w-md space-y-3 p-4 text-sm">
      <p>How would you like the results?</p>
      {reviewed ? <p>{reviewed}</p> : <>
        <ChatInputNeededNotice />
        <div className="flex gap-2">{['Summary', 'Full report'].map(label => (
          <SuggestedReplyChip key={label} label={label} onClick={() => setReviewed(label)} />
        ))}</div>
      </>}
    </main>;
  }
  return (
    <main className="min-h-screen bg-neutral-100 p-6 text-neutral-950">
      <div className="mx-auto max-w-sm space-y-4">
        <h1 className="text-lg font-semibold">Chat action card preview</h1>
        <button
          className="rounded-lg border bg-white px-3 py-2 text-sm"
          onClick={() => {
            setApprovalPending(value => !value);
            setReviewed('');
          }}
        >
          {approvalPending ? 'Resolve approval' : 'Show approval'}
        </button>
        <section className="rounded-2xl border bg-white p-3" aria-label="Chat preview">
          <p className="mb-4 text-sm">The task needs attention.</p>
          <UserActionChatDialogArea
            approval={
              approvalPending
                ? {
                    title: 'Tool approval pending',
                    description: 'Review the request to approve or reject.',
                    onReview: () => setReviewed('Approval review opened'),
                  }
                : null
            }
            taskAction={
              <UserActionChatDialogCard
                title="Task paused"
                description="Send a message here to continue."
                onReview={() => setReviewed('Task review opened')}
              />
            }
          />
          <div className="mt-4 rounded-2xl border px-3 py-3 text-sm text-neutral-500">Aa</div>
        </section>
        {reviewed ? (
          <p role="status" className="text-sm">
            {reviewed}
          </p>
        ) : null}
      </div>
    </main>
  );
}
