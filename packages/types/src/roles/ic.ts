/** Default first-party actions for an individual contributor. */
export const GOOGLE_WORKSPACE_TOOL_IDS = [
  'custom_web_gmail',
  'custom_web_google_docs',
  'custom_web_google_sheets',
  'custom_web_google_slides',
] as const;

export const IC_TOOL_ACTIONS: Record<string, string[]> = {
  ...Object.fromEntries(GOOGLE_WORKSPACE_TOOL_IDS.map(toolId => [toolId, []])),
  p1_file: ['view', 'write', 'update', 'patch', 'search_paths', 'search_content'],
  p1_terminal: ['open', 'type', 'list', 'view', 'snapshot'],
  p1_codex_browser: ['execute', 'capture', 'start_stream', 'focus', 'stop_stream', 'close'],
  p1_codex_computer: ['execute', 'capture', 'start_stream', 'focus', 'stop_stream', 'close'],
  p1_music: [
    'capabilities',
    'import_audio',
    'import_score',
    'separate',
    'transcribe_lyrics',
    'replace_lyrics',
    'transcribe_notes',
    'transcribe_score',
    'render_score',
    'generate_song',
    'get_job',
    'cancel_job',
    'get_asset',
  ],
  p1_system: [
    'speak',
    'wait',
    'respond_to_user',
    'set_chat_title',
    'view_tool_result',
    'computer_metrics',
    'host_vm_control',
  ],
  p1_todo: ['add', 'mark_done', 'view'],
  p1_agent: ['get_skills', 'update_skills'],
  p1_task: ['list', 'get', 'update', 'continue', 'resume', 'pause_until'],
  p1_employee: ['list', 'get', 'continue', 'restart_vm'],
};
