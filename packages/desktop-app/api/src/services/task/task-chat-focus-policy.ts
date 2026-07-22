export type TaskChatFocusRequestSource = 'tool_arguments' | 'task_execution_metadata' | null;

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
