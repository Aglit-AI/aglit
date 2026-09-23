import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import type {
  EmployeeTaskDelegation,
  EmployeeFileTransferManifest,
} from '@aglit-ai/types/employee-task-delegation';
import { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from '../task/task-service';
import { getTaskDefinitionAgentId } from '../task/task-definition-contract';
import { getAgentSessionPath } from '../chat/session-path-resolver';
import {
  readEmployeeTaskReference,
  refreshEmployeeTaskReference,
} from '../devices/employee-task-dispatch';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import { getDeviceId } from '../remote/remote-access-service';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import {
  isAuthorizedManagerReturnDestination,
  sameEmployeeTransferRelationship,
} from './employee-file-transfer-authorization';
import { resolveExactEmployeeTransferRun } from './employee-file-transfer-run-binding';

export async function validateEmployeeTransferDestination(
  storage: FileStorageManager,
  manifest: EmployeeFileTransferManifest
): Promise<string> {
  const tasks = container.resolve(TaskService);
  const task = await tasks.getTaskForExecution(
    manifest.targetTaskId,
    manifest.delegation.workspaceId
  );
  const sessionTask = await tasks.resolveTaskBySessionId(manifest.targetSessionId);
  if (
    !task ||
    task.id !== manifest.targetTaskId ||
    task.workspaceId !== manifest.delegation.workspaceId ||
    (sessionTask && sessionTask.id !== task.id) ||
    getTaskDefinitionAgentId(task) !== manifest.targetAgentId
  ) {
    throw new Error('Receiving session does not belong to the authorized employee task');
  }
  if (manifest.direction === 'to_employee') {
    const metadata = task.sequence?.tool?.config?.metadata as Record<string, unknown> | undefined;
    if (
      task.id !== manifest.delegation.employeeTaskId ||
      !sameEmployeeTransferRelationship(
        metadata?.employeeTaskDelegation as EmployeeTaskDelegation,
        manifest.delegation
      )
    ) {
      throw new Error('Receiving employee task delegation mismatch');
    }
  } else {
    const reference = await readEmployeeTaskReference(
      storage,
      manifest.targetAgentId,
      manifest.delegation.employeeTaskId
    );
    const assignments = await getManagedWorkspaceDeviceAssignments(
      storage,
      manifest.delegation.workspaceId
    );
    const managers = assignments.filter(
      assignment => assignment.employeeId === manifest.delegation.managerEmployeeId
    );
    const receivingDeviceId =
      process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
      process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
      getDeviceId();
    if (
      managers.length !== 1 ||
      !isAuthorizedManagerReturnDestination({
        manifest,
        parentTaskId: task.id,
        sessionTaskId: sessionTask?.id,
        referenceParentTaskId: reference.parentTaskId,
        referenceDelegation: reference.delegation,
        managerEmployeeId: managers[0].employeeId,
        managerAgentId: managers[0].agentId,
        managerDeviceId: managers[0].primaryLaptopDeviceId,
        receivingDeviceId,
        managerContinuation: reference.managerContinuation,
      })
    )
      throw new Error('Receiving manager relationship mismatch');
  }
  const sessionRoot = getAgentSessionPath(
    storage,
    manifest.targetAgentId,
    manifest.targetSessionId
  );
  const config = JSON.parse(
    await fs.readFile(path.join(sessionRoot, 'session-config.json'), 'utf8')
  );
  if (
    config.agentId !== manifest.targetAgentId ||
    config.workspaceId !== manifest.delegation.workspaceId
  ) {
    throw new Error('Receiving session metadata mismatch');
  }
  return sessionRoot;
}

export async function resolveEmployeeTransferSource(
  args: Record<string, unknown>,
  context: ToolExecutionContext
) {
  if (
    !context.agentId ||
    !context.sessionId ||
    !context.id ||
    typeof args.employee_id !== 'string' ||
    typeof args.task_id !== 'string' ||
    typeof args.target_session_id !== 'string' ||
    typeof args.source_path !== 'string'
  )
    throw new Error('Explicit employee task/session scope required');
  const storage = container.resolve(FileStorageManager);
  const tasks = container.resolve(TaskService);
  const scope = await resolveWorkspaceScope(storage, {}, context);
  if (scope.workspaceIdSource !== 'session' || !scope.workspaceId)
    throw new Error('Current task workspace required');
  const deviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, scope.workspaceId);
  const current = assignments.filter(
    a => a.agentId === context.agentId && a.primaryLaptopDeviceId === deviceId
  );
  const recipients = assignments.filter(a => a.employeeId === args.employee_id);
  if (current.length !== 1 || recipients.length !== 1)
    throw new Error('Employee assignment unavailable');
  const sender = current[0],
    recipient = recipients[0];
  const sourceTask = await tasks.resolveTaskBySessionId(context.sessionId);
  if (
    !sourceTask ||
    sourceTask.workspaceId !== scope.workspaceId ||
    getTaskDefinitionAgentId(sourceTask) !== context.agentId
  ) {
    throw new Error('Sending session must belong to the current employee task');
  }
  const sourceRun = resolveExactEmployeeTransferRun(
    await tasks.listTaskRuns(sourceTask.id),
    sourceTask.id,
    context.sessionId
  );
  if (!sourceRun) throw new Error('Sending session must belong to exactly one durable task run');
  let delegation: EmployeeTaskDelegation;
  let targetTaskId: string;
  let direction: 'to_employee' | 'to_manager';
  if (recipient.managerEmployeeId === sender.employeeId) {
    const reference = await refreshEmployeeTaskReference(recipient.employeeId, args.task_id, {
      ...context,
      id: `${context.id}-transfer-status`,
    });
    delegation = reference.delegation;
    if (
      reference.parentTaskId !== sourceTask.id ||
      delegation.originSessionId !== context.sessionId
    )
      throw new Error('Source manager task relationship mismatch');
    targetTaskId = delegation.employeeTaskId;
    direction = 'to_employee';
  } else if (sender.managerEmployeeId === recipient.employeeId) {
    if (sourceTask.id !== args.task_id)
      throw new Error('Reports may only return artifacts from their delegated task');
    const metadata = sourceTask.sequence?.tool?.config?.metadata as
      | Record<string, unknown>
      | undefined;
    delegation = metadata?.employeeTaskDelegation as EmployeeTaskDelegation;
    if (!delegation || typeof metadata?.originParentTaskId !== 'string')
      throw new Error('Persisted employee delegation required');
    targetTaskId = metadata.originParentTaskId;
    direction = 'to_manager';
  } else throw new Error('Only the direct manager/report relationship may transfer task files');
  const manager = direction === 'to_employee' ? sender : recipient;
  const report = direction === 'to_employee' ? recipient : sender;
  if (
    delegation.managerEmployeeId !== manager.employeeId ||
    delegation.employeeId !== report.employeeId ||
    delegation.sourceDeviceId !== manager.primaryLaptopDeviceId ||
    delegation.targetDeviceId !== report.primaryLaptopDeviceId ||
    delegation.agentId !== report.agentId ||
    delegation.workspaceId !== scope.workspaceId ||
    delegation.employeeTaskId !== args.task_id
  ) {
    throw new Error('Persisted task no longer matches the employee relationship');
  }
  if (!path.isAbsolute(args.source_path)) throw new Error('source_path must be absolute');
  const sourcePath = await fs.realpath(args.source_path);
  const sourceSessionRoot = await fs.realpath(
    getAgentSessionPath(storage, context.agentId, context.sessionId)
  );
  const relative = path.relative(sourceSessionRoot, sourcePath);
  const inSourceSession = relative && !relative.startsWith('..') && !path.isAbsolute(relative);
  if (direction === 'to_manager' && !inSourceSession)
    throw new Error('Reports can return only artifacts inside their own delegated session');
  return {
    storage,
    sourcePath,
    displayName: recipient.employeeId,
    manifestScope: {
      version: 1 as const,
      delegation: {
        ...delegation,
        requestId: createHash('sha256').update(context.id).digest('hex'),
      },
      direction,
      targetAgentId: recipient.agentId,
      targetTaskId,
      targetSessionId: args.target_session_id,
      sourceSessionId: context.sessionId,
      sourceRunId: sourceRun.id,
      ...(inSourceSession ? { sourceAssetPath: relative.split(path.sep).join('/') } : {}),
    },
  };
}

/** Consolidated middleware calls before claims/body forwarding; creates no target resources. */
export async function authorizeEmployeeFileTransfer(
  storage: FileStorageManager,
  manifest: EmployeeFileTransferManifest
): Promise<void> {
  await validateEmployeeTransferDestination(storage, manifest);
}
