export type ChatInputPrimaryActionMode = 'stop' | 'enqueue' | 'speak' | 'send';

export function resolveChatInputPrimaryActionMode(options: {
  hasAbortAction: boolean;
  canEnqueueMessage: boolean;
  hasPendingAttachments?: boolean;
  showSpeakAction: boolean;
  keepVoiceAction?: boolean;
}): ChatInputPrimaryActionMode {
  // Attachment drafts must use the send handler that owns their payload and
  // cleanup; the text-only queue cannot deliver them, even during an active run.
  if (options.hasPendingAttachments) {
    return 'send';
  }
  if (options.keepVoiceAction) {
    return 'speak';
  }
  if (options.hasAbortAction && !options.canEnqueueMessage) {
    return 'stop';
  }
  if (options.canEnqueueMessage) {
    return 'enqueue';
  }
  return options.showSpeakAction ? 'speak' : 'send';
}

/** Shared empty-draft action rule for new chats and idle existing chats. */
export function shouldShowComposerVoiceAction({ voiceAvailable, hasTextDraft, hasPendingAttachments }: { voiceAvailable: boolean; hasTextDraft: boolean; hasPendingAttachments: boolean }): boolean {
  return voiceAvailable && !hasTextDraft && !hasPendingAttachments;
}
