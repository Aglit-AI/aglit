import type { SessionConversation } from "@aglit-ai/types";

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { ActiveChatIndicator } from "../multi-chat/ActiveChatIndicator";
import { useMobileChatViewport } from "../shared/useMobileChatViewport";
import { UserCard, getChatCardBubbleClass } from "../text/ChatCard";
import { isPrivateNativeRuntimeView, privateNativeRuntimeBridge, subscribePrivateNativeRuntimeInvalidation } from '../../../api/private-native-runtime';

const loadTimeline = () => import("../text/TextChatTimeline");
const TextChatTimeline = lazy(() => loadTimeline().then(module => ({ default: module.TextChatTimeline })));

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
  // Warm the full conversation renderer after the usable new-chat shell paints.
  // Its Markdown/tool-detail graph must not gate opening an empty composer.
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => { void loadTimeline().catch(() => {}); });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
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
  // There is no canonical session yet. Keep this turn local to the shared timeline;
  // an empty session ID prevents subscriptions or history requests for a made-up chat.
  const session = useMemo((): SessionConversation => {
    const now = new Date();
    const content = [submission.message, ...submission.attachmentNames]
      .filter(Boolean)
      .join("\n");
    return {
      id: "",
      employeeId: "",
      agentName: submission.agentName ?? "",
      sessionPath: "",
      startTime: now,
      lastActivity: now,
      title: "",
      messages: content
        ? [{ role: "user", content, timestamp: now, status: "queued" }]
        : [],
      toolExecutions: [],
      sessionContext: {},
    };
  }, [submission]);
  return (
    <div
      className="aglit-remote-chat-light-theme chat-dialog-text-content flex h-full min-h-0 flex-col overflow-hidden"
      role="log"
      aria-label="Chat messages"
    >
      <Suspense fallback={<div className="flex justify-end px-1 sm:px-3">
        <UserCard className={getChatCardBubbleClass('user')}><div className="whitespace-pre-wrap">{session.messages[0]?.content}</div></UserCard>
      </div>}><TextChatTimeline
        sessionId=""
        employeeId=""
        sessionProp={session}
        isChatActiveOverride={true}
        isRequestInFlight={true}
        localUserMessagePending={session.messages.length > 0}
        showExampleChipsInEmptyState={false}
        compactSizing={submission.windowed === true}
      /></Suspense>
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
