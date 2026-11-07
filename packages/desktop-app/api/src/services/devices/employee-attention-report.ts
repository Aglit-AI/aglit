import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import { randomUUID, createHash, createPublicKey } from 'node:crypto';
import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import type { P1TaskGetRunOutput } from '@aglit-ai/types';
import type { EmployeeDeviceAssignment } from '@aglit-ai/types/device-registration';
import {
  parseEmployeeTaskDelegation,
  type EmployeeAttentionReportRequest,
} from '@aglit-ai/types/employee-task-delegation';
import {
  readManagedDeviceIdentity,
  signedManagedDeviceRequest,
} from '@aglit-ai/crypto/managed-device-request';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from '../task/task-service';
import { getTaskDefinitionEmployeeId } from '../task/task-definition-contract';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { employeeReportContext } from '../chat/employee-report-context';
import { appendSessionTimelineEntry, readRecentSessionTimelineEntriesAsync } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { ToolsProviderService } from '../tool/tools-provider-service';
import {
  getManagedWorkspaceAgent,
  getManagedWorkspaceDeviceAssignments,
} from '../workspace/workspace-service';
import { resolveExactEmployeeTransferRun } from '../asset/employee-file-transfer-run-binding';
import {
  assertEmployeeTaskBinding,
  assertEmployeeManagerTaskBinding,
} from './employee-task-binding';
import { executeEmployeeTaskOperation } from './employee-task-dispatch';

/** Bounded private metadata read; neither stat nor a filename grants authority. */
export async function readAttentionReceipt(file: string): Promise<unknown> {
  const maximum = 65536;
  const before = await fs.lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > maximum)
    throw new Error('Original attention receipt unavailable');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const bytes = Buffer.alloc(maximum + 1);
    let count = 0;
    while (count < bytes.length) {
      const next = await handle.read(bytes, count, bytes.length - count, null);
      if (!next.bytesRead) break;
      count += next.bytesRead;
    }
    const after = await handle.stat();
    if (count > maximum || count !== before.size || after.size !== before.size ||
        after.ino !== before.ino || after.dev !== before.dev || after.mtimeMs !== before.mtimeMs)
      throw new Error('Original attention receipt changed');
    return JSON.parse(bytes.subarray(0, count).toString('utf8'));
  } finally { await handle.close(); }
}

/** A pending provider or native approval never becomes an error report. */
export function attentionReportMatchesRun(
  report: EmployeeAttentionReportRequest['report'],
  outcome: P1TaskGetRunOutput,
  taskId: string,
  employeeId: string
): boolean {
  if (
    outcome.taskId !== taskId ||
    outcome.run?.taskId !== taskId ||
    outcome.run.id !== report.runId ||
    outcome.run.chatSessionId !== report.sessionId ||
    outcome.employeeId !== employeeId ||
    outcome.activity?.status !== 'available' ||
    outcome.activity.session_id !== report.sessionId
  )
    return false;
  const blocker = outcome.activity.blocker?.kind;
  if (report.status === 'needs_input') return blocker === 'input';
  if (report.status === 'blocked') return blocker === 'execution';
  return (
    outcome.run.status === 'failed' &&
    !outcome.activity.provider_owner_present &&
    blocker !== 'approval'
  );
}

/** Called only after consolidated worker/signature/relationship/destination admission. */
export async function admitEmployeeAttentionReport(
  storage: FileStorageManager,
  request: EmployeeAttentionReportRequest,
  manager: EmployeeDeviceAssignment
) {
  const scope = request.delegation;
  if (!manager.primaryLaptopDeviceId || !manager.primaryLaptopPublicKey ||
      manager.primaryLaptopDeviceId !== scope.sourceDeviceId)
    throw new Error('Attention manager task computer unavailable');
  const teamId = (await resolveWorkspaceScope(storage, {})).workspaceId;
  if (!teamId) throw new Error('Attention installed team unavailable');
  await assertEmployeeManagerTaskBinding(storage, manager.employeeId, scope);
  const sessionPath = getAgentSessionPath(storage, manager.employeeId, scope.originSessionId);
  const config = JSON.parse(
    await fs.readFile(path.join(sessionPath, 'session-config.json'), 'utf8')
  );
  if (
    config.employeeId !== manager.employeeId ||
    (config.sessionId !== undefined && config.sessionId !== scope.originSessionId)
  )
    throw new Error('Attention manager session scope mismatch');
  const context = {
    id: scope.requestId,
    employeeId: manager.employeeId,
    sessionId: scope.originSessionId,
  };
  const employee = await getManagedWorkspaceAgent(storage, teamId, scope.employeeId);
  const reportContext = employeeReportContext(context, {
    wake: true,
    author: { kind: 'agent', id: scope.employeeId, displayName: employee?.name || scope.employeeId },
    report: {
      taskId: scope.employeeTaskId,
      sourceSessionId: request.report.sessionId,
      status: request.report.status,
    },
  });
  const clientMessageId = `employee-attention-${scope.requestId}`;
  return {
    recover: async () => {
      const entries = await readRecentSessionTimelineEntriesAsync(sessionPath, { limit: 256 });
      if (!entries.some(entry => entry.metadata?.clientMessageId === clientMessageId)) return null;
      return {
        content: [{ type: 'text' as const, text: 'The original attention message is already retained on the manager conversation; no new dispatch occurred.' }],
        _meta: { attentionMessageId: clientMessageId, originalMessageRetained: true },
      };
    },
    deliver: async () => {
  const result = await executeEmployeeTaskOperation(
    {
      action: 'get_run',
      taskId: scope.employeeTaskId,
      runId: request.report.runId,
      employee_id: scope.employeeId,
    },
    context
  );
  const outcome = result._meta?.result as P1TaskGetRunOutput | undefined;
  if (
    result.isError ||
    !outcome ||
    !attentionReportMatchesRun(request.report, outcome, scope.employeeTaskId, scope.employeeId)
  )
    throw new Error('Attention employee task/run state mismatch');

      const delivered = await container.resolve(ToolsProviderService).executeTool(
        'p1_chat',
        {
          action: 'send_message',
          employee_id: manager.employeeId,
          session_id: scope.originSessionId,
          client_message_id: clientMessageId,
          completion_mode: 'queued',
          focus: false,
          message: `Task ${scope.canonicalTicketId || scope.employeeTaskId} requires attention (${request.report.status}).\n\n${request.report.summary}${request.report.imageUrl ? `\n\nProof: ${request.report.imageUrl}` : ''}\n\nThe IC remains the task actor. Native tool approvals must be resolved on the original IC execution.`,
          x_aglit_ai_tool_reason: 'Deliver task attention',
        },
        reportContext
      );
      if (delivered.isError) throw new Error('Attention manager delivery failed');
      return delivered;
    },
  };
}

/** Assigned IC actionable requests reach only their persisted manager, never a user fallback. */
export async function sendEmployeeAttentionReport(
  employeeId: string,
  sessionId: string,
  summary: string,
  imageUrl?: string,
  status: EmployeeAttentionReportRequest['report']['status'] = 'needs_input',
  sourceEventId?: string
): Promise<boolean> {
  const storage = container.resolve(FileStorageManager);
  const tasks = container.resolve(TaskService);
  const task = await tasks.resolveTaskBySessionId(sessionId);
  if (!task || task.delegatedExecution?.role !== 'employee') return false;
  const metadata = task.sequence?.tool?.config?.metadata as Record<string, unknown> | undefined;
  const scope = parseEmployeeTaskDelegation(metadata?.employeeTaskDelegation);
  const teamId = (await resolveWorkspaceScope(storage, {})).workspaceId;
  if (!teamId) throw new Error('Attention installed team unavailable');
  assertEmployeeTaskBinding(task, scope, 'get_run');
  const run = resolveExactEmployeeTransferRun(
    await tasks.listTaskRuns(task.id),
    task.id,
    sessionId
  );
  if (
    !run ||
    getTaskDefinitionEmployeeId(task) !== employeeId ||
    scope.employeeId !== employeeId
  )
    throw new Error('Attention source task/run scope mismatch');
  const sessionPath = getAgentSessionPath(storage, employeeId, sessionId);
  const config = JSON.parse(
    await fs.readFile(path.join(sessionPath, 'session-config.json'), 'utf8')
  );
  if (
    config.employeeId !== employeeId ||
    (config.sessionId !== undefined && config.sessionId !== sessionId)
  )
    throw new Error('Attention source session scope mismatch');
  try {
    const deviceId =
      process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
      process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
      getLocalSessionDeviceId();
    const assignments = await getManagedWorkspaceDeviceAssignments(storage, teamId);
    const employee = assignments.find(entry => entry.employeeId === scope.employeeId);
    const manager = assignments.find(entry => entry.employeeId === scope.managerEmployeeId);
    if (
      !deviceId ||
      !employee?.primaryLaptopDeviceId || !employee.primaryLaptopPublicKey ||
      !manager?.primaryLaptopDeviceId || !manager.primaryLaptopPublicKey ||
      employee.managerEmployeeId !== manager.employeeId ||
      employee.employeeId !== employeeId ||
      employee.primaryLaptopDeviceId !== deviceId ||
      scope.targetDeviceId !== deviceId ||
      scope.sourceDeviceId !== manager.primaryLaptopDeviceId
    )
      throw new Error('Attention assigned manager mismatch');
    const identity = readManagedDeviceIdentity(storage.userDataPath, deviceId);
    const selfKey = createPublicKey(identity.privateKey).export({ format: 'der', type: 'spki' });
    const enrolledKey = createPublicKey(employee.primaryLaptopPublicKey).export({ format: 'der', type: 'spki' });
    if (!selfKey.equals(enrolledKey) || createPublicKey(manager.primaryLaptopPublicKey).asymmetricKeyType !== 'rsa')
      throw new Error('Attention enrolled key relationship unavailable');
  const report = { runId: run.id, sessionId, status, summary, ...(imageUrl ? { imageUrl } : {}) };
  // An original native interaction/execution owns the report. Retries reuse its
  // immutable identity; fallback binds the exact durable run and report bytes.
  const eventKey = createHash('sha256').update(JSON.stringify([
    task.id, run.id, sessionId, sourceEventId ? ['execution', sourceEventId] : ['run-report', report],
  ])).digest('hex');
  const outboxPath = path.join(sessionPath, `employee-attention-${eventKey}.json`);
  const { parseEmployeeAttentionReportRequest } = await import('@aglit-ai/types/employee-task-delegation');
  let request = parseEmployeeAttentionReportRequest({
    method: 'employee/attention', delegation: { ...scope, requestId: randomUUID() }, report,
  });
  const encodedRequest = JSON.stringify(request);
  if (Buffer.byteLength(encodedRequest) > 65536) throw new Error('Attention request exceeds retention bound');
  try {
    await fs.writeFile(outboxPath, encodedRequest, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const original = parseEmployeeAttentionReportRequest(await readAttentionReceipt(outboxPath));
    const { requestId: _originalId, ...originalScope } = original.delegation;
    const { requestId: _currentId, ...currentScope } = scope;
    if (JSON.stringify(original.report) !== JSON.stringify(report) ||
        JSON.stringify(originalScope) !== JSON.stringify(currentScope))
      throw new Error('Original attention identity changed');
    request = original;
  }

    const payload = await signedManagedDeviceRequest({
      baseUrl: getPublicApiBaseUrl(),
      path: `/remote-access/api/agents/${encodeURIComponent(manager.employeeId)}/tools/execute`,
      method: 'POST',
      deviceId: identity.deviceId,
      privateKey: identity.privateKey,
      targetPublicKey: manager.primaryLaptopPublicKey,
      targetDeviceId: manager.primaryLaptopDeviceId,
      timeoutMs: 45000,
      body: { ...request },
    });
    if (!payload || (payload as { error?: unknown }).error)
      throw new Error('Attention liaison delivery rejected');
    return true;
  } catch (error) {
    // This observed failure lives on the already-authorized IC execution. It does not
    // create a user/manager message, impersonate the manager, or resolve native input.
    appendSessionTimelineEntry(sessionPath, {
      id: randomUUID(),
      role: 'system',
      timestamp: new Date().toISOString(),
      content:
        'Assigned-manager attention delivery failed. The original input/blocker remains unresolved; recover the liaison transport and retry delivery.',
      metadata: {
        employeeAttentionDelivery: {
          status: 'failed',
          taskId: task.id,
          runId: run.id,
          sessionId,
          employeeId,
          managerEmployeeId: scope.managerEmployeeId,
          originSessionId: scope.originSessionId,
          attentionStatus: status,
          summary,
          ...(imageUrl ? { imageUrl } : {}),
        },
      },
    });
    throw error;
  }
}
