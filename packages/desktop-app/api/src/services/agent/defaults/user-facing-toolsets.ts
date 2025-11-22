import { ToolId } from '@aglit-ai/types';

export const SUGGEST_FOLLOW_UP_TOOL_ID = 'p1_system_suggest_follow_up' as ToolId;

/**
 * Baseline tool coverage for power-user desktop agents.
 * Mirrors the Software Engineer agent and is shared with other desktop-first personas.
 */
export const SOFTWARE_ENGINEERING_TOOL_IDS: ToolId[] = [
  // Memory tools
  'p1_system_list_memories',
  'p1_system_view_memory',
  'p1_system_update_memory',
  'p1_system_delete_memory',
  // Browser tools
  'p1_browser_open_electron',
  'p1_browser_navigate',
  'p1_browser_click',
  'p1_browser_type',
  'p1_browser_close_browser',
  'p1_browser_snapshot',
  'p1_browser_view_logs',
  'p1_browser_electron_logs',
  'p1_browser_execute_javascript',
  'p1_browser_list_tabs',
  'p1_browser_open_tab',
  'p1_browser_close_tab',
  'p1_browser_switch_tab',
  'p1_browser_start_recording',
  'p1_browser_stop_recording',
  // Terminal tools
  'p1_terminal_open_terminal',
  'p1_terminal_terminal_type',
  'p1_terminal_view_terminal',
  'p1_terminal_close_terminal',
  'p1_terminal_terminal_snapshot',
  // File tools
  'p1_file_view',
  'p1_file_write',
  'p1_file_update',
  'p1_file_delete',
  // Desktop tools
  'p1_desktop_get_displays',
  'p1_desktop_list_applications',
  'p1_app_open',
  'p1_app_click',
  'p1_app_type',
  'p1_app_enter',
  'p1_app_select_menu',
  'p1_desktop_drag',
  'p1_app_scroll',
  'p1_desktop_click',
  'p1_desktop_move_cursor',
  'p1_desktop_get_cursor_position',
  'p1_app_accessibility_tree',
  SUGGEST_FOLLOW_UP_TOOL_ID,
];
