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
  return process.env.AGLIT_ENABLE_CODEX_NATIVE_RECOVERY_RESUME !== '1';
}
