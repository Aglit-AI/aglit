export type TaskChatFocusRequestSource = 'tool_arguments' | 'task_execution_metadata' | null;

// This policy controls OS/browser foreground activation only. Successful task launches
// independently publish task_chat_ready for the authenticated web/mobile chat dock.
export function resolveTaskChatFocusRequest({
  toolFocus,
  requestedWindowedChatFocus,
}: {
  toolFocus: unknown;
  requestedWindowedChatFocus: boolean;
}): { focus: false; requestedBy: TaskChatFocusRequestSource } {
  return {
    focus: false,
    requestedBy:
      toolFocus === true
        ? 'tool_arguments'
        : requestedWindowedChatFocus
          ? 'task_execution_metadata'
          : null,
  };
}
