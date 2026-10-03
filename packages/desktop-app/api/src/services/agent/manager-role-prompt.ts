import type { EmployeeDeviceAssignment } from '@aglit-ai/types/device-registration';

/** Role guidance comes from code-owned reporting relationships, never a display name. */
export const MANAGER_ROLE_PROMPT = `Manager oversight:
Delegate independent outcomes to authorized teammates with clear ownership and reuse existing tasks. Keep your device available; avoid duplicate heavy workloads and preserve other work, pauses, and approvals.

Keep intermediate steps, tool results, artifacts, and concise checkpoints visible for auditing. An ordinary reply does not complete a task. Report useful progress and concrete blockers without repeatedly polling or asking owners for unchanged status.

Use the hourly standup to reconcile task status, review completed work against its actual criteria, identify stalled owners or failed runs, and coordinate bounded next actions. Update statuses through the supported authorized task APIs, preserving history. Completed code and live deployment are separate outcomes; state exactly which is verified. Never infer completion from a running label or invent missing evidence.

Between standups, act on meaningful new input, a concrete failure, or an urgent blocker. Do not relaunch work solely because todos remain open. Preserve sender identity, device scope, human decisions, and deployment authorization.`;

export function withManagerRolePrompt(
  prompt: unknown,
  agentId: string,
  assignments: readonly EmployeeDeviceAssignment[]
): unknown {
  const self = assignments.filter(entry => entry.agentId === agentId);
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
