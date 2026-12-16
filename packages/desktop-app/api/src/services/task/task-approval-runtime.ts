import { container } from 'tsyringe';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { validateGeneratedToolInput } from '../tool/tool-input-schema-validation';
import { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from './task-service';
import { PausedToolService } from '../../runtime/desktop-approvals';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { readSessionConfig } from '../chat/chat-history-service';
import { wasSessionUserCancelled } from '../chat/chat-orchestrator-service';
import { readSessionTerminalReason } from '../../runtime/desktop-conversation-lifecycle';
import { RemoteAccessService } from '../remote/remote-access-service';
import { getTaskDefinitionEmployeeId } from './task-definition-contract';
import {
  isEmployeeDelegationId,
} from '@aglit-ai/types/employee-task-delegation';
import {
  executeTaskApprovalAction,
  managerApprovalDenial,
  type ApprovalScope,
} from './task-approval-oversight';
import { readTeammateApprovalAuthority, teammateApprovalDelegation } from './teammate-approval-authority';

/** Receives only backend-installed execution context, never caller role/identity fields.
 * Two callers are admitted: the agent session that owns the task (inventory only), and a
 * teammate agent whose computer signed the request over the private employee tunnel. The
 * receiver installs `enrolledEmployeeTaskApproval` only after verifying that signature
 * against its enrolled team and owner account; such a request carries no local session. */
export async function handleTaskApprovalAction(
  args: Record<string, unknown>,
  context: ToolExecutionContext | undefined,
  tasks: TaskService
) {
  const validation = validateGeneratedToolInput('p1_task', args);
  if (!validation.ok) throw new Error('Invalid scoped approval input.');
  const teammate = readTeammateApprovalAuthority(context?.metadata?.enrolledEmployeeTaskApproval);
  if (
    !context?.id ||
    !isEmployeeDelegationId(context.employeeId) ||
    context.employeeTaskDelegation ||
    (teammate
      ? context.sessionId !== undefined || context.isRemoteSession !== true
      : !isEmployeeDelegationId(context.sessionId))
  )
    throw new Error('Use this action from the authenticated agent session that owns the original task. If human approval is required, the original requester should use the pending approval card in the original chat.');
  const storage = container.resolve(FileStorageManager);
  const paused = container.resolve(PausedToolService);
  const management = container.resolve(EmployeeManagementService);
  const deviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const authorize = async (taskId: string): Promise<ApprovalScope> => {
    if (!isEmployeeDelegationId(taskId)) throw new Error('Invalid task identifier.');
    const task = await tasks.getTaskForExecution(taskId);
    if (!task) throw new Error('An exact locally owned task is required.');
    const employeeId = getTaskDefinitionEmployeeId(task);
    if (!employeeId || employeeId !== context.employeeId || task.delegatedExecution?.role === 'manager')
      throw new Error('Only the saved local task owner can inspect these approvals.');
    if (!teammate) return { task, employeeId, deviceId };
    if (!deviceId) throw new Error('This computer has no registered device identity.');
    return {
      task,
      employeeId,
      deviceId,
      delegation: teammateApprovalDelegation(teammate, task, employeeId, deviceId, context.id!),
    };
  };
  const sessions = async (scope: ApprovalScope, requested?: string) => {
    const runs = await tasks.listTaskRuns(scope.task.id);
    // Bound inventory to the newest persisted run unless an exact historical session
    // was requested. Never scan every historical task chat during standup.
    const selected = requested ? runs.find((run) => run.chatSessionId === requested) : runs[0];
    const selectedId = selected?.chatSessionId;
    const ids =
      typeof selectedId === 'string' && isEmployeeDelegationId(selectedId) ? [selectedId] : [];
    if (requested && !ids.includes(requested))
      throw new Error('Session is not bound to this authorized task run.');
    const result = [];
    for (const id of requested ? [requested] : ids) {
      const sessionPath = storage.getFullFilePath(['agents', scope.employeeId, 'sessions', id]);
      const config = readSessionConfig(sessionPath);
      if (
        !config ||
        config.taskId !== scope.task.id ||
        config.employeeId !== scope.employeeId ||
        config.deviceId !== scope.deviceId
      )
        throw new Error('Task/run/session agent or device binding mismatch.');
      const terminal = readSessionTerminalReason(id, scope.employeeId, sessionPath);
      result.push({
        id,
        held: wasSessionUserCancelled(id) || terminal === 'stopped' || terminal === 'cancelled',
      });
    }
    return result;
  };
  const beforeDecision = async (
    entry: import('../../runtime/desktop-approvals').PendingApprovalEntry
  ) => {
    const scope = await authorize(args.task_id as string);
    const session = (await sessions(scope, entry.sessionId))[0];
    if (!session) throw new Error('Exact session binding is unavailable.');
    const denial = managerApprovalDenial(scope, session, entry);
    if (denial) throw new Error(denial);
  };
  return executeTaskApprovalAction(args, {
    authorize,
    sessions,
    pending: async (id, scope) => {
      await paused.ensureStorageLoaded();
      const entries = await paused.rehydratePendingApprovalsForSession(id, scope.employeeId);
      // Match the chat before the inventory is paginated. Decision lookups
      // still require the original session and exact execution ID.
      return args.action === 'list_pending_approvals'
        ? [...entries].sort((a, b) => paused.compareRequestOrder(a, b))
        : entries;
    },
    approve: (entry, decisionActor, validate) =>
      management.approvePendingTool(entry.employeeId, entry.id, undefined, {
        decisionActor,
        validate,
        beforeDecision,
      }),
    reject: (entry, reason, decisionActor, validate) =>
      management.rejectPendingTool(entry.employeeId, entry.id, reason, {
        decisionActor,
        validate,
        beforeDecision,
      }),
  });
}
