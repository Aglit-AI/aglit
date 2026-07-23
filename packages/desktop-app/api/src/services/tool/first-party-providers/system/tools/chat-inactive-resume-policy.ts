export interface InactiveChatResumeState {
  explicitInactiveResume: boolean;
  resolvedSessionExists: boolean;
  hasRunningInvocation: boolean;
  manuallyStopped: boolean;
}

/**
 * Existing inactive sessions should continue when a queued follow-up arrives.
 * The legacy explicit flag remains supported for callers without a resolved
 * session, while manually stopped or currently running sessions never relaunch.
 */
export const shouldResumeInactiveChatSession = ({
  explicitInactiveResume,
  resolvedSessionExists,
  hasRunningInvocation,
  manuallyStopped,
}: InactiveChatResumeState): boolean =>
  (explicitInactiveResume || resolvedSessionExists) && !hasRunningInvocation && !manuallyStopped;
