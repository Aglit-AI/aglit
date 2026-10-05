import { useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Loader2 } from 'lucide-react';

import { ActiveChatIndicator } from '../multi-chat/ActiveChatIndicator';
import { useMobileChatViewport } from '../shared/useMobileChatViewport';
import { ChatCard, getChatCardBubbleClass } from '../text/ChatCard';

type SubmissionPreview = {
  message: string;
  attachmentNames: string[];
  windowed?: boolean;
  agentName?: string;
};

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
  const hideSubmission = useCallback(() => setPendingSubmission(null), []);
  return { pendingSubmission, beginSubmission, hideSubmission, endSubmission };
}

export function NewChatSubmissionPreview({ submission }: { submission: SubmissionPreview }) {
  useMobileChatViewport();
  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-y-auto px-4 py-6"
      role="log"
      aria-label="Chat messages"
    >
      {submission.message || submission.attachmentNames.length > 0 ? (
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
      ) : null}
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

/** Match the dock's first frame without routing or fetching a session that does not exist yet. */
export function NewChatSubmissionWindow({ submission }: { submission: SubmissionPreview }) {
  return createPortal(
    <article
      className="aglit-web-mini-chat aglit-remote-chat-light-theme fixed bottom-4 right-4 z-50 flex h-[min(480px,calc(100dvh-96px))] w-[360px] flex-col overflow-hidden rounded-[4px] border border-neutral-200 bg-white shadow-[0_12px_40px_rgba(15,23,42,0.18)]"
      aria-label="Starting chat"
    >
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-neutral-200 px-3 text-sm font-medium text-neutral-950">
        <span>{submission.agentName || 'Assistant'}</span>
        <ActiveChatIndicator compact />
      </header>
      <NewChatSubmissionPreview submission={submission} />
    </article>,
    document.body
  );
}
