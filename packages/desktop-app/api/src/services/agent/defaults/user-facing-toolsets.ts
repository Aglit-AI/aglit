import { ToolId } from '@aglit-ai/types';

export const SUGGEST_FOLLOW_UP_TOOL_ID = '1p_system_suggest_follow_up' as ToolId;

/**
 * Baseline tool coverage for power-user desktop agents.
 * Mirrors the Software Engineer agent and is shared with other desktop-first personas.
 */
export const SOFTWARE_ENGINEERING_TOOL_IDS: ToolId[] = [
  // Memory tools
  '1p_system_list_memories',
  '1p_system_view_memory',
  '1p_system_update_memory',
  '1p_system_delete_memory',
  // Browser tools
  '1p_browser_open_electron',
  '1p_browser_navigate',
  '1p_browser_click',
  '1p_browser_type',
  '1p_browser_close_browser',
  '1p_browser_snapshot',
  '1p_browser_view_logs',
  '1p_browser_electron_logs',
  '1p_browser_execute_javascript',
  '1p_browser_list_tabs',
  '1p_browser_open_tab',
  '1p_browser_close_tab',
  '1p_browser_switch_tab',
  '1p_browser_start_recording',
  '1p_browser_stop_recording',
  // Terminal tools
  '1p_terminal_open_terminal',
  '1p_terminal_terminal_type',
  '1p_terminal_execute_command',
  '1p_terminal_view_terminal',
  '1p_terminal_close_terminal',
  '1p_terminal_terminal_snapshot',
  // Desktop tools
  '1p_desktop_get_displays',
  '1p_desktop_view_screens',
  '1p_desktop_list_applications',
  '1p_desktop_open_application',
  '1p_app_view_application',
  '1p_app_click',
  '1p_app_type',
  '1p_app_enter_string',
  '1p_app_select_menu_item',
  '1p_desktop_drag',
  '1p_app_scroll',
  '1p_desktop_click',
  '1p_desktop_move_cursor',
  '1p_desktop_get_menu_structure',
  '1p_desktop_get_cursor_position',
  '1p_desktop_get_accessibility_tree',
  // Mobile tools
  '1p_mobile_open_simulator',
  '1p_mobile_open_mirroring',
  '1p_mobile_launch_app',
  '1p_mobile_tap',
  '1p_mobile_type',
  '1p_mobile_scroll',
  '1p_mobile_view_simulator',
  '1p_mobile_view_mirroring',
  '1p_mobile_view_logs',
  '1p_mobile_run_script',
  SUGGEST_FOLLOW_UP_TOOL_ID,
];
