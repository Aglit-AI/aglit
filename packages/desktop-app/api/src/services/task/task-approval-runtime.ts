import { container } from 'tsyringe';
import { areAgentPeerApprovalsEnabled } from './agent-peer-approval-feature-flag';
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
import { assertEmployeeTaskBinding } from '../devices/employee-task-binding';
import { resolveEmployeeActor } from '../devices/employee-directory';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import {
  resolveEmployeeDelegationAssignments,
  isEmployeeDelegationId,
} from '@aglit-ai/types/employee-task-delegation';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import { sanitizeToolResponseForStorage } from '@aglit-ai/runtime-api/node/conversations/sanitize-tool-response';
import {
  executeTaskApprovalAction,
  managerApprovalDenial,
  type ApprovalScope,
} from './task-approval-oversight';

/** Receives only backend-installed execution context, never caller role/identity fields. */
export async function handleTaskApprovalAction(
  args: Record<string, unknown>,
  context: ToolExecutionContext | undefined,
  tasks: TaskService
) {
  const validation = validateGeneratedToolInput('p1_task', args);
  if (!validation.ok) throw new Error('Invalid scoped approval input.');
  if (
    !context?.id ||
    !isEmployeeDelegationId(context.employeeId) ||
    (!context.employeeTaskDelegation && !isEmployeeDelegationId(context.sessionId))
  )
    throw new Error('An authenticated originating agent session is required.');
  const storage = container.resolve(FileStorageManager);
  const paused = container.resolve(PausedToolService);
  const management = container.resolve(EmployeeManagementService);
  const deviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const delegation = context.employeeTaskDelegation;
  const authorize = async (taskId: string): Promise<ApprovalScope> => {
    if (!isEmployeeDelegationId(taskId)) throw new Error('Invalid task identifier.');
    const task = delegation
      ? await tasks.getDelegatedTaskForExecution(taskId)
      : await tasks.getTaskForExecution(taskId);
    if (!task) throw new Error('An exact locally owned task is required.');
    const workspace = await resolveWorkspaceScope(storage, {}, context);
    if (workspace.workspaceIdSource !== 'device' || !workspace.workspaceId)
      throw new Error('Authenticated configured team membership is required.');
    const assignments = await getManagedWorkspaceDeviceAssignments(storage, workspace.workspaceId);
    const employeeId = getTaskDefinitionEmployeeId(task);
    if (!employeeId) throw new Error('The task has no persisted agent owner.');
    if (delegation) {
      assertEmployeeTaskBinding(task, delegation, String(args.action));
      const relationship = resolveEmployeeDelegationAssignments(delegation, assignments);
      const peerApprovalsEnabled = areAgentPeerApprovalsEnabled();
      if (
        !relationship ||
        relationship.manager.employeeId !== delegation.managerEmployeeId ||
        (!peerApprovalsEnabled &&
          relationship.employee.managerEmployeeId !== relationship.manager.employeeId) ||
        relationship.manager.employeeId === relationship.employee.employeeId ||
        delegation.sourceDeviceId === delegation.targetDeviceId ||
        delegation.targetDeviceId !== deviceId ||
        delegation.employeeId !== employeeId ||
        (delegation.requestedByEmail && task.requestedByEmail !== delegation.requestedByEmail)
      )
        throw new Error('Authenticated approver/task/requester ownership mismatch.');
      return {
        task,
        employeeId,
        deviceId,

        delegation,
        peerApprovalsEnabled,
      };
    }
    const actor = resolveEmployeeActor(assignments, context.employeeId!, deviceId);
    if (
      workspace.workspaceIdSource !== 'device' ||
      !actor ||
      actor.employeeId !== employeeId ||
      context.employeeId !== employeeId ||
      task.delegatedExecution?.role === 'manager'
    )
      throw new Error('Only the assigned local task owner can inspect these approvals.');
    return { task, employeeId, deviceId };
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
      return paused.rehydratePendingApprovalsForSession(id, scope.employeeId);
    },
    sanitize: sanitizeToolResponseForStorage,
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
