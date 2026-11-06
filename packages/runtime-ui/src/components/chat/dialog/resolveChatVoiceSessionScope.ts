export type ChatVoiceSessionScope = {
  concreteChatSessionId: string | null;
  activeVoiceSessionId: string | null;
  activeVoiceEmployeeId: string | null;
  employeeId: string | null | undefined;
  isLocalDesktop: boolean;
  decoupleStreamSession: boolean;
};

/** A mounted chat owns its session even while a different window owns the microphone. */
export function resolveChatVoiceSessionScope({
  concreteChatSessionId,
  activeVoiceSessionId,
  activeVoiceEmployeeId,
  employeeId,
  isLocalDesktop,
  decoupleStreamSession,
}: ChatVoiceSessionScope): string | null {
  if (decoupleStreamSession) return null;
  if (concreteChatSessionId) return concreteChatSessionId;
  // Only the unbound local overlay follows its own employee's active voice session.
  if (isLocalDesktop && employeeId && activeVoiceEmployeeId === employeeId) {
    return activeVoiceSessionId;
  }
  return null;
}
