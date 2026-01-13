'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.TOOL_CATEGORY_ICONS =
  exports.TOOL_ICON_CODE_DEBUGGER =
  exports.TOOL_ICON_ASSET =
  exports.TOOL_ICON_DEBUGGER =
  exports.TOOL_ICON_IMAGE =
  exports.TOOL_ICON_TERMINAL_PROFILE =
  exports.TOOL_ICON_BROWSER_PROFILE =
  exports.TOOL_ICON_TOOL_UPDATE =
  exports.TOOL_ICON_AGENT =
  exports.TOOL_ICON_SYSTEM =
  exports.TOOL_ICON_APP =
  exports.TOOL_ICON_FILE =
  exports.TOOL_ICON_DESKTOP =
  exports.TOOL_ICON_TERMINAL =
  exports.TOOL_ICON_BROWSER =
  exports.ALWAYS_ENABLED_TOOL_IDS =
  exports.TODO_TOOL_IDS =
  exports.FINALIZE_TOOL_ID =
  exports.SYSTEM_TOOLS =
    void 0;
exports.isFinalizationTool = isFinalizationTool;
exports.isAlwaysEnabledTool = isAlwaysEnabledTool;
exports.deriveToolIcon = deriveToolIcon;
exports.resolveToolIcon = resolveToolIcon;
// System tools that represent completion/final actions (should not auto-continue)
// Note: These are now actions within p1_system: "get_system_prompt", "finalize"
exports.SYSTEM_TOOLS = ['p1_system'];
// The finalize tool ID - always available to all agents
// Note: Finalization is now done via p1_system with action: "finalize"
exports.FINALIZE_TOOL_ID = 'p1_system';
// Todo tool - always available to all agents
// Note: Todo operations are now done via p1_todo with actions: "add", "mark_done", "view"
exports.TODO_TOOL_IDS = ['p1_todo'];
/** All always-enabled core tools that cannot be disabled by agent configuration */
exports.ALWAYS_ENABLED_TOOL_IDS = [exports.FINALIZE_TOOL_ID, ...exports.TODO_TOOL_IDS];
/** Check if a tool ID is the finalization tool */
function isFinalizationTool(toolId) {
  return toolId === exports.FINALIZE_TOOL_ID;
}
/** Check if a tool ID is always enabled (cannot be disabled) */
function isAlwaysEnabledTool(toolId) {
  return exports.ALWAYS_ENABLED_TOOL_IDS.includes(toolId);
}
// =============================================================================
// Tool Category Icons
// =============================================================================
// Centralized icon definitions for tool categories.
// These are SVG icons encoded as base64 data URIs for consistent styling.
// Used by both the window management service (backend) and UI components (frontend).
/** Browser tool icon (globe with meridians) */
exports.TOOL_ICON_BROWSER =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48Y2lyY2xlIGN4PSIzMiIgY3k9IjMyIiByPSIyMCIgc3Ryb2tlPSIjMzhCREY4IiBzdHJva2Utd2lkdGg9IjQiIGZpbGw9Im5vbmUiLz48cGF0aCBkPSJNMTIgMzJoNDBNMzIgMTJ2NDBNMTggMjBoMjhNMTggNDRoMjgiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIyIiBmaWxsPSJub25lIi8+PC9zdmc+';
/** Terminal tool icon (command prompt) */
exports.TOOL_ICON_TERMINAL =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cGF0aCBkPSJNMTYgMjJsMTIgMTAtMTIgMTAiIHN0cm9rZT0iI0E1QjRGQyIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48cGF0aCBkPSJNMzIgNDRoMTYiIHN0cm9rZT0iI0E1QjRGQyIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiLz48L3N2Zz4=';
/** Desktop tool icon (monitor) */
exports.TOOL_ICON_DESKTOP =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cmVjdCB4PSIxMiIgeT0iMTQiIHdpZHRoPSI0MCIgaGVpZ2h0PSIyOCIgcng9IjQiIGZpbGw9IiMxRTI5M0IiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSI0Ii8+PHJlY3QgeD0iMjIiIHk9IjQ4IiB3aWR0aD0iMjAiIGhlaWdodD0iNCIgcng9IjIiIGZpbGw9IiMzOEJERjgiLz48L3N2Zz4=';
/** File tool icon (document) */
exports.TOOL_ICON_FILE =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cGF0aCBkPSJNMTYgMTJoMjRsOCA4djMyYTQgNCAwIDAgMS00IDRIMTZBOCA0IDAgMCAxIDEyIDQ4VjE2YTQgNCAwIDAgMSA0LTR6IiBmaWxsPSIjMUUyOTNCIiBzdHJva2U9IiM2NEI1RjYiIHN0cm9rZS13aWR0aD0iMyIvPjxwYXRoIGQ9Ik00MCAxMnY4aDgiIHN0cm9rZT0iIzY0QjVGNiIgc3Ryb2tlLXdpZHRoPSIzIiBmaWxsPSJub25lIi8+PHBhdGggZD0iTTIwIDI4aDI0TTIwIDM2aDI0TTIwIDQ0aDE2IiBzdHJva2U9IiM2NEI1RjYiIHN0cm9rZS13aWR0aD0iMiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+PC9zdmc+';
/** App tool icon (app window with circle) */
exports.TOOL_ICON_APP =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cmVjdCB4PSIxNCIgeT0iMTQiIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgcng9IjgiIHN0cm9rZT0iIzhCNUNGNiIgc3Ryb2tlLXdpZHRoPSIzIiBmaWxsPSIjMUUyOTNCIi8+PGNpcmNsZSBjeD0iMzIiIGN5PSIzMiIgcj0iOCIgZmlsbD0iIzhCNUNGNiIvPjwvc3ZnPg==';
/** System tool icon (gear/cog) */
exports.TOOL_ICON_SYSTEM =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cGF0aCBkPSJNMzIgMTZhMTYgMTYgMCAxIDAgMCAzMiAxNiAxNiAwIDAgMCAwLTMyeiIgc3Ryb2tlPSIjOTRBM0I4IiBzdHJva2Utd2lkdGg9IjMiIGZpbGw9Im5vbmUiLz48Y2lyY2xlIGN4PSIzMiIgY3k9IjMyIiByPSI2IiBmaWxsPSIjOTRBM0I4Ii8+PHBhdGggZD0iTTMyIDEwdjZNMzIgNDh2Nk0xMCAzMmg2TTQ4IDMyaDZNMTggMThsNCA0TDQyIDQybDQgNE0xOCA0Nmw0LTRNNDIgMjJsNC00IiBzdHJva2U9IiM5NEEzQjgiIHN0cm9rZS13aWR0aD0iMyIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+PC9zdmc+';
/** Agent tools icon (robot) */
exports.TOOL_ICON_AGENT =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+CiAgPHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz4KICA8cmVjdCB4PSIxNiIgeT0iMTgiIHdpZHRoPSIzMiIgaGVpZ2h0PSIyOCIgcng9IjYiIGZpbGw9IiMxRTI5M0IiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIi8+CiAgPGNpcmNsZSBjeD0iMjYiIGN5PSIzMiIgcj0iMyIgZmlsbD0iIzM4QkRGOCIvPgogIDxjaXJjbGUgY3g9IjM4IiBjeT0iMzIiIHI9IjMiIGZpbGw9IiMzOEJERjgiLz4KICA8cGF0aCBkPSJNMjYgNDBoMTIiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIiBzdHJva2UtbGluZWNhcD0icm91bmQiLz4KICA8cGF0aCBkPSJNMzIgMTB2NiIgc3Ryb2tlPSIjMzhCREY4IiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPgogIDxjaXJjbGUgY3g9IjMyIiBjeT0iMTAiIHI9IjMiIGZpbGw9IiMzOEJERjgiLz4KPC9zdmc+';
/** Tool update icon (wrench) */
exports.TOOL_ICON_TOOL_UPDATE =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+CiAgPHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz4KICA8cGF0aCBkPSJNNDAgMThhMTAgMTAgMCAwIDEtMTIgMTJsLTkgOSA1IDUgOS05YTEwIDEwIDAgMCAxIDEyLTEybC01IDUiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz4KICA8Y2lyY2xlIGN4PSIyNCIgY3k9IjQwIiByPSI0IiBmaWxsPSIjMzhCREY4Ii8+Cjwvc3ZnPg==';
/** Browser profile icon (profile card + globe) */
exports.TOOL_ICON_BROWSER_PROFILE =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+CiAgPHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz4KICA8cmVjdCB4PSIxNCIgeT0iMTQiIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgcng9IjgiIGZpbGw9IiMxRTI5M0IiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIi8+CiAgPGNpcmNsZSBjeD0iMzIiIGN5PSIzMiIgcj0iMTAiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIiBmaWxsPSJub25lIi8+CiAgPHBhdGggZD0iTTIyIDMyaDIwTTMyIDIydjIwIiBzdHJva2U9IiMzOEJERjgiIHN0cm9rZS13aWR0aD0iMiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+Cjwvc3ZnPg==';
/** Terminal profile icon (profile card + prompt) */
exports.TOOL_ICON_TERMINAL_PROFILE =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+CiAgPHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz4KICA8cmVjdCB4PSIxNCIgeT0iMTQiIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgcng9IjgiIGZpbGw9IiMxRTI5M0IiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIi8+CiAgPHBhdGggZD0iTTI0IDMwbDYgNS02IDUiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz4KICA8cGF0aCBkPSJNMzQgNDBoOCIgc3Ryb2tlPSIjMzhCREY4IiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPgo8L3N2Zz4=';
/** Image tool icon (photo/picture) */
exports.TOOL_ICON_IMAGE =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cmVjdCB4PSIxMiIgeT0iMTYiIHdpZHRoPSI0MCIgaGVpZ2h0PSIzMiIgcng9IjQiIHN0cm9rZT0iIzEwQjk4MSIgc3Ryb2tlLXdpZHRoPSIzIiBmaWxsPSIjMUUyOTNCIi8+PGNpcmNsZSBjeD0iMjQiIGN5PSIyOCIgcj0iNCIgZmlsbD0iIzEwQjk4MSIvPjxwYXRoIGQ9Ik0xMiA0MGw4LTggNCA0IDE0LTE0IDEwIDEwIiBzdHJva2U9IiMxMEI5ODEiIHN0cm9rZS13aWR0aD0iMyIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIi8+PC9zdmc+';
/** Debugger tool icon (bug) */
exports.TOOL_ICON_DEBUGGER =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48ZWxsaXBzZSBjeD0iMzIiIGN5PSIzNiIgcng9IjEyIiByeT0iMTQiIHN0cm9rZT0iI0Y0NzI1MyIgc3Ryb2tlLXdpZHRoPSIzIiBmaWxsPSIjMUUyOTNCIi8+PGNpcmNsZSBjeD0iMzIiIGN5PSIyMCIgcj0iNiIgc3Ryb2tlPSIjRjQ3MjUzIiBzdHJva2Utd2lkdGg9IjMiIGZpbGw9IiMxRTI5M0IiLz48cGF0aCBkPSJNMTYgMjhsMTAtNE0xNiA0NGwxMC00TTE2IDM2aDEwTTQ4IDI4bC0xMC00TTQ4IDQ0bC0xMC00TTQ4IDM2aC0xMCIgc3Ryb2tlPSIjRjQ3MjUzIiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjwvc3ZnPg==';
/** Asset tool icon (layers/collection) */
exports.TOOL_ICON_ASSET =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cGF0aCBkPSJNMzIgMTRMMTIgMjZ2MTJsMjAgMTIgMjAtMTJWMjZMMzIgMTR6IiBzdHJva2U9IiNGQkJGMjQiIHN0cm9rZS13aWR0aD0iMyIgZmlsbD0iIzFFMjkzQiIvPjxwYXRoIGQ9Ik0xMiAyNmwyMCAxMiAyMC0xMk0zMiAzOHYxMiIgc3Ryb2tlPSIjRkJCRjI0IiBzdHJva2Utd2lkdGg9IjMiLz48L3N2Zz4=';
/** JS Debug tool icon (code brackets with play) */
exports.TOOL_ICON_CODE_DEBUGGER =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cGF0aCBkPSJNMjAgMThsLTggMTQgOCAxNCIgc3Ryb2tlPSIjRkJCRjI0IiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjxwYXRoIGQ9Ik00NCAxOGw4IDE0LTggMTQiIHN0cm9rZT0iI0ZCQkYyNCIgc3Ryb2tlLXdpZHRoPSIzIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48cGF0aCBkPSJNMjggNDRsMTItOCIgc3Ryb2tlPSIjRkJCRjI0IiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjwvc3ZnPg==';
/** Map of tool category to icon */
exports.TOOL_CATEGORY_ICONS = {
  browser: exports.TOOL_ICON_BROWSER,
  terminal: exports.TOOL_ICON_TERMINAL,
  desktop: exports.TOOL_ICON_DESKTOP,
  file: exports.TOOL_ICON_FILE,
  app: exports.TOOL_ICON_APP,
  system: exports.TOOL_ICON_SYSTEM,
  image: exports.TOOL_ICON_IMAGE,
  debugger: exports.TOOL_ICON_DEBUGGER,
  asset: exports.TOOL_ICON_ASSET,
  'code-debugger': exports.TOOL_ICON_CODE_DEBUGGER,
};
/**
 * Derive a tool category icon from the tool name/ID.
 * Returns null if no matching category is found.
 *
 * @param toolName - The tool name or ID (e.g., "p1_browser_session", "mcp__server__tool")
 * @returns Base64 data URI for the icon, or null if no match
 */
function deriveToolIcon(toolName) {
  if (!toolName || typeof toolName !== 'string') {
    return null;
  }
  const normalized = toolName.toLowerCase();
  if (normalized.startsWith('p1_system_')) {
    if (
      normalized.includes('create_or_update_tool') ||
      normalized.includes('publish_local_agent_tool') ||
      normalized.includes('unpublish_local_agent_tool')
    ) {
      return exports.TOOL_ICON_TOOL_UPDATE;
    }
    if (normalized.includes('browser_profile')) {
      return exports.TOOL_ICON_BROWSER_PROFILE;
    }
    if (normalized.includes('terminal_profile') || normalized.includes('container_profile')) {
      return exports.TOOL_ICON_TERMINAL_PROFILE;
    }
    if (normalized.includes('agent')) {
      return exports.TOOL_ICON_AGENT;
    }
  }
  // Browser tools
  if (normalized.startsWith('p1_browser_') || normalized.includes('browser')) {
    return exports.TOOL_ICON_BROWSER;
  }
  // Terminal tools
  if (normalized.startsWith('p1_terminal_') || normalized.includes('terminal')) {
    return exports.TOOL_ICON_TERMINAL;
  }
  // Desktop tools
  if (normalized.startsWith('p1_desktop_') || normalized.includes('desktop')) {
    return exports.TOOL_ICON_DESKTOP;
  }
  // File tools
  if (normalized.startsWith('p1_file_') || normalized.includes('file')) {
    return exports.TOOL_ICON_FILE;
  }
  // App tools (macOS native apps)
  if (normalized.startsWith('p1_app_')) {
    return exports.TOOL_ICON_APP;
  }
  // System tools (including p1_todo, p1_wait)
  if (normalized.startsWith('p1_system_') || normalized === 'p1_todo' || normalized === 'p1_wait') {
    return exports.TOOL_ICON_SYSTEM;
  }
  // Image analysis tools
  if (normalized.startsWith('p1_image_') || normalized.includes('image')) {
    return exports.TOOL_ICON_IMAGE;
  }
  // Asset tools
  if (normalized.startsWith('p1_asset_') || normalized.includes('asset')) {
    return exports.TOOL_ICON_ASSET;
  }
  // Debug tools
  if (normalized.includes('debug')) {
    return exports.TOOL_ICON_DEBUGGER;
  }
  return null;
}
/**
 * Get icon for a tool, checking multiple sources in priority order:
 * 1. Explicit appIcon from metadata
 * 2. Result metadata appIcon
 * 3. Derived icon from tool name
 *
 * @param toolName - The tool name/ID
 * @param metadata - Optional metadata object that may contain appIcon
 * @param result - Optional result object that may contain _meta.appIcon
 * @returns Icon data URI or null
 */
function resolveToolIcon(toolName, metadata, result) {
  // Extract icon from metadata
  const extractIcon = record => {
    if (!record || typeof record !== 'object') return null;
    const rawIcon = record.appIcon;
    if (typeof rawIcon === 'string' && rawIcon.trim().length > 0) {
      return rawIcon.trim();
    }
    return null;
  };
  // 1. Check metadata appIcon
  const metadataIcon = extractIcon(metadata);
  if (metadataIcon) {
    return metadataIcon;
  }
  // 2. Check result._meta appIcon
  const resultMeta =
    result && typeof result === 'object' && result?._meta && typeof result._meta === 'object'
      ? result._meta
      : null;
  const resultIcon = extractIcon(resultMeta);
  if (resultIcon) {
    return resultIcon;
  }
  // 3. Derive from tool name
  return deriveToolIcon(toolName);
}
// Re-export schema-derived tool builder types for convenience
