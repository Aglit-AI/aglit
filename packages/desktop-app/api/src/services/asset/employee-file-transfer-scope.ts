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
import { getTaskDefinitionEmployeeId } from '../task/task-definition-contract';
import { getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import { RemoteAccessService } from '../remote/remote-access-service';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { resolveExactEmployeeTransferRun } from './employee-file-transfer-run-binding';
import { isEmployeeTransferSessionAuthorized } from './employee-file-transfer-authorization';

export async function validateEmployeeTransferDestination(
  storage: FileStorageManager,
  manifest: EmployeeFileTransferManifest
): Promise<string> {
  const configuredTeam = await resolveWorkspaceScope(storage, {});
  if (!configuredTeam.workspaceId) throw new Error('Receiving team is not configured');
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, configuredTeam.workspaceId);
  const relationship = resolveEmployeeDelegationAssignments(manifest.delegation, assignments);
  const peer =
    manifest.direction === 'to_employee'
      ? resolveEmployeePeerAssignments(manifest.delegation, assignments)
      : null;
  const recipient =
    manifest.direction === 'to_manager'
      ? relationship?.manager
      : (relationship?.employee ?? peer?.recipient);
  const receivingDeviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const sessionRoot = getAgentSessionPath(
    storage,
    manifest.targetEmployeeId,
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
      ? await tasks.getTaskForExecution(manifest.targetTaskId)
      : null;
    if (
      !task ||
      task.id !== manifest.delegation.employeeTaskId ||
      getTaskDefinitionEmployeeId(task) !== manifest.targetEmployeeId ||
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
    !context.employeeId ||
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
  if (scope.workspaceIdSource !== 'device' || !scope.workspaceId)
    throw new Error('Current session workspace required');
  const deviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, scope.workspaceId);
  const senders = assignments.filter(
    a => a.employeeId === context.employeeId && a.primaryLaptopDeviceId === deviceId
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
    getTaskDefinitionEmployeeId(sourceTask) !== context.employeeId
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

    sourceDeviceId: toManager ? recipient.primaryLaptopDeviceId : sender.primaryLaptopDeviceId,
    targetDeviceId: toManager ? sender.primaryLaptopDeviceId : recipient.primaryLaptopDeviceId,
    workspaceId: scope.workspaceId,
    employeeId: toManager ? sender.employeeId : recipient.employeeId,
    originSessionId: toManager ? args.target_session_id : context.sessionId,
    employeeTaskId: args.task_id,
  };
  if (!path.isAbsolute(args.source_path)) throw new Error('source_path must be absolute');
  const sourcePath = await fs.realpath(args.source_path);
  const sourceSessionRoot = await fs.realpath(
    getAgentSessionPath(storage, context.employeeId, context.sessionId)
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
    targetPublicKey: recipient.primaryLaptopPublicKey,
    manifestScope: {
      version: 1 as const,
      delegation,
      direction: toManager ? ('to_manager' as const) : ('to_employee' as const),
      targetEmployeeId: recipient.employeeId,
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
