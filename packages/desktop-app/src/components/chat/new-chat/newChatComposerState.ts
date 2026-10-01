import { isElectronDesktopContext } from '../../../config/app-execution-context';

export const shouldShowNewChatSpeakAction = ({
  hasTextDraft,
  hasPendingAttachments,
}: {
  hasTextDraft: boolean;
  hasPendingAttachments: boolean;
}): boolean => {
  return !isElectronDesktopContext() && !hasTextDraft && !hasPendingAttachments;
};
