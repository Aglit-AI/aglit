export type PrewarmResumeInvocationLike =
  | {
      prewarm?: boolean;
      provider?: string | null;
    }
  | null
  | undefined;

export function shouldBypassCodexPrewarmResume(invocation: PrewarmResumeInvocationLike): boolean {
  if (!invocation || invocation.prewarm !== true) {
    return false;
  }
  return invocation.provider === 'codex' || invocation.provider === 'openai';
}

export function isLivePrewarmWaiterForAgent(
  invocation:
    | {
        agentId?: string | null;
        status?: string | null;
      }
    | null
    | undefined,
  requestedAgentId: string
): boolean {
  return invocation?.status === 'active' && invocation.agentId === requestedAgentId;
}
