export const shouldShowNewChatSpeakAction = ({
  hasTextDraft: _hasTextDraft,
  hasPendingAttachments: _hasPendingAttachments,
}: {
  hasTextDraft: boolean;
  hasPendingAttachments: boolean;
}): boolean => {
  // Voice-mode entry is temporarily disabled across desktop, web, and the
  // mobile remote shell. Keep the normal send action as the only composer CTA.
  return false;
};
