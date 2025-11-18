import type { ToolId } from '@aglit-ai/types';

const SUGGEST_FOLLOW_UP_TOOL_ID = '1p_system_suggest_follow_up' as ToolId;

export const BUILDER_TERMINAL_TOOL_IDS: ToolId[] = [
  '1p_terminal_open_terminal',
  '1p_terminal_terminal_type',
  '1p_terminal_view_terminal',
  '1p_terminal_close_terminal',
  '1p_terminal_terminal_snapshot',
];

export const BUILDER_FILE_TOOL_IDS: ToolId[] = [
  '1p_file_view',
  '1p_file_write',
  '1p_file_update',
  '1p_file_delete',
];

export const BUILDER_MEMORY_TOOL_IDS: ToolId[] = [
  '1p_system_list_memories',
  '1p_system_view_memory',
  '1p_system_update_memory',
  '1p_system_delete_memory',
];

export const BUILDER_BROWSER_TOOL_IDS: ToolId[] = [
  '1p_browser_open_electron',
  '1p_browser_navigate',
  '1p_browser_click',
  '1p_browser_type',
  '1p_browser_snapshot',
  '1p_browser_execute_javascript',
  '1p_browser_list_tabs',
  '1p_browser_open_tab',
  '1p_browser_close_tab',
  '1p_browser_switch_tab',
  '1p_browser_start_recording',
  '1p_browser_stop_recording',
  '1p_browser_view_logs',
  '1p_browser_electron_logs',
  '1p_browser_close_browser',
];

export const BUILDER_DESKTOP_TOOL_IDS = [
  '1p_desktop_get_displays',
  '1p_desktop_list_applications',
  '1p_app_open',
  '1p_app_visual_analysis',
  '1p_app_click',
  '1p_app_type',
  '1p_app_enter',
  '1p_desktop_drag',
  '1p_app_scroll',
  '1p_desktop_click',
  '1p_desktop_move_cursor',
  '1p_app_select_menu',
  '1p_app_menu_structure',
  '1p_desktop_get_cursor_position',
  '1p_app_accessibility_tree',
] as ToolId[];

// Shared system tools surfaced across all builders and orchestrator agents.
export const BUILDER_EVALUATION_TOOL_IDS = [
  '1p_system_submit_evaluation',
  SUGGEST_FOLLOW_UP_TOOL_ID,
] as ToolId[];
