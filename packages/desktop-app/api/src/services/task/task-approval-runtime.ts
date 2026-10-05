import { container } from 'tsyringe';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { validateGeneratedToolInput } from '../tool/tool-input-schema-validation';
import { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from './task-service';
import { PausedToolService } from '../agent/paused-tool-service';
import { AgentManagementService } from '../agent/agent-management-service';
import { readSessionConfig } from '../chat/chat-history-service';
import { wasSessionUserCancelled } from '../chat/chat-orchestrator-service';
import { readSessionTerminalReason } from '../chat/session-lifecycle-state-service';
import { getDeviceId } from '../remote/remote-access-service';
import { getTaskDefinitionAgentId } from './task-definition-contract';
import { assertEmployeeTaskBinding } from '../devices/employee-task-binding';
import { resolveEmployeeActor } from '../devices/employee-directory';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import {
  resolveEmployeeDelegationAssignments,
  isEmployeeDelegationId,
} from '@aglit-ai/types/employee-task-delegation';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import { sanitizeToolResponseForStorage } from '../../utils/sanitize-tool-response';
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
    !isEmployeeDelegationId(context.agentId) ||
    (!context.employeeTaskDelegation && !isEmployeeDelegationId(context.sessionId))
  )
    throw new Error('An authenticated originating agent session is required.');
  const storage = container.resolve(FileStorageManager);
  const paused = container.resolve(PausedToolService);
  const management = container.resolve(AgentManagementService);
  const deviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  const delegation = context.employeeTaskDelegation;
  const authorize = async (taskId: string): Promise<ApprovalScope> => {
    if (!isEmployeeDelegationId(taskId)) throw new Error('Invalid task identifier.');
    const task = delegation
      ? await tasks.getDelegatedTaskForExecution(taskId)
      : await tasks.getTaskForExecution(taskId);
    if (!task?.workspaceId) throw new Error('An exact workspace-owned task is required.');
    const assignments = await getManagedWorkspaceDeviceAssignments(storage, task.workspaceId);
    const agentId = getTaskDefinitionAgentId(task);
    if (!agentId) throw new Error('The task has no persisted agent owner.');
    if (delegation) {
      assertEmployeeTaskBinding(task, delegation, String(args.action));
      const relationship = resolveEmployeeDelegationAssignments(delegation, assignments);
      if (
        !relationship ||
        delegation.workspaceId !== task.workspaceId ||
        delegation.targetDeviceId !== deviceId ||
        delegation.agentId !== agentId ||
        (delegation.requestedByEmail && task.requestedByEmail !== delegation.requestedByEmail)
      )
        throw new Error('Authenticated manager/task/requester ownership mismatch.');
      return {
        task,
        workspaceId: task.workspaceId,
        agentId,
        deviceId,
        employeeId: relationship.employee.employeeId,
        delegation,
      };
    }
    const workspace = await resolveWorkspaceScope(storage, {}, context);
    const actor = resolveEmployeeActor(assignments, context.agentId!, deviceId);
    if (
      workspace.workspaceIdSource !== 'session' ||
      workspace.workspaceId !== task.workspaceId ||
      !actor ||
      actor.agentId !== agentId ||
      context.agentId !== agentId ||
      task.delegatedExecution?.role === 'manager'
    )
      throw new Error('Only the assigned local task owner can inspect these approvals.');
    return { task, workspaceId: task.workspaceId, agentId, deviceId, employeeId: actor.employeeId };
  };
  const sessions = async (scope: ApprovalScope, requested?: string) => {
    const runs = await tasks.listTaskRuns(scope.task.id);
    // Bound inventory to the newest persisted run unless an exact historical session
    // was requested. Never scan every historical task chat during standup.
    const selected = requested ? runs.find(run => run.chatSessionId === requested) : runs[0];
    const selectedId = selected?.chatSessionId;
    const ids =
      typeof selectedId === 'string' && isEmployeeDelegationId(selectedId) ? [selectedId] : [];
    if (requested && !ids.includes(requested))
      throw new Error('Session is not bound to this authorized task run.');
    const result = [];
    for (const id of requested ? [requested] : ids) {
      const sessionPath = storage.getFullFilePath(['agents', scope.agentId, 'sessions', id]);
      const config = readSessionConfig(sessionPath);
      if (
        !config ||
        config.taskId !== scope.task.id ||
        config.workspaceId !== scope.workspaceId ||
        config.deviceId !== scope.deviceId
      )
        throw new Error('Task/run/session workspace or device binding mismatch.');
      const terminal = readSessionTerminalReason(id, scope.agentId, sessionPath);
      result.push({
        id,
        held: wasSessionUserCancelled(id) || terminal === 'stopped' || terminal === 'cancelled',
      });
    }
    return result;
  };
  const beforeDecision = async (
    entry: import('../agent/paused-tool-service').PendingApprovalEntry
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
    pending: async id => {
      await paused.ensureStorageLoaded();
      return paused.rehydratePendingApprovalsForSession(id);
    },
    sanitize: sanitizeToolResponseForStorage,
    approve: (entry, decisionActor, validate) =>
      management.approvePendingTool(entry.agentId, entry.id, undefined, undefined, {
        decisionActor,
        validate,
        beforeDecision,
      }),
    reject: (entry, reason, decisionActor, validate) =>
      management.rejectPendingTool(entry.agentId, entry.id, reason, {
        decisionActor,
        validate,
        beforeDecision,
      }),
  });
}
