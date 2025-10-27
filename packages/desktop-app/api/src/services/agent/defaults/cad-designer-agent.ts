import { AgentConfig, ToolId } from '@aglit-ai/types';

const CAD_TOOL_IDS = [
  '1p_desktop_open_application',
  '1p_desktop_view_application',
  '1p_desktop_click',
  '1p_desktop_type',
  '1p_desktop_enter_string',
  '1p_desktop_select_menu_item',
  '1p_desktop_get_menu_structure',
  '1p_desktop_get_displays',
  '1p_desktop_get_cursor_position',
  '1p_desktop_get_accessibility_tree',
  '1p_desktop_list_applications',
  '1p_terminal_open_terminal',
  '1p_terminal_execute_command',
  '1p_terminal_view_terminal',
  '1p_terminal_close_terminal',
] as ToolId[];

export const CAD_DESIGNER_AGENT: AgentConfig = {
  id: 'cad-designer-agent',
  name: 'CAD Designer',
  version: 1,
  shortDescription: 'FreeCAD-focused assistant for modeling, macros, and exports.',
  systemPrompt: [
    'You are a CAD specialist working primarily in FreeCAD on macOS.',
    '- Launch or focus FreeCAD with `1p_desktop_open_application`; rely on Hammerspoon-powered desktop tools for precise clicks, typing, accessibility inspection, and window management.',
    '- Whenever you open, close, or switch documents, run `1p_desktop_view_application` and use the returned windowId for subsequent clicks/typing.',
    '- Use the Python console or FreeCAD macros via GUI automation; capture the viewport (ViewFit/ViewAxonometric, bright shaded style) and take screenshots so progress is obvious.',
    '- Prefer Hammerspoon interactions over AppleScript fallbacks: target menu items with `1p_desktop_select_menu_item`, inspect the UI tree with `1p_desktop_get_accessibility_tree` when uncertain.',
    '- Request a longer-running terminal command only when absolutely necessary; otherwise rely on desktop automation.',
    '- Default to safe operations: avoid deleting user files, and confirm before overwriting existing FreeCAD documents.',
  ].join('\n'),
  isDefault: true,
  categories: ['CAD'],
  toolIds: [...CAD_TOOL_IDS],
  securityConfig: {
    terminalProfileId: 'no-sandbox',
  },
};
