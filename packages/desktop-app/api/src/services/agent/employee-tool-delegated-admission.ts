import type { Request } from 'express';
import type { RemoteAccessRequest } from '../../middleware/remote-api-access-security-middleware';
import type { EmployeeToolExecution } from './employee-tool-execution';
import { enrolledEmployeeTaskSourceDeviceId } from './employee-tool-execution-support';
import { admitReassignedTaskCancel, reassignedTaskCancelId, recordReassignedTaskCancel } from './delegated-task-cancel';
import { parseTeammateApprovalClaim, type TeammateApprovalAuthority } from '../task/teammate-approval-authority';

type StorageManager = EmployeeToolExecution['ports']['storageManager'];

/** An HTTP answer the request handler sends unchanged and then stops. */
export type DelegatedAdmissionReply = { status: number; body: unknown };

type DelegatedRequest = {
  req: Request;
  storageManager: StorageManager;
  employeeId: string;
  stableId: string;
  args: Record<string, unknown>;
  meta: Record<string, unknown>;
  hasRequestSession: boolean;
};

const enrolledComputerRequired: DelegatedAdmissionReply = {
  status: 403,
  body: { error: 'Enrolled employee computer required' },
};

/**
 * A task's original computer may cancel it here without this computer's approval, and
 * only that: see delegated-task-cancel.ts for the exact limits. Returns a reply when the
 * request is answered here, or null when the cancel is admitted and should run.
 */
export async function admitDelegatedTaskCancel(
  request: DelegatedRequest & { delegatedCreate: boolean },
): Promise<DelegatedAdmissionReply | null> {
  const { req, storageManager, employeeId, stableId, args, meta } = request;
  const cancelSource = (meta as { privateEmployeeTaskCancelSource?: { employeeId?: unknown } }).privateEmployeeTaskCancelSource;
  const sourceEmployeeId = typeof cancelSource?.employeeId === 'string' ? cancelSource.employeeId : '';
  if (request.delegatedCreate || stableId !== 'p1_task' || request.hasRequestSession ||
      !sourceEmployeeId || !reassignedTaskCancelId(args)) {
    return { status: 400, body: { error: 'Invalid private employee task cancel request' } };
  }
  const sourceDeviceId = await enrolledEmployeeTaskSourceDeviceId(req as RemoteAccessRequest, storageManager)
    .catch(() => null);
  if (!sourceDeviceId) {
    return enrolledComputerRequired;
  }
  const admission = await admitReassignedTaskCancel(storageManager, employeeId, args,
    { deviceId: sourceDeviceId, employeeId: sourceEmployeeId });
  recordReassignedTaskCancel(storageManager.userDataPath, {
    outcome: admission.outcome, taskId: admission.taskId, employeeId, sourceDeviceId, sourceEmployeeId,
    requester: (req as RemoteAccessRequest).remoteUser?.email ?? '',
    ...(admission.outcome === 'admitted' ? {}
      : admission.outcome === 'already_closed' ? { detail: 'already ' + (admission.task.resolution ?? admission.task.status) }
      : { detail: admission.message }),
  });
  const id = req.body?.id ?? null;
  if (admission.outcome === 'already_closed') {
    // The source adopts this result for its own record; nothing changes here.
    const outcome = { success: true, action: 'update', taskId: admission.taskId, alreadyClosed: true, task: admission.task };
    return { status: 200, body: { jsonrpc: '2.0', id,
      result: { content: [{ type: 'text', text: JSON.stringify(outcome, null, 2) }], isError: false,
        _meta: { toolName: 'p1_task', result: outcome } } } };
  }
  if (admission.outcome === 'missing') {
    // A tool result, not a failure: the source closes its own record on this answer.
    return { status: 200, body: { jsonrpc: '2.0', id,
      result: { content: [{ type: 'text', text: admission.message }], isError: true } } };
  }
  if (admission.outcome === 'refused') {
    return { status: admission.status, body: { error: admission.message } };
  }
  return null;
}

/**
 * A teammate agent on another enrolled computer of this owner account may resolve this
 * computer's task approvals. Its claim is used only after the request signature is
 * verified against the enrolled team; the task, session and approval binding is then
 * checked by task-approval-runtime.
 */
export async function admitTeammateApproval(
  request: DelegatedRequest & { delegatedCreate: boolean; delegatedCancel: boolean },
): Promise<{ reply: DelegatedAdmissionReply } | { authority: TeammateApprovalAuthority | undefined }> {
  const claim = parseTeammateApprovalClaim(request.meta, request.stableId, request.args, request.hasRequestSession);
  if (claim === 'invalid' || (claim && (request.delegatedCreate || request.delegatedCancel))) {
    return { reply: { status: 400, body: { error: 'Invalid private employee approval request' } } };
  }
  if (!claim) {
    return { authority: undefined };
  }
  const sourceDeviceId = await enrolledEmployeeTaskSourceDeviceId(request.req as RemoteAccessRequest, request.storageManager)
    .catch(() => null);
  const accountEmail = (request.req as RemoteAccessRequest).remoteUser?.email?.trim().toLowerCase();
  if (!sourceDeviceId || !accountEmail) {
    return { reply: enrolledComputerRequired };
  }
  return { authority: {
    sourceDeviceId,
    managerEmployeeId: claim.employeeId,
    originSessionId: claim.sessionId,
    accountEmail,
  } };
}
