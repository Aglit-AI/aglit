/** Default first-party actions for an individual contributor. */
export const GOOGLE_WORKSPACE_TOOL_IDS = [
  'custom_web_gmail',
  'custom_web_google',
  'custom_web_google_analytics',
  'custom_web_google_calendar',
  'custom_web_google_docs',
  'custom_web_google_search_console',
  'custom_web_google_sheets',
  'custom_web_google_slides',
] as const;

export const IC_TOOL_ACTIONS: Record<string, string[]> = {
  ...Object.fromEntries(GOOGLE_WORKSPACE_TOOL_IDS.map(toolId => [toolId, []])),
  p1_file: ['view', 'write', 'update', 'patch', 'search_paths', 'search_content'],
  p1_terminal: ['open', 'type', 'list', 'view', 'snapshot'],
  p1_browser: [
    'navigate',
    'click',
    'type_text',
    'view',
    'list_tabs',
    'open_tab',
    'execute_javascript',
  ],
  p1_desktop: ['list', 'view', 'screenshot', 'click', 'type', 'key'],
  p1_system: [
    'speak',
    'wait',
    'respond_to_user',
    'set_chat_title',
    'view_tool_result',
    'computer_metrics',
  ],
  p1_todo: ['add', 'mark_done', 'view'],
  p1_agent: ['get_skills', 'update_skills'],
  p1_task: ['list', 'get', 'update', 'continue', 'resume', 'pause_until'],
  p1_employee: ['list', 'get', 'continue'],
};
