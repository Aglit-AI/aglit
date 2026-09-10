import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import type { CallToolResult, Task } from '@aglit-ai/types';
import {
  parseEmployeeTaskDelegation,
  type EmployeeTaskDelegation,
} from '@aglit-ai/types/employee-task-delegation';
import {
  readManagedDeviceIdentity,
  signedManagedDeviceRequest,
} from '@aglit-ai/crypto/managed-device-request';
import { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from '../task/task-service';
import {
  DurableTaskRuntimeStore,
  type DurableTaskRunState,
} from '../task/durable-task-runtime-store';
import {
  getManagedWorkspaceDeviceAssignments,
  getManagedWorkspaceAgent,
} from '../workspace/workspace-service';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { employeeReportContext } from '../chat/employee-report-context';
import {
  assertEmployeeManagerTaskBinding,
  assertEmployeeTaskBinding,
} from './employee-task-binding';
import { saveEmployeeTaskReference } from './employee-task-dispatch';
import { ensureCanonicalManagerTask } from './canonical-employee-task';
import { resolveEmployeeHandoffState } from './employee-task-handoff-state';

type ReportStatus = 'progress' | 'needs_input' | 'completed';
type EmployeeReport = {
  delegation: EmployeeTaskDelegation;
  arguments: {
    action: 'report_progress';
    task_id: string;
    report_id: string;
    status: ReportStatus;
    message: string;
    source_session_id: string;
    run_id?: string;
    execution_status?: DurableTaskRunState;
    estimated_duration_minutes?: number;
  };
};

export function getEmployeeTaskDelegation(task: Task): EmployeeTaskDelegation | null {
  const binding = (task.sequence as any)?.tool?.config?.metadata?.employeeTaskDelegation;
  return binding ? parseEmployeeTaskDelegation(binding) : null;
}

async function sendReport(report: EmployeeReport, storage: FileStorageManager): Promise<void> {
  const assignments = await getManagedWorkspaceDeviceAssignments(
    storage,
    report.delegation.workspaceId
  );
  const manager = assignments.find(
    entry => entry.employeeId === report.delegation.managerEmployeeId
  );
  const employee = assignments.find(
    entry =>
      entry.employeeId === report.delegation.employeeId &&
      entry.managerEmployeeId === manager?.employeeId
  );
  if (
    !manager ||
    !employee ||
    manager.primaryLaptopDeviceId !== report.delegation.sourceDeviceId ||
    employee.primaryLaptopDeviceId !== report.delegation.targetDeviceId ||
    employee.agentId !== report.delegation.agentId
  ) {
    throw new Error('Employee reporting relationship changed');
  }
  const identity = readManagedDeviceIdentity(storage.userDataPath, employee.primaryLaptopDeviceId);
  const response = await signedManagedDeviceRequest({
    baseUrl: getPublicApiBaseUrl(),
    path: `/remote-access/api/agents/${encodeURIComponent(manager.agentId)}/tools/execute`,
    method: 'POST',
    deviceId: identity.deviceId,
    privateKey: identity.privateKey,
    body: {
      method: 'tools/call',
      params: { name: 'p1_task', arguments: report.arguments },
      delegation: { ...report.delegation, requestId: randomUUID() },
    },
    timeoutMs: 45000,
  });
  const result = response.result as CallToolResult | undefined;
  if (
    response.error ||
    !result ||
    result.isError ||
    (result._meta?.result as { delivered?: boolean } | undefined)?.delivered !== true
  ) {
    throw new Error('Manager has not acknowledged the employee report');
  }
}

/** Completion/blocker hooks persist an outbox before attempting delivery. */
export async function reportEmployeeTaskProgress(
  task: Task,
  status: ReportStatus,
  message: string,
  options: { sourceSessionId?: string; estimatedDurationMinutes?: number } = {}
): Promise<{ delegated: boolean; delivered: boolean; queued_for_retry?: boolean }> {
  const delegation = getEmployeeTaskDelegation(task);
  if (!delegation) return { delegated: false, delivered: false };
  assertEmployeeTaskBinding(task, delegation, 'get');
  if (!message.trim() || message.length > 20000)
    throw new Error('Employee reports require a concise nonempty message');
  const storage = container.resolve(FileStorageManager);
  const runs = await container.resolve(TaskService).listTaskRuns(task.id);
  const run = runs.find(
    entry =>
      entry.chatSessionId &&
      (!options.sourceSessionId || entry.chatSessionId === options.sourceSessionId)
  );
  if (typeof run?.chatSessionId !== 'string' || !run.chatSessionId)
    throw new Error('Employee reports require an existing task run session');
  const durableRun = await container.resolve(DurableTaskRuntimeStore).get(run.id);
  const reportId = createHash('sha256')
    .update(
      JSON.stringify([
        task.id,
        run.id,
        run.chatSessionId,
        status,
        message,
        options.estimatedDurationMinutes ?? null,
      ])
    )
    .digest('hex');
  const report: EmployeeReport = {
    delegation,
    arguments: {
      action: 'report_progress',
      task_id: task.id,
      report_id: reportId,
      status,
      message,
      source_session_id: run.chatSessionId,
      run_id: run.id,
      ...(durableRun ? { execution_status: durableRun.state } : {}),
      ...(options.estimatedDurationMinutes !== undefined
        ? { estimated_duration_minutes: options.estimatedDurationMinutes }
        : {}),
    },
  };
  const directory = path.join(storage.userDataPath, 'employee-task-delegation', 'report-outbox');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const filename = path.join(directory, `${reportId}.json`);
  const temporary = `${filename}.${randomUUID()}.pending`;
  let newlyQueued = false;
  try {
    await fs.writeFile(temporary, JSON.stringify(report), { flag: 'wx', mode: 0o600 });
    // A repeated hook must not replace a pending report or reset its retry position.
    try {
      await fs.link(temporary, filename);
      newlyQueued = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  } finally {
    await fs.unlink(temporary).catch(() => undefined);
  }
  // Persist before returning; network latency must not hold tool finalization open.
  // Fresh reports get a prompt first attempt; existing maintenance owns retries.
  if (newlyQueued && freshReports.size < MAX_FRESH_REPORTS) freshReports.add(filename);
  void flushEmployeeTaskProgressReports().catch(error =>
    console.warn(
      '[EmployeeTaskProgress] Delivery remains queued:',
      error instanceof Error ? error.message : 'delivery failed'
    )
  );
  return { delegated: true, delivered: false, queued_for_retry: true };
}

const MAX_FRESH_REPORTS = 256;
const freshReports = new Set<string>();
let flushing: Promise<void> | null = null;
/** Call from existing task maintenance; no independent timer or provider is created. */
export function flushEmployeeTaskProgressReports(): Promise<void> {
  if (flushing) return flushing;
  flushing = flushProgressReports().then(
    () => {
      flushing = null;
      // A persistence continuation can enqueue after the drain's final await.
      // Hand that arrival to the same serial worker rather than losing its wakeup.
      if (freshReports.size) return flushEmployeeTaskProgressReports();
    },
    error => {
      flushing = null;
      throw error;
    }
  );
  return flushing;
}

async function flushProgressReports(): Promise<void> {
  const storage = container.resolve(FileStorageManager);
  const directory = path.join(storage.userDataPath, 'employee-task-delegation', 'report-outbox');
  let filenames: string[];
  try {
    filenames = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      for (const filename of freshReports)
        if (path.dirname(filename) === directory) freshReports.delete(filename);
      return;
    }
    throw error;
  }
  const pending = await Promise.all(
    filenames
      .filter(entry => /^[a-f0-9]{64}\.json$/.test(entry))
      .map(async name => {
        const filename = path.join(directory, name);
        try {
          return { filename, lastAttemptAt: (await fs.stat(filename)).mtimeMs };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        }
      })
  );
  // Oldest attempted first. Touch before network I/O so failures and corrupt records
  // rotate durably instead of the same first five hashes starving every newer report.
  const batch = pending
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort((a, b) => a.lastAttemptAt - b.lastAttemptAt || a.filename.localeCompare(b.filename))
    .slice(0, 5);
  const attempted = new Set<string>();
  const batchFilenames = new Set(batch.map(entry => entry.filename));
  let retryIndex = 0;
  let preferFresh = true;
  while (freshReports.size || retryIndex < batch.length) {
    const fresh = freshReports.values().next().value as string | undefined;
    const takeFresh = Boolean(fresh && (preferFresh || retryIndex >= batch.length));
    const filename = takeFresh ? fresh! : batch[retryIndex++].filename;
    freshReports.delete(filename);
    preferFresh = !takeFresh;
    if (attempted.has(filename)) continue;
    // Only the fixed retry batch can overlap fresh work, keeping bookkeeping
    // bounded even if fresh reports continue arriving during the drain.
    if (batchFilenames.has(filename)) attempted.add(filename);
    try {
      const now = new Date();
      await fs.utimes(filename, now, now);
      const report = JSON.parse(await fs.readFile(filename, 'utf8')) as EmployeeReport;
      await sendReport(report, storage);
      await fs.unlink(filename);
    } catch {
      /* Keep durable pending delivery for the next existing maintenance tick. */
    }
  }
}

/** Invoked only with the report principal installed by consolidated authentication. */
const receivingReports = new Map<string, Promise<CallToolResult>>();

export async function receiveEmployeeTaskProgress(
  args: Record<string, unknown>,
  scope: EmployeeTaskDelegation,
  managerAgentId: string
): Promise<CallToolResult> {
  const key = JSON.stringify([managerAgentId, scope.employeeTaskId, args.report_id]);
  const receiving = receivingReports.get(key);
  if (receiving) return receiving;
  const operation = receiveEmployeeTaskProgressOnce(args, scope, managerAgentId);
  receivingReports.set(key, operation);
  try {
    return await operation;
  } finally {
    if (receivingReports.get(key) === operation) receivingReports.delete(key);
  }
}

async function receiveEmployeeTaskProgressOnce(
  args: Record<string, unknown>,
  scope: EmployeeTaskDelegation,
  managerAgentId: string
): Promise<CallToolResult> {
  const storage = container.resolve(FileStorageManager);
  const reference = await assertEmployeeManagerTaskBinding(storage, managerAgentId, scope);
  const tasks = container.resolve(TaskService);
  const canonicalTask = await ensureCanonicalManagerTask(tasks, reference, managerAgentId);
  const employee = await getManagedWorkspaceAgent(storage, scope.workspaceId, scope.agentId);
  if (
    !employee?.name ||
    typeof args.message !== 'string' ||
    typeof args.report_id !== 'string' ||
    typeof args.source_session_id !== 'string'
  )
    throw new Error('Invalid employee report');
  const receiptDirectory = path.join(
    storage.userDataPath,
    'employee-task-delegation',
    'report-receipts'
  );
  const receiptPath = path.join(
    receiptDirectory,
    createHash('sha256')
      .update(JSON.stringify([managerAgentId, scope.employeeTaskId, args.report_id]))
      .digest('hex') + '.json'
  );
  const acknowledged = (): CallToolResult => ({
    content: [{ type: 'text', text: 'Report delivered to the manager’s existing task session.' }],
    isError: false,
    _meta: {
      result: {
        success: true,
        action: 'report_progress',
        task_id: scope.employeeTaskId,
        delivered: true,
      },
    },
  });
  try {
    await fs.access(receiptPath);
    return acknowledged();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const { ToolsProviderService } = await import('../tool/tools-provider-service');
  const reportContext = {
    id: `employee-report-${args.report_id}`,
    agentId: scope.agentId,
    sessionId: args.source_session_id,
    metadata: { userInitiated: false },
  };
  const queueResult = await container.resolve(ToolsProviderService).executeTool(
    'p1_chat',
    {
      action: 'queue_message',
      agent_id: managerAgentId,
      session_id: scope.originSessionId,
      // Authenticated author metadata supplies the employee label. Preserve the
      // employee's words instead of adding a repetitive generated speaker prefix.
      message: args.message,
      client_message_id: args.report_id,
      focus: false,
      resume_inactive_session: args.status === 'completed' || args.status === 'needs_input',
    },
    employeeReportContext(reportContext, {
      wake: args.status === 'completed' || args.status === 'needs_input',
      author: { kind: 'agent', id: scope.agentId, displayName: employee.name },
      report: {
        taskId: scope.employeeTaskId,
        workspaceId: scope.workspaceId,
        sourceSessionId: args.source_session_id,
        status: String(args.status),
      },
    })
  );
  if (queueResult.isError) return queueResult;
  reference.latestReport = {
    status: String(args.status),
    message: args.message,
    reportId: args.report_id,
    sourceSessionId: args.source_session_id,
    receivedAt: new Date().toISOString(),
    ...(typeof args.execution_status === 'string'
      ? { executionStatus: args.execution_status }
      : {}),
  };
  if (reference.handoff && typeof args.execution_status === 'string') {
    reference.handoff = {
      ...reference.handoff,
      ...resolveEmployeeHandoffState(
        'get_run',
        { durable_state: { status: args.execution_status } },
        false
      ),
    };
  }
  if (typeof args.estimated_duration_minutes === 'number' && reference.handoff) {
    reference.handoff.estimated_duration_minutes = args.estimated_duration_minutes;
    reference.handoff.estimate_source = 'employee';
  }
  reference.updatedAt = new Date().toISOString();
  await saveEmployeeTaskReference(storage, managerAgentId, reference);
  await tasks.linkDelegatedTaskExecution(canonicalTask.id, {
    ...canonicalTask.delegatedExecution!,
    sessionId: args.source_session_id,
    ...(typeof args.run_id === 'string' ? { runId: args.run_id } : {}),
    reportedStatus: args.status as ReportStatus,
    reportMessage: args.message,
    reportId: args.report_id,
    reportedAt: reference.updatedAt,
  });
  await fs.mkdir(receiptDirectory, { recursive: true, mode: 0o700 });
  try {
    await fs.writeFile(receiptPath, JSON.stringify({ receivedAt: reference.updatedAt }), {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return acknowledged();
}
