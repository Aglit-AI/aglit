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

export type CodexNativeRecoveryResumeLike =
  | {
      codexResumeSessionId?: string | null;
      disableTools?: boolean;
      isRecoverySession?: boolean;
      provider?: string | null;
    }
  | null
  | undefined;

export function shouldBypassCodexNativeRecoveryResume(
  invocation: CodexNativeRecoveryResumeLike
): boolean {
  if (!invocation || invocation.isRecoverySession !== true || invocation.disableTools === true) {
    return false;
  }
  if (
    typeof invocation.codexResumeSessionId !== 'string' ||
    invocation.codexResumeSessionId.trim().length === 0
  ) {
    return false;
  }
  const provider = typeof invocation.provider === 'string' ? invocation.provider.toLowerCase() : '';
  if (provider !== 'codex' && provider !== 'openai') {
    return false;
  }
  return false;
}

export function buildCodexNativeRecoveryResumePrompt(options: {
  userQuery: string;
  attachmentPromptSection?: string | null;
}): string {
  return [options.attachmentPromptSection, options.userQuery].filter(Boolean).join('\n\n');
}
