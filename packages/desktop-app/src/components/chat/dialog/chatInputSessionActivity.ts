export const resolveCompletedSessionSendGates = ({
  sessionEnded,
  sessionStopped = false,
  sendInFlight,
  sessionStreaming,
  pendingApproval,
}: {
  sessionEnded: boolean;
  sessionStopped?: boolean;
  sendInFlight: boolean;
  sessionStreaming: boolean;
  pendingApproval: boolean;
}) =>
  sessionEnded || sessionStopped
    ? { sendInFlight: false, sessionStreaming: false, pendingApproval: false }
    : { sendInFlight, sessionStreaming, pendingApproval };

export const shouldQueueCompletedSessionFollowUp = ({
  sessionEnded,
  sessionStopped = false,
  hasSessionId,
  hasAttachments,
  voiceMode,
  recordUserMessage,
}: {
  sessionEnded: boolean;
  sessionStopped?: boolean;
  hasSessionId: boolean;
  hasAttachments: boolean;
  voiceMode: boolean;
  recordUserMessage: boolean;
}) =>
  (sessionEnded || sessionStopped) &&
  hasSessionId &&
  !hasAttachments &&
  !voiceMode &&
  recordUserMessage;
