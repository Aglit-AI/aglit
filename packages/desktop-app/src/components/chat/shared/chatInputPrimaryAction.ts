export type ChatInputPrimaryActionMode = 'stop' | 'enqueue' | 'speak' | 'send';

export function resolveChatInputPrimaryActionMode(options: {
  hasAbortAction: boolean;
  canEnqueueMessage: boolean;
  showSpeakAction: boolean;
}): ChatInputPrimaryActionMode {
  if (options.hasAbortAction && !options.canEnqueueMessage) {
    return 'stop';
  }
  if (options.canEnqueueMessage) {
    return 'enqueue';
  }
  return options.showSpeakAction ? 'speak' : 'send';
}
