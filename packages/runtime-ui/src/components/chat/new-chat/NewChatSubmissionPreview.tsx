import { useId, useMemo, useState, type ReactNode } from "react";
import type { SessionConversation } from "@aglit-ai/types";

import { CompactChatHeader } from "../multi-chat/CompactChatHeader";
import { ChatInputPanel } from "../shared/ChatInputPanel";
import { TextChatTimeline } from "../text/TextChatTimeline";
import { withLocalUserMessageIdentity } from "../dialog/localUserMessage";
import { isFloatingChatViewport } from "../../../constants/responsiveLayout";
import { buildTitleFromMessage } from "../../../utils/conversationDisplayTitle";
import type { SubmissionPreview } from './useNewChatSubmission';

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
