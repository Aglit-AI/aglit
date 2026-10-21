import { RETIRED_WEBSITE_TOOL_IDS } from './retired-website-tools';

/** Retired built-ins remain readable in saved records, never discoverable or executable.
 * Keep website-only compatibility exports in retired-website-tools unchanged. */
export const RETIRED_CUSTOM_TOOL_IDS = [
  ...RETIRED_WEBSITE_TOOL_IDS,
  // The local provider also accepts normalized and legacy-prefixed copies.
  'p1_vm', 'custom_p1_vm', 'local_p1_vm',
] as const;

const retiredCustomTools = new Set<string>(RETIRED_CUSTOM_TOOL_IDS);
export function isRetiredCustomTool(toolId: unknown): boolean {
  return typeof toolId === 'string' && retiredCustomTools.has(toolId.trim());
}
