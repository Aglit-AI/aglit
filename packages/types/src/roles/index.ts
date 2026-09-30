import { isAlwaysEnabledTool } from '../tool-types';
import { IC_TOOL_ACTIONS } from './ic';
import { MANAGER_TOOL_ACTIONS } from './manager';

export { IC_TOOL_ACTIONS, GOOGLE_WORKSPACE_TOOL_IDS } from './ic';
export { MANAGER_TOOL_ACTIONS } from './manager';

export type OrgRole = 'ic' | 'manager';

export const resolveOrgRole = (agent: { orgRole?: string | null }): OrgRole =>
  agent.orgRole === 'manager' ? 'manager' : 'ic';

export const getRoleToolActions = (role: OrgRole, toolId: string): string[] | null => {
  const pack = role === 'manager' ? MANAGER_TOOL_ACTIONS : IC_TOOL_ACTIONS;
  const normalized = toolId.trim().toLowerCase();
  if (normalized === 'p1_custom' || normalized.startsWith('custom_')) {
    return null;
  }
  if (pack[normalized] || pack[toolId]) {
    return pack[normalized] ?? pack[toolId] ?? null;
  }
  if (isAlwaysEnabledTool(normalized) || isAlwaysEnabledTool(toolId)) {
    return null;
  }
  // Actionless tools still require explicit agent access; the role filter must not hide them.
  if (normalized === 'p1_passwords') {
    return null;
  }
  if (normalized.startsWith('p1_')) {
    return [];
  }
  return null;
};
