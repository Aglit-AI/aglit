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
