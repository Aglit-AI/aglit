export const isRepeatedTerminalEvent = ({
  sessionEnded,
  endedSessionId,
  trackedSessionId,
}: {
  sessionEnded: boolean;
  endedSessionId: string | null | undefined;
  trackedSessionId: string;
}): boolean => sessionEnded && endedSessionId === trackedSessionId;
