/**
 * Tool utilities for parsing and displaying tool information.
 * Ported from packages/web-app/src/pages/AgentPage.tsx
 */

// Built-in tool prefixes (first-party tools)
export const BUILTIN_PREFIXES = [
  'p1_app_',
  'p1_asset_',
  'p1_browser_',
  'p1_desktop_',
  'p1_file_',
  'p1_image_',
  'p1_code-debugger_',
  'p1_system_',
  'p1_terminal_',
];

/**
 * Check if a tool ID is a built-in (first-party) tool
 */
export function isBuiltInTool(toolId: string): boolean {
  return BUILTIN_PREFIXES.some(
    prefix => toolId.startsWith(prefix) || toolId.includes(`__${prefix.replace('p1_', '')}`)
  );
}

// Tool category colors
export const TOOL_CATEGORY_COLORS: Record<string, string> = {
  browser: 'text-blue-400',
  terminal: 'text-green-400',
  desktop: 'text-purple-400',
  asset: 'text-yellow-400',
  file: 'text-orange-400',
  system: 'text-slate-400',
  image: 'text-pink-400',
  app: 'text-cyan-400',
};

/**
 * Parse a tool ID into a readable display name and category
 */
export function parseToolId(toolId: string): { displayName: string; category: string } {
  // Remove common prefixes
  const name = toolId.replace(/^p1_/, '').replace(/^mcp__[^_]+__/, '');

  // Detect category from the name
  let category = 'system';
  for (const cat of Object.keys(TOOL_CATEGORY_COLORS)) {
    if (name.toLowerCase().includes(cat)) {
      category = cat;
      break;
    }
  }

  // Convert snake_case to Title Case
  const displayName = name
    .split('_')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

  return { displayName, category };
}

// Directory variable tooltips
export const DIRECTORY_TOOLTIPS: Record<string, string> = {
  '${session}':
    'Temporary session directory for this agent run. Files here are cleaned up after the session ends.',
  '${workspace}': 'The current project or working directory opened by the user.',
};

/**
 * Get tooltip for a directory path variable
 */
export function getDirectoryTooltip(dir: string): string | undefined {
  return DIRECTORY_TOOLTIPS[dir];
}

// App ID display names and icons
export const APP_ID_DISPLAY: Record<string, { name: string; iconType: 'chrome' | 'default' }> = {
  browser: { name: 'Sandboxed Browser', iconType: 'chrome' },
};

/**
 * Get display info for an app ID
 */
export function getAppDisplay(appId: string): { name: string; iconType: 'chrome' | 'default' | null } {
  const display = APP_ID_DISPLAY[appId.toLowerCase()];
  if (display) {
    return display;
  }
  return { name: appId, iconType: null };
}

// Provider display names
export const PROVIDER_NAMES: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
};

// Platform display names
export const PLATFORM_NAMES: Record<string, { name: string; icon: string }> = {
  darwin: { name: 'macOS', icon: '' },
  linux: { name: 'Linux', icon: '🐧' },
  win32: { name: 'Windows', icon: '🪟' },
};

// Default items per page for tools
export const TOOLS_PER_PAGE = 6;
