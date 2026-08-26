export const resolveCompletedSessionSendGates = ({
  sessionEnded,
  sendInFlight,
  sessionStreaming,
  pendingApproval,
}: {
  sessionEnded: boolean;
  sendInFlight: boolean;
  sessionStreaming: boolean;
  pendingApproval: boolean;
}) =>
  sessionEnded
    ? { sendInFlight: false, sessionStreaming: false, pendingApproval: false }
    : { sendInFlight, sessionStreaming, pendingApproval };
