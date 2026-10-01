import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import {
  resolveEmployeeDelegationAssignments,
  resolveEmployeePeerAssignments,
  type EmployeeFileTransferManifest,
} from '@aglit-ai/types/employee-task-delegation';
import { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from '../task/task-service';
import { getTaskDefinitionAgentId } from '../task/task-definition-contract';
import { getAgentSessionPath } from '../chat/session-path-resolver';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import { getDeviceId } from '../remote/remote-access-service';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { resolveExactEmployeeTransferRun } from './employee-file-transfer-run-binding';
import { isEmployeeTransferSessionAuthorized } from './employee-file-transfer-authorization';

export async function validateEmployeeTransferDestination(
  storage: FileStorageManager,
  manifest: EmployeeFileTransferManifest
): Promise<string> {
  const assignments = await getManagedWorkspaceDeviceAssignments(
    storage,
    manifest.delegation.workspaceId
  );
  const relationship = resolveEmployeeDelegationAssignments(manifest.delegation, assignments);
  const peer =
    manifest.direction === 'to_employee'
      ? resolveEmployeePeerAssignments(manifest.delegation, assignments)
      : null;
  const recipient =
    manifest.direction === 'to_manager'
      ? relationship?.manager
      : (relationship?.employee ?? peer?.recipient);
  const receivingDeviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  const sessionRoot = getAgentSessionPath(
    storage,
    manifest.targetAgentId,
    manifest.targetSessionId
  );
  const config = JSON.parse(
    await fs.readFile(path.join(sessionRoot, 'session-config.json'), 'utf8')
  );
  if (!isEmployeeTransferSessionAuthorized(manifest, recipient, receivingDeviceId, config))
    throw new Error('Receiving team/session ownership mismatch');
  // A manager inbox is intentionally unticketed. Its real session and current team
  // assignment authorize delivery, not a synthetic parent task or migration receipt.
  if (manifest.direction === 'to_employee') {
    const tasks = container.resolve(TaskService);
    const task = manifest.targetTaskId
      ? await tasks.getTaskForExecution(manifest.targetTaskId, manifest.delegation.workspaceId)
      : null;
    if (
      !task ||
      task.id !== manifest.delegation.employeeTaskId ||
      task.workspaceId !== manifest.delegation.workspaceId ||
      getTaskDefinitionAgentId(task) !== manifest.targetAgentId ||
      !resolveExactEmployeeTransferRun(
        await tasks.listTaskRuns(task.id),
        task.id,
        manifest.targetSessionId
      )
    )
      throw new Error('Receiving session does not belong to the authorized team task');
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
    throw new Error('Current session workspace required');
  const deviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, scope.workspaceId);
  const senders = assignments.filter(
    a => a.agentId === context.agentId && a.primaryLaptopDeviceId === deviceId
  );
  const recipients = assignments.filter(a => a.employeeId === args.employee_id);
  if (senders.length !== 1 || recipients.length !== 1)
    throw new Error('Employee assignment unavailable');
  const sender = senders[0],
    recipient = recipients[0];
  const toManager = sender.managerEmployeeId === recipient.employeeId;
  const fromManager = recipient.managerEmployeeId === sender.employeeId;
  const peers = Boolean(
    sender.managerEmployeeId &&
    sender.managerEmployeeId === recipient.managerEmployeeId &&
    sender.employeeId !== recipient.employeeId
  );
  if (!toManager && !fromManager && !peers)
    throw new Error('File transfers require the same assigned team');
  const sourceTask = fromManager
    ? null
    : toManager
      ? await tasks.getTaskForExecution(args.task_id, scope.workspaceId)
      : await tasks.resolveTaskBySessionId(context.sessionId);
  if (
    sourceTask &&
    (sourceTask.workspaceId !== scope.workspaceId ||
      getTaskDefinitionAgentId(sourceTask) !== context.agentId)
  )
    throw new Error('Sending task ownership mismatch');
  const sourceRun = sourceTask
    ? resolveExactEmployeeTransferRun(
        await tasks.listTaskRuns(sourceTask.id),
        sourceTask.id,
        context.sessionId
      )
    : null;
  if ((sourceTask && !sourceRun) || (!sourceTask && !fromManager))
    throw new Error('Sending employee session must belong to exactly one durable task run');
  if (toManager && sourceTask?.id !== args.task_id)
    throw new Error('Reports can transfer only from their current task');
  const requestId = createHash('sha256').update(context.id).digest('hex');
  // This signed transfer scope describes the current team endpoints. It does not
  // rewrite task delegation provenance or grant any task-control permission.
  const delegation = {
    version: 1 as const,
    requestId,
    managerEmployeeId: toManager
      ? recipient.employeeId
      : fromManager
        ? sender.employeeId
        : sender.managerEmployeeId!,
    employeeId: toManager ? sender.employeeId : recipient.employeeId,
    sourceDeviceId: toManager ? recipient.primaryLaptopDeviceId : sender.primaryLaptopDeviceId,
    targetDeviceId: toManager ? sender.primaryLaptopDeviceId : recipient.primaryLaptopDeviceId,
    workspaceId: scope.workspaceId,
    agentId: toManager ? sender.agentId : recipient.agentId,
    originSessionId: toManager ? args.target_session_id : context.sessionId,
    employeeTaskId: args.task_id,
  };
  if (!path.isAbsolute(args.source_path)) throw new Error('source_path must be absolute');
  const sourcePath = await fs.realpath(args.source_path);
  const sourceSessionRoot = await fs.realpath(
    getAgentSessionPath(storage, context.agentId, context.sessionId)
  );
  const relative = path.relative(sourceSessionRoot, sourcePath);
  const inSourceSession = Boolean(
    relative && !relative.startsWith('..') && !path.isAbsolute(relative)
  );
  // Team authentication governs delivery. All teammates may send an existing local
  // file; the session-relative path below is optional provenance, not a source gate.
  return {
    storage,
    sourcePath,
    displayName: recipient.employeeId,
    manifestScope: {
      version: 1 as const,
      delegation,
      direction: toManager ? ('to_manager' as const) : ('to_employee' as const),
      targetAgentId: recipient.agentId,
      ...(!toManager ? { targetTaskId: args.task_id } : {}),
      targetSessionId: args.target_session_id,
      sourceSessionId: context.sessionId,
      ...(sourceRun ? { sourceRunId: sourceRun.id } : {}),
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
