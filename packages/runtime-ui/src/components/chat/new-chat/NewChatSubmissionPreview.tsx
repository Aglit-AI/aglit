import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { SessionConversation } from "@aglit-ai/types";
import { createPortal } from "react-dom";

import { ActiveChatIndicator } from "../multi-chat/ActiveChatIndicator";
import { CompactChatHeader } from "../multi-chat/CompactChatHeader";
import { ChatInputPanel } from "../shared/ChatInputPanel";
import { MessageItem } from "../text/TextMessageItem";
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
  const localId = useId();
  // Presentation only: this local turn never enters the session/history stores.
  const session = useMemo<SessionConversation>(() => {
    const timestamp = new Date();
    const content = [submission.message, ...submission.attachmentNames].filter(Boolean).join("\n");
    return {
      id: localId, employeeId: "", agentName: submission.agentName || "Assistant",
      sessionPath: "", title: "", startTime: timestamp, lastActivity: timestamp,
      sessionContext: {}, toolExecutions: [],
      messages: content ? [{ role: "user", content, timestamp }] : [],
    };
  }, [localId, submission]);
  const compact = Boolean(submission.windowed);
  const message = session.messages[0];
  return (
    <div className="aglit-remote-chat-light-theme chat-dialog-text-content flex h-full min-h-0 flex-col overflow-hidden">
      <div className="session-timeline-virtuoso min-h-0 flex-1 overflow-y-auto" role="log" aria-label="Chat messages">
        <div className={compact ? "flex min-h-full flex-col pt-4 pb-1" : "flex min-h-full flex-col pt-4 pb-1 sm:pb-3"}>
          {message ? (
            <MessageItem
              item={{ data: message, timestamp: message.timestamp }}
              index={0}
              session={session}
              latestAssistantMessage={null}
              collapsedMessages={{}}
              onToggleMessageCollapsed={() => {}}
              formatTimestamp={date => date.toLocaleString()}
              isSessionActive
              wasSessionManuallyStopped={false}
              compactSpacing={compact}
            />
          ) : null}
          <ActiveChatIndicator className="mt-3 px-3" label="Starting chat" />
        </div>
      </div>
      <footer inert aria-busy="true" className={`flex-none border-t border-neutral-200 bg-white ${compact
        ? "px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        : "px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-5 sm:pb-[max(1rem,env(safe-area-inset-bottom))] sm:pt-4"}`}>
        <ChatInputPanel
          sessionId={localId}
          showUnsafeWarning={false}
          followUpMessage=""
          placeholder={submission.agentName ? `Message ${submission.agentName}` : "Message"}
          onMessageChange={() => {}}
          onSendClick={() => {}}
          followUpDisabled
          isLoadingOverride
          layout="inline"
          allowAppCapture={false}
          allowCameraCapture={false}
          allowAudioCapture={false}
          allowVideoCapture={false}
          allowSketchCapture={false}
        />
      </footer>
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
      <CompactChatHeader
        density="mini"
        chat={{
          sessionId: "",
          employeeId: "",
          title: submission.agentName || "Assistant",
          participants: [{ id: "", name: submission.agentName || "Assistant" }],
        }}
      />
      <NewChatSubmissionPreview submission={submission} />
    </article>,
    document.body,
  );
}
