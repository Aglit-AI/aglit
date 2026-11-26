import type { Task } from '@aglit-ai/types';
import { isHighRiskScore } from '@aglit-ai/runtime-api/provider/approval-policy';
import type { EmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import type { PendingApprovalEntry, ApprovalDecisionActor } from '../../runtime/desktop-approvals';
import { isSavedCredentialApproval, SAVED_CREDENTIAL_APPROVAL_REFUSAL } from '../agent/saved-credential-approval';

export const TASK_APPROVAL_ACTIONS = new Set([
  'list_pending_approvals',
  'approve_pending_tool',
  'reject_pending_tool',
]);
export type TaskApprovalAction =
  | 'list_pending_approvals'
  | 'approve_pending_tool'
  | 'reject_pending_tool';
export type ApprovalScope = {
  task: Task;
  employeeId: string;
  deviceId: string;

  delegation?: EmployeeTaskDelegation;
  /** Resolved by the backend feature flag, never a tool input. */
  peerApprovalsEnabled?: boolean;
};
export type ApprovalSession = { id: string; held: boolean };
export type ApprovalDependencies = {
  authorize: (taskId: string) => Promise<ApprovalScope>;
  sessions: (scope: ApprovalScope, sessionId?: string) => Promise<ApprovalSession[]>;
  pending: (sessionId: string, scope: ApprovalScope) => Promise<PendingApprovalEntry[]>;
  approve: (
    entry: PendingApprovalEntry,
    actor: ApprovalDecisionActor,
    validate: (current: PendingApprovalEntry) => void
  ) => Promise<unknown>;
  reject: (
    entry: PendingApprovalEntry,
    reason: string,
    actor: ApprovalDecisionActor,
    validate: (current: PendingApprovalEntry) => void
  ) => Promise<unknown>;
};

// Only explicit reversible file actions are delegated initially. Shell/custom/browser mutations
// have no authoritative release/effect classification and therefore remain user approvals.
const ROUTINE_FILE_ACTIONS = new Set([
  'view',
  'search_paths',
  'search_content',
  'patch',
  'update',
  'session_write',
]);
export function managerApprovalDenial(
  scope: ApprovalScope,
  session: ApprovalSession,
  entry: PendingApprovalEntry
): string {
  if (!scope.delegation)
    return 'Agents cannot resolve their own approvals; a different authorized agent is required.';
  if (
    scope.delegation.sourceDeviceId === scope.delegation.targetDeviceId ||
    scope.delegation.managerEmployeeId === scope.delegation.employeeId
  )
    return 'Agents cannot resolve their own approvals; a different authorized agent is required.';
  if (!scope.delegation.requestedByEmail)
    return 'The original authenticated requester is unavailable.';
  if (scope.task.status === 'paused' || scope.task.status === 'completed' || session.held)
    return 'The task or session is held or stopped; preserve the user decision.';
  if (entry.status !== 'pending') return 'This approval is already resolved.';
  if (entry.pausedType === 'manual') return 'User input requires the original user.';
  if (entry.employeeId !== scope.employeeId || entry.sessionId !== session.id)
    return 'Pending approval ownership does not match the authorized task session.';
  if (!Number.isFinite(entry.riskScore) || entry.riskScore! < 0 || entry.riskScore! > 100)
    return 'Unknown risk requires user approval.';
  // Not delegated to a manager agent, even with peer approvals on.
  if (isSavedCredentialApproval(entry)) return SAVED_CREDENTIAL_APPROVAL_REFUSAL;
  if (scope.peerApprovalsEnabled) return '';
  if (isHighRiskScore(entry.riskScore)) return 'High risk requires user approval in manager-only mode.';
  const tool = entry.presentation.resolvedToolId || entry.toolName;
  if (tool !== 'p1_file' || !ROUTINE_FILE_ACTIONS.has(String(entry.arguments.action)))
    return 'This action requires user approval; release and consequential effects are not delegated.';
  return '';
}

/** Dependencies authorize persisted task/run/session identity before consulting approval state.
 * This service never accepts an arbitrary agent, device, workspace, role, or requester input.
 */
export async function executeTaskApprovalAction(
  args: Record<string, unknown>,
  deps: ApprovalDependencies
): Promise<Record<string, unknown>> {
  const action = args.action as TaskApprovalAction;
  const scope = await deps.authorize(args.task_id as string);
  const sessions = await deps.sessions(scope, args.session_id as string | undefined);
  const boundedText = (value: unknown) =>
    (typeof value === 'string' ? value : '').slice(0, 1200);
  const base = {
    success: true,
    action,
    task_id: scope.task.id,
    ...(scope.task.ticketId ? { ticket_id: scope.task.ticketId } : {}),
  };
  const approvals: { entry: PendingApprovalEntry; session: ApprovalSession }[] = [];
  for (const session of sessions) {
    for (const entry of await deps.pending(session.id, scope)) {
      if (
        entry.status === 'pending' &&
        entry.pausedType !== 'manual' &&
        entry.employeeId === scope.employeeId &&
        entry.sessionId === session.id
      )
        approvals.push({ entry, session });
    }
  }
  if (action === 'list_pending_approvals') {
    const limit = typeof args.limit === 'number' ? args.limit : 20;
    return {
      ...base,
      has_more: approvals.length > limit,
      approvals: approvals.slice(0, limit).map(({ entry, session }) => {
        const denial_reason = managerApprovalDenial(scope, session, entry);
        return {
          tool_execution_id: entry.id,
          session_id: session.id,
          employee_id: scope.employeeId,
          device_id: scope.deviceId,
          ...(scope.employeeId ? { employee_id: scope.employeeId } : {}),
          tool_name: entry.presentation.resolvedToolId || entry.toolName,
          ...(typeof entry.arguments.action === 'string'
            ? { action: boundedText(entry.arguments.action) }
            : {}),
          display_name: boundedText(entry.presentation.displayName),
          reason: boundedText(entry.approvalRequest || entry.arguments.x_aglit_ai_tool_reason),
          ...(typeof entry.riskScore === 'number' &&
          Number.isFinite(entry.riskScore) &&
          entry.riskScore >= 0 &&
          entry.riskScore <= 100
            ? { risk_score: entry.riskScore }
            : {}),
          requested_at: entry.requestedAt,
          can_approve: !denial_reason,
          denial_reason,
        };
      }),
    };
  }
  if (!scope.delegation) throw new Error('Agents cannot resolve their own pending approvals.');
  if (sessions.length !== 1 || sessions[0].id !== args.session_id)
    throw new Error('An exact authorized task session is required.');
  const match = approvals.find(({ entry }) => entry.id === args.tool_execution_id);
  if (!match)
    return {
      ...base,
      session_id: args.session_id,
      tool_execution_id: args.tool_execution_id,
      status: 'already_resolved',
    };
  const { entry, session } = match;
  const validate = (current: PendingApprovalEntry) => {
    if (
      current.id !== entry.id ||
      current.requestedAt !== entry.requestedAt ||
      current.employeeId !== scope.employeeId ||
      current.sessionId !== session.id ||
      current.status !== 'pending'
    )
      throw new Error('The exact pending approval changed; inspect a fresh inventory.');
    const denial = managerApprovalDenial(scope, session, current);
    if (denial) throw new Error(denial);
  };
  validate(entry);
  const delegation = scope.delegation;
  const actor: ApprovalDecisionActor = {
    manager_employee_id: delegation.managerEmployeeId,
    source_device_id: delegation.sourceDeviceId,
    origin_session_id: delegation.originSessionId,
    request_id: delegation.requestId,
    original_requester_email: delegation.requestedByEmail!,
    task_id: scope.task.id,
    employee_id: delegation.employeeId,
    target_device_id: scope.deviceId,
    target_employee_id: scope.employeeId,
    target_session_id: session.id,
    reason: boundedText(args.reason),
  };
  if (action === 'approve_pending_tool') await deps.approve(entry, actor, validate);
  else await deps.reject(entry, boundedText(args.reason), actor, validate);
  const {
    task_id: _task,
    employee_id: _employee,
    target_device_id: _device,
    target_employee_id: _agent,
    target_session_id: _session,
    reason: _reason,
    ...decision_actor
  } = actor;
  return {
    ...base,
    session_id: session.id,
    tool_execution_id: entry.id,
    status: action === 'approve_pending_tool' ? 'approved' : 'rejected',
    decision_actor,
  };
}
