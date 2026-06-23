export const shouldShowNewChatSpeakAction = ({
  hasTextDraft,
  hasPendingAttachments,
  launchingText,
  launchingVoice,
  initializingSession,
  activeSessionLaunch,
}: {
  hasTextDraft: boolean;
  hasPendingAttachments: boolean;
  launchingText: boolean;
  launchingVoice: boolean;
  initializingSession: boolean;
  activeSessionLaunch?: boolean;
}): boolean => {
  const hasActiveLaunch =
    launchingText || launchingVoice || initializingSession || activeSessionLaunch === true;
  return !hasTextDraft && !hasPendingAttachments && !hasActiveLaunch;
};
