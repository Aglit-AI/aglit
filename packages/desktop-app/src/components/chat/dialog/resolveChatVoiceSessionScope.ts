export type ChatVoiceSessionScope = {
  concreteChatSessionId: string | null;
  activeVoiceSessionId: string | null;
  activeVoiceAgentId: string | null;
  agentId: string | null | undefined;
  isLocalDesktop: boolean;
  decoupleStreamSession: boolean;
};

/** A mounted chat owns its session even while a different window owns the microphone. */
export function resolveChatVoiceSessionScope({
  concreteChatSessionId,
  activeVoiceSessionId,
  activeVoiceAgentId,
  agentId,
  isLocalDesktop,
  decoupleStreamSession,
}: ChatVoiceSessionScope): string | null {
  if (decoupleStreamSession) return null;
  if (concreteChatSessionId) return concreteChatSessionId;
  // Only the unbound local overlay follows its own employee's active voice session.
  if (isLocalDesktop && agentId && activeVoiceAgentId === agentId) {
    return activeVoiceSessionId;
  }
  return null;
}
