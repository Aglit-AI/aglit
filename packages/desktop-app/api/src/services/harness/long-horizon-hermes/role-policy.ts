// Enforced at the MCP execution boundary, after aliases/action names resolve.
const READ_ACTIONS: Record<string, readonly string[]> = {
  p1_todo: ['view'],
  p1_employee: ['list', 'list_runs', 'get_run'],
  p1_task: ['list', 'get', 'list_runs', 'get_run'],
  p1_file: ['view', 'search', 'search_paths', 'search_content', 'image_to_text'],
  p1_browser: ['view', 'list_tabs'],
  p1_desktop: ['view', 'list', 'list_windows'],
  p1_terminal: ['view', 'list'],
  p1_system: [
    'list_tools',
    'view_action_input_schema',
    'view_tool_result',
    'get_system_prompt',
    'computer_metrics',
  ],
  p1_tool: ['get', 'list', 'get_metadata'],
  p1_custom: ['describe', 'get_schema'],
};

export function assertLongHorizonRoleCall(
  role: string | undefined,
  toolId: string,
  args: Record<string, unknown>
): void {
  if (!role) return;
  const action = typeof args.action === 'string' ? args.action : '';
  if (role === 'handoff') {
    if (toolId === 'p1_system' && ['respond_to_user', 'request_clarification'].includes(action))
      return;
    if (READ_ACTIONS[toolId]?.includes(action)) return;
  } else if (role === 'executor') {
    // System dispatch wrappers could otherwise bypass the handoff restriction.
    if (toolId === 'p1_todo') {
      if (action === 'view') return;
    } else if (toolId !== 'p1_system') return;
    if (
      toolId === 'p1_system' &&
      (READ_ACTIONS.p1_system.includes(action) ||
        ['wait', 'set_chat_title', 'speak'].includes(action))
    )
      return;
  } else if (['manager', 'auditor', 'final_response'].includes(role)) {
    if (toolId === 'p1_todo' && role === 'manager' && action === 'add') return;
    if (toolId === 'p1_todo' && role === 'auditor' && action === 'mark_done') return;
    if (role === 'manager' && toolId === 'p1_system' && action === 'speak') return;
    if (READ_ACTIONS[toolId]?.includes(action)) return;
  }
  throw new Error(
    `LongHorizon ${role} cannot execute ${toolId}/${action}. Role isolation forbids this call.`
  );
}
