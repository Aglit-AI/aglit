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

export function buildCodexNativeRecoveryResumePrompt(options: {
  userQuery: string;
  attachmentPromptSection?: string | null;
  continuityContext?: string | null;
}): string {
  const continuityContext = options.continuityContext?.trim();
  const boundedContinuityContext = continuityContext
    ? continuityContext.length <= 24_000
      ? continuityContext
      : [
          continuityContext.slice(0, 4_000),
          '\n[older continuity context omitted]\n',
          continuityContext.slice(-20_000),
        ].join('')
    : null;
  return [boundedContinuityContext, options.attachmentPromptSection, options.userQuery]
    .filter(Boolean)
    .join('\n\n');
}
