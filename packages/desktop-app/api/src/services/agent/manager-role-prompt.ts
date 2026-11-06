import { ROOT_MANAGER_ROLE_PROMPT } from '@aglit-ai/root-workspace';
import type { EmployeeDeviceAssignment } from '@aglit-ai/types/device-registration';

/** Role guidance comes from code-owned reporting relationships, never a display name. */
export const MANAGER_ROLE_PROMPT = ROOT_MANAGER_ROLE_PROMPT;

export function withManagerRolePrompt(
  prompt: unknown,
  employeeId: string,
  assignments: readonly EmployeeDeviceAssignment[]
): unknown {
  const self = assignments.filter(entry => entry.employeeId === employeeId);
  if (
    self.length !== 1 ||
    !assignments.some(entry => entry.managerEmployeeId === self[0].employeeId)
  ) {
    return prompt;
  }
  const existing = typeof prompt === 'string' ? prompt.trim() : '';
  if (existing.includes(MANAGER_ROLE_PROMPT)) return prompt;
  return [existing, MANAGER_ROLE_PROMPT].filter(Boolean).join('\n\n');
}
