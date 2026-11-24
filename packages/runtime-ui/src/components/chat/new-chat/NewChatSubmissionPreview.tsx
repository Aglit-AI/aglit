import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { SessionConversation, SessionMessageAttachment } from "@aglit-ai/types";

import { CompactChatHeader } from "../multi-chat/CompactChatHeader";
import { ChatInputPanel } from "../shared/ChatInputPanel";
import { TextChatTimeline } from "../text/TextChatTimeline";
import { withLocalUserMessageIdentity } from "../dialog/localUserMessage";
import { isFloatingChatViewport } from "../../../constants/responsiveLayout";
import { buildTitleFromMessage } from "../../../utils/conversationDisplayTitle";
import { isPrivateNativeRuntimeView, privateNativeRuntimeBridge, subscribePrivateNativeRuntimeInvalidation } from '../../../api/private-native-runtime';

export type SubmissionPreview = {
  message: string;
  attachmentNames: string[];
  /** Local object URLs for the submitted files; revoked once the real chat owns the turn. */
  attachments?: SessionMessageAttachment[];
  windowed?: boolean;
  agentName?: string;
};

type PreviewSourceFile = { file: File; name?: string | null; mimeType?: string | null; size?: number | null };

/** Same attachment shape the launched chat renders, backed by object URLs until upload. */
export function buildSubmissionPreviewAttachments(files: PreviewSourceFile[]): SessionMessageAttachment[] {
  return files.map(entry => {
    const url = typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(entry.file) : undefined;
    return {
      name: entry.name || entry.file.name || 'attachment',
      mimeType: entry.mimeType || entry.file.type || 'application/octet-stream',
      size: entry.size ?? entry.file.size,
      ...(url ? { url, previewUrl: url, localUri: url } : {}),
    };
  });
}

export function revokeSubmissionPreviewAttachments(submission: SubmissionPreview | null | undefined) {
  for (const attachment of submission?.attachments ?? []) {
    if (attachment.url?.startsWith('blob:')) URL.revokeObjectURL(attachment.url);
  }
}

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
  const retained = useRef<SubmissionPreview | null>(null);
  const replace = useCallback((submission: SubmissionPreview | null) => {
    // The launched chat paints its own data: URLs; local object URLs end with the handoff.
    if (retained.current && retained.current !== submission) {
      const previous = retained.current;
      window.setTimeout(() => revokeSubmissionPreviewAttachments(previous), 1000);
    }
    retained.current = submission;
  }, []);
  const retain = useCallback((scope: SubmissionScope, submission: SubmissionPreview) => {
    replace(submission);
    setHandoff({ scope, submission, native: isPrivateNativeRuntimeView() ? privateNativeRuntimeBridge() : null });
  }, [replace]);
  const release = useCallback((submission: SubmissionPreview) => {
    if (retained.current === submission) replace(null);
    setHandoff(current => current?.submission === submission ? null : current);
  }, [replace]);
  const clear = useCallback(() => {
    replace(null);
    setHandoff(null);
  }, [replace]);
  useEffect(() => subscribePrivateNativeRuntimeInvalidation(clear), [clear]);
  useEffect(() => () => revokeSubmissionPreviewAttachments(retained.current), []);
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

const noop = () => {};

/**
 * The embedded chat exactly as ChatDialog paints it right after the first send:
 * same header, stream row, timeline component and composer. Swapping in the real
 * chat therefore changes no pixels; this local turn never enters session stores.
 */
export function NewChatSubmissionPreview({
  submission,
  additionalStreamPreview,
}: {
  submission: SubmissionPreview;
  additionalStreamPreview?: ReactNode;
}) {
  const localId = `new-chat-submission-${useId()}`;
  const agentName = submission.agentName || "Assistant";
  const session = useMemo<SessionConversation>(() => {
    const timestamp = new Date();
    const hasContent = submission.message || submission.attachments?.length;
    return {
      id: localId, employeeId: "", agentName,
      sessionPath: "", title: "", startTime: timestamp, lastActivity: timestamp,
      sessionContext: {}, toolExecutions: [],
      messages: hasContent ? [withLocalUserMessageIdentity({
        clientMessageId: `${localId}-turn`,
        role: "user",
        content: submission.message,
        timestamp,
        status: "queued",
        ...(submission.attachments?.length ? { attachments: submission.attachments } : {}),
        metadata: { source: "remote_new_chat_handoff" },
      })] : [],
    };
  }, [agentName, localId, submission]);
  const chat = useMemo(() => ({
    sessionId: localId,
    employeeId: "",
    title: buildTitleFromMessage(submission.message),
    participants: [{ id: "", name: agentName }],
  }), [agentName, localId, submission.message]);
  const [floating] = useState(() => typeof window !== "undefined" && isFloatingChatViewport(window));
  // Typing is live, as in the chat that replaces this frame within moments.
  const [draft, setDraft] = useState("");
  return (
    <div className="aglit-new-chat-embedded-panel flex h-full min-h-0 max-h-full w-full flex-col overflow-hidden bg-transparent">
      <main className="flex flex-1 min-h-0 max-h-full flex-col overflow-hidden">
        <div className="relative flex h-full flex-1 min-h-0 min-w-0 max-h-full w-full overflow-hidden">
          <div
            data-aglit-mobile-stream-surface="true"
            className="aglit-new-chat-embedded-chat aglit-remote-chat-layout relative flex h-full min-h-0 max-h-full min-w-0 flex-1 flex-col overflow-hidden bg-transparent"
          >
            <div className="shrink-0">
              <CompactChatHeader
                chat={chat}
                active
                loadTaskMetadata={false}
                onMinimize={floating ? noop : undefined}
                onClose={floating ? noop : undefined}
              />
            </div>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {additionalStreamPreview ? (
                  <div className="relative flex shrink-0 items-center justify-start px-3 pt-2 pb-1">
                    <div className="flex min-w-0 max-w-full items-center justify-start gap-2">
                      <div className="flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent">
                        {additionalStreamPreview}
                      </div>
                    </div>
                  </div>
                ) : null}
                <div className="relative flex min-h-0 flex-1 flex-col">
                  <div className="relative flex flex-1 min-h-0 flex-col">
                    <div className="flex flex-1 min-h-0 min-w-0 flex-col pb-1 px-1 pt-1">
                      <div className="flex flex-1 min-h-0 flex-col gap-0">
                        <div className="flex flex-1 min-h-0 w-full flex-col overflow-hidden">
                          <TextChatTimeline
                            sessionId={localId}
                            employeeId=""
                            sessionProp={session}
                            agentOverride={{ name: agentName }}
                            pendingToolApproval={null}
                            approvingToolId={null}
                            onReviewPendingApproval={noop}
                            isRequestInFlight
                            localUserMessagePending
                            isDialogOpen
                            compactSizing
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              <footer className="flex-none border-t border-neutral-200 bg-white px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                <ChatInputPanel
                  sessionId={localId}
                  showUnsafeWarning={false}
                  followUpMessage={draft}
                  onMessageChange={setDraft}
                  onSendClick={noop}
                  followUpDisabled={false}
                  isLoadingOverride
                  layout="inline"
                  voiceInputMode="voice"
                />
              </footer>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
