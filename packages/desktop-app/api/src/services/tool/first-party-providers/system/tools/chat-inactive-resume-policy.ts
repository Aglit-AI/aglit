export interface InactiveChatResumeState {
  explicitInactiveResume?: boolean;
  resolvedSessionExists: boolean;
  hasRunningInvocation: boolean;
  manuallyStopped: boolean;
}

export const shouldReleaseManualStopForFollowUp = (input: {
  manuallyStopped: boolean;
  userInitiated: boolean;
  explicitInactiveResume?: boolean;
}): boolean =>
  input.manuallyStopped && input.userInitiated && input.explicitInactiveResume === true;

/**
 * Existing inactive sessions should continue when a queued follow-up arrives.
 * An explicit false queues without launching; omission keeps the existing-session default.
 * Manually stopped or currently running sessions never relaunch.
 */
export const shouldResumeInactiveChatSession = ({
  explicitInactiveResume,
  resolvedSessionExists,
  hasRunningInvocation,
  manuallyStopped,
}: InactiveChatResumeState): boolean =>
  (explicitInactiveResume ?? resolvedSessionExists) && !hasRunningInvocation && !manuallyStopped;
