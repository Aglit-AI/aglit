export const shouldShowNewChatSpeakAction = ({
  hasTextDraft,
  hasPendingAttachments,
}: {
  hasTextDraft: boolean;
  hasPendingAttachments: boolean;
}): boolean => {
  return !hasTextDraft && !hasPendingAttachments;
};
