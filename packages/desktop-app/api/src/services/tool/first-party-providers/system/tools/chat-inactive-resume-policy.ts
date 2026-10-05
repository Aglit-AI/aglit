export const shouldReleaseManualStopForFollowUp = (input: {
  manuallyStopped: boolean;
  userInitiated: boolean;
  explicitInactiveResume?: boolean;
}): boolean =>
  input.manuallyStopped && input.userInitiated && input.explicitInactiveResume === true;
