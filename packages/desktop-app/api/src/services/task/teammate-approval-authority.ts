// Cross-device teammate approval authority (EFTO-421).
//
// A teammate agent (for example a manager) on another enrolled computer of the same
// owner account may list, approve and reject the pending tool approvals of an
// employee task on this computer. The sending computer names its own agent and
// chat in signed request metadata; the receiving computer verifies the signature
// against its enrolled team (see enrolledEmployeeTaskSourceDeviceId) before any of
// these claims are used. Nothing here is a tool input.
//
// Dependency-free so it can be exercised directly by node --test.

export const PRIVATE_EMPLOYEE_TASK_APPROVAL_META = 'privateEmployeeTaskApproval';

export const TEAMMATE_APPROVAL_ACTIONS: ReadonlySet<string> = new Set([
  'list_pending_approvals',
  'approve_pending_tool',
  'reject_pending_tool',
]);

/** What the signed source computer says about its calling agent. */
export type TeammateApprovalClaim = { employeeId: string; sessionId: string };

/** Installed into the receiver's execution context only after signature verification. */
export type TeammateApprovalAuthority = {
  sourceDeviceId: string;
  managerEmployeeId: string;
  originSessionId: string;
  accountEmail: string;
};

/** Same contract as isEmployeeDelegationId in @aglit-ai/types. */
export const isTeammateApprovalId = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value);

const isEmail = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

/**
 * Reads the sender's claim from request metadata.
 * Returns null when the request carries no claim, or 'invalid' when the claim is
 * present but malformed or attached to anything other than a sessionless p1_task
 * approval action.
 */
export function parseTeammateApprovalClaim(
  meta: Record<string, unknown> | undefined,
  toolId: string,
  args: Record<string, unknown>,
  hasRequestSession: boolean
): TeammateApprovalClaim | null | 'invalid' {
  const raw = meta?.[PRIVATE_EMPLOYEE_TASK_APPROVAL_META];
  if (raw === undefined) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'invalid';
  const claim = raw as Record<string, unknown>;
  if (Object.keys(claim).some(key => key !== 'employeeId' && key !== 'sessionId')) return 'invalid';
  if (
    toolId !== 'p1_task' ||
    !TEAMMATE_APPROVAL_ACTIONS.has(String(args.action)) ||
    hasRequestSession ||
    !isTeammateApprovalId(claim.employeeId) ||
    !isTeammateApprovalId(claim.sessionId)
  )
    return 'invalid';
  return { employeeId: claim.employeeId, sessionId: claim.sessionId };
}

/** Verified authority from context metadata, or undefined if absent or malformed. */
export function readTeammateApprovalAuthority(value: unknown): TeammateApprovalAuthority | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  if (
    !isTeammateApprovalId(v.sourceDeviceId) ||
    !isTeammateApprovalId(v.managerEmployeeId) ||
    !isTeammateApprovalId(v.originSessionId) ||
    !isEmail(v.accountEmail)
  )
    return undefined;
  return {
    sourceDeviceId: v.sourceDeviceId,
    managerEmployeeId: v.managerEmployeeId,
    originSessionId: v.originSessionId,
    accountEmail: v.accountEmail,
  };
}

/** The delegation scope used by approval oversight for a verified teammate decision. */
export type TeammateApprovalDelegation = {
  version: 1;
  managerEmployeeId: string;
  employeeId: string;
  sourceDeviceId: string;
  targetDeviceId: string;
  originSessionId: string;
  employeeTaskId: string;
  requestId: string;
  requestedByEmail: string;
};

/**
 * Binds a verified teammate to one exact local task. The original requester is the
 * task's saved requester when present, otherwise the verified owner account.
 */
export function teammateApprovalDelegation(
  authority: TeammateApprovalAuthority,
  task: { id: string; requestedByEmail?: unknown },
  ownerEmployeeId: string,
  targetDeviceId: string,
  requestId: string
): TeammateApprovalDelegation {
  if (
    !isTeammateApprovalId(task.id) ||
    !isTeammateApprovalId(ownerEmployeeId) ||
    !isTeammateApprovalId(targetDeviceId) ||
    !isTeammateApprovalId(requestId)
  )
    throw new Error('Invalid teammate approval scope.');
  return {
    version: 1,
    managerEmployeeId: authority.managerEmployeeId,
    employeeId: ownerEmployeeId,
    sourceDeviceId: authority.sourceDeviceId,
    targetDeviceId,
    originSessionId: authority.originSessionId,
    employeeTaskId: task.id,
    requestId,
    requestedByEmail: isEmail(task.requestedByEmail) ? task.requestedByEmail : authority.accountEmail,
  };
}
