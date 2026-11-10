import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { ActiveChatIndicator } from "../multi-chat/ActiveChatIndicator";
import { detectMobileEmbed } from "../../../utils/mobileEmbed";
import { useMobileChatViewport } from "../shared/useMobileChatViewport";
import { UserCard, getChatCardBubbleClass } from "../text/ChatCard";
import { isPrivateNativeRuntimeView, privateNativeRuntimeBridge, subscribePrivateNativeRuntimeInvalidation } from '../../../api/private-native-runtime';

export type SubmissionPreview = {
  message: string;
  attachmentNames: string[];
  windowed?: boolean;
  agentName?: string;
};

export type SubmissionScope = {
  account: string | null;
  workspace: string;
  deviceId: string | null;
  employeeId: string;
  sessionId: string;
  authEpoch: number;
};

/** Only the locally submitted turn may bridge a fresh history authorization read. */
export function useNewChatSubmissionHandoff() {
  const [handoff, setHandoff] = useState<{
    scope: SubmissionScope;
    submission: SubmissionPreview;
    native: ReturnType<typeof privateNativeRuntimeBridge>;
  } | null>(null);
  const retain = useCallback((scope: SubmissionScope, submission: SubmissionPreview) => {
    setHandoff({ scope, submission, native: isPrivateNativeRuntimeView() ? privateNativeRuntimeBridge() : null });
  }, []);
  const release = useCallback((submission: SubmissionPreview) => {
    setHandoff(current => current?.submission === submission ? null : current);
  }, []);
  const clear = useCallback(() => {
    setHandoff(null);
  }, []);
  useEffect(() => subscribePrivateNativeRuntimeInvalidation(clear), [clear]);
  const select = (scope: SubmissionScope): SubmissionPreview | null => {
    const native = handoff?.native && isPrivateNativeRuntimeView() && handoff.native === privateNativeRuntimeBridge();
    if (!handoff || (!native && (!scope.account || !scope.deviceId)) || !scope.employeeId || !scope.sessionId)
      return null;
    const retained = handoff.scope;
    return scope.account === retained.account &&
      scope.workspace === retained.workspace &&
      scope.deviceId === retained.deviceId &&
      scope.employeeId === retained.employeeId &&
      scope.sessionId === retained.sessionId &&
      scope.authEpoch === retained.authEpoch
      ? handoff.submission
      : null;
  };
  return { retain, select, release, clear };
}

/** Keep the submitted turn visible while its canonical session is being created. */
export function useNewChatSubmissionPreview() {
  const [pendingSubmission, setPendingSubmission] =
    useState<SubmissionPreview | null>(null);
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

export function NewChatSubmissionPreview({
  submission,
}: {
  submission: SubmissionPreview;
}) {
  useMobileChatViewport();
  const content = [submission.message, ...submission.attachmentNames].filter(Boolean).join("\n");
  return (
    <div className="aglit-remote-chat-light-theme chat-dialog-text-content flex h-full min-h-0 flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3" role="log" aria-label="Chat messages">
        {content ? (
          <div className="flex justify-end">
            <UserCard className={getChatCardBubbleClass("user")}>
              <div className="whitespace-pre-wrap break-words">{content}</div>
            </UserCard>
          </div>
        ) : null}
        <ActiveChatIndicator className="mt-3" label="Starting chat" />
      </div>
      {detectMobileEmbed() && !submission.windowed ? (
        <footer className="flex-none border-t border-neutral-200 bg-white px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
          <input
            aria-label="Message composer"
            className="h-12 w-full rounded-xl border border-neutral-200 bg-white px-3 text-sm"
            placeholder={submission.agentName ? `Message ${submission.agentName}` : "Message"}
            disabled
          />
        </footer>
      ) : null}
    </div>
  );
}

/** Match the dock's first frame without routing or fetching a session that does not exist yet. */
export function NewChatSubmissionWindow({
  submission,
}: {
  submission: SubmissionPreview;
}) {
  return createPortal(
    <article
      className="aglit-web-mini-chat aglit-remote-chat-light-theme fixed bottom-4 right-4 z-50 flex h-[min(480px,calc(100dvh-96px))] w-[360px] flex-col overflow-hidden rounded-[4px] border border-neutral-200 bg-white shadow-[0_12px_40px_rgba(15,23,42,0.18)]"
      aria-label="Starting chat"
    >
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-neutral-200 px-3 text-sm font-medium text-neutral-950">
        <span>{submission.agentName || "Assistant"}</span>
        <ActiveChatIndicator compact />
      </header>
      <NewChatSubmissionPreview submission={submission} />
    </article>,
    document.body,
  );
}
