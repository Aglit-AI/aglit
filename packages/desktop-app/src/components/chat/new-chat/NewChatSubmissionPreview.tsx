import { useCallback, useRef, useState } from 'react';

import { Loader2 } from 'lucide-react';

import { useMobileChatViewport } from '../shared/useMobileChatViewport';
import { ChatCard, getChatCardBubbleClass } from '../text/ChatCard';

type SubmissionPreview = { message: string; attachmentNames: string[] };

/** Keep the submitted turn visible while its canonical session is being created. */
export function useNewChatSubmissionPreview() {
  const [pendingSubmission, setPendingSubmission] = useState<SubmissionPreview | null>(null);
  const inFlight = useRef(false);
  const beginSubmission = useCallback((submission: SubmissionPreview) => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setPendingSubmission(submission);
    return true;
  }, []);
  const endSubmission = useCallback(() => {
    inFlight.current = false;
    setPendingSubmission(null);
  }, []);
  return { pendingSubmission, beginSubmission, endSubmission };
}

export function NewChatSubmissionPreview({ submission }: { submission: SubmissionPreview }) {
  useMobileChatViewport();
  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-y-auto px-4 py-6"
      role="log"
      aria-label="Chat messages"
    >
      <ChatCard
        kind="user"
        className={`${getChatCardBubbleClass('user')} ml-auto whitespace-pre-wrap`}
      >
        {submission.message}
        {submission.attachmentNames.map((name, index) => (
          <div key={`${index}-${name}`} className="mt-2 text-sm">
            {name}
          </div>
        ))}
      </ChatCard>
      <div
        className="mt-4 flex items-center px-4 text-neutral-500"
        role="status"
        aria-label="Chat active"
      >
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      </div>
    </div>
  );
}
