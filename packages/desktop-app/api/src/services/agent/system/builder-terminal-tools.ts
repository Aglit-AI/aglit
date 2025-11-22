import type { ToolId } from '@aglit-ai/types';

const SUGGEST_FOLLOW_UP_TOOL_ID = 'p1_system_suggest_follow_up' as ToolId;

export const BUILDER_TERMINAL_TOOL_IDS: ToolId[] = [
  'p1_terminal_open_terminal',
  'p1_terminal_terminal_type',
  'p1_terminal_view_terminal',
  'p1_terminal_close_terminal',
  'p1_terminal_terminal_snapshot',
];

export const BUILDER_FILE_TOOL_IDS: ToolId[] = [
  'p1_file_view',
  'p1_file_write',
  'p1_file_update',
  'p1_file_delete',
];

export const BUILDER_MEMORY_TOOL_IDS: ToolId[] = [
  'p1_system_list_memories',
  'p1_system_view_memory',
  'p1_system_update_memory',
  'p1_system_delete_memory',
];

export const BUILDER_BROWSER_TOOL_IDS: ToolId[] = [
  'p1_browser_open_electron',
  'p1_browser_navigate',
  'p1_browser_click',
  'p1_browser_type',
  'p1_browser_snapshot',
  'p1_browser_execute_javascript',
  'p1_browser_list_tabs',
  'p1_browser_open_tab',
  'p1_browser_close_tab',
  'p1_browser_switch_tab',
  'p1_browser_start_recording',
  'p1_browser_stop_recording',
  'p1_browser_view_logs',
  'p1_browser_electron_logs',
  'p1_browser_close_browser',
];

export const BUILDER_DESKTOP_TOOL_IDS = [
  'p1_desktop_get_displays',
  'p1_desktop_list_applications',
  'p1_app_open',
  'p1_app_visual_analysis',
  'p1_app_click',
  'p1_app_type',
  'p1_app_enter',
  'p1_desktop_drag',
  'p1_app_scroll',
  'p1_desktop_click',
  'p1_desktop_move_cursor',
  'p1_app_select_menu',
  'p1_app_menu_structure',
  'p1_desktop_get_cursor_position',
  'p1_app_accessibility_tree',
] as ToolId[];

// Shared system tools surfaced across all builders and orchestrator agents.
export const BUILDER_EVALUATION_TOOL_IDS = [
  'p1_system_submit_evaluation',
  SUGGEST_FOLLOW_UP_TOOL_ID,
] as ToolId[];
