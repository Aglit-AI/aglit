const SYSTEM_TOOL_NAME = 'p1_system';
const TERMINAL_PREVIEW_DISMISS_ACTIONS = new Set([
  'reply_to_user',
  'respond_to_user',
  'request_clarification',
]);

export const dismissLiveToolPreviewForTerminalSystemAction = (
  sessionId: string,
  toolName: string | undefined,
  action: string | undefined
): boolean => {
  const normalizedToolName = toolName?.trim().toLowerCase() ?? '';
  const normalizedAction = action?.trim().toLowerCase() ?? '';
  if (
    normalizedToolName !== SYSTEM_TOOL_NAME ||
    !TERMINAL_PREVIEW_DISMISS_ACTIONS.has(normalizedAction) ||
    typeof window === 'undefined'
  ) {
    return false;
  }

  window.dispatchEvent(
    new CustomEvent(`aglit-session-event-${sessionId}`, {
      detail: {
        type: 'live_stream_collapse',
        source: 'terminal_system_action',
        action: normalizedAction,
      },
    })
  );
  return true;
};
