import { RETIRED_WEBSITE_TOOL_IDS } from './retired-website-tools';

/** Retired built-ins remain readable in saved records, never discoverable or executable.
 * Keep website-only compatibility exports in retired-website-tools unchanged. */
export const RETIRED_CUSTOM_TOOL_IDS = [
  ...RETIRED_WEBSITE_TOOL_IDS,
  'custom_blender',
  // The local provider also accepts normalized and legacy-prefixed copies.
  'custom_p1_vm', 'local_p1_vm',
  'p1_code', 'custom_p1_code', 'local_p1_code',
  'p1_codex_browser', 'p1_codex_computer',
  'p1_iphone', 'custom_p1_iphone', 'local_p1_iphone',
  'p1_android', 'custom_p1_android', 'local_p1_android',
] as const;

const retiredCustomTools = new Set<string>(RETIRED_CUSTOM_TOOL_IDS);
export function isRetiredCustomTool(toolId: unknown): boolean {
  return typeof toolId === 'string' && retiredCustomTools.has(toolId.trim());
}

/** Shared rejection text for retired built-ins and installed legacy copies. */
export function retiredCustomToolMessage(toolId: string): string {
  if (/^(?:(?:custom|local)_)?p1_(?:iphone|android)$/.test(toolId.trim())) {
    return 'This phone tool is retired. Use the matching installed Aglit CLI Console sign-in flow, open Devices, select the registered phone, and control its expanded viewer with p1_browser_use.';
  }
  if (['p1_codex_browser', 'p1_codex_computer'].includes(toolId.trim())) {
    return 'This automation tool is retired. Use p1_browser_use for Chrome or p1_computer_use for native apps.';
  }
  if (toolId.trim() === 'custom_blender') {
    return 'This Blender tool is retired. Use p1_computer_use for Blender.';
  }
  if (['p1_code', 'custom_p1_code', 'local_p1_code'].includes(toolId.trim())) {
    return 'The code launcher is retired. Use the current chat and its platform tools.';
  }
  if ((RETIRED_WEBSITE_TOOL_IDS as readonly string[]).includes(toolId.trim())) {
    return 'This website tool is retired. Use an authorized MCP connector or p1_browser_use for website interaction.';
  }
  return 'This legacy VM tool is retired. Use the Host app controls or p1_system host_vm_control.';
}
