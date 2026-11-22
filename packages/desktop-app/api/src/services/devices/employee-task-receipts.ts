import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import type { EmployeeTaskHandoffMetadata } from '@aglit-ai/types/tool-types';
import type { EmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import type { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from '../task/task-service';
import { authorizeTaskAction } from '../tool/first-party-providers/system/tools/task-action-authorization';

export interface EmployeeTaskReference {
  delegation: EmployeeTaskDelegation;
  /** Legacy manager task parent. New manager inbox delegations are top-level tasks. */
  parentTaskId?: string;
  projectTaskId?: string | null;
  employeeDisplayName: string;
  completionDelivery?: { ticketId: string; runId?: string; sessionId?: string };
  /** Immutable creation evidence; absent on older receipts. */
  createdAt?: string | null;
  creationIntent?: { arguments: Record<string, unknown>; confirmedAt?: string };
  creationIdentityRecovery?: {
    reconciledAt: string;
    readRequestId: string;
    originalConfirmedAt: string;
    originalResult: Record<string, unknown>;
  };
  latestResult?: Record<string, unknown>;
  pendingRead?: { action: 'get_run'; runId: string; toolExecutionId: string; attempted?: boolean };
  lastKnownStatus?: { status: string; observedAt: string };
  handoff?: EmployeeTaskHandoffMetadata;
  /** Teammate follow-up; not a manager outbound receipt. */
  peerCoordination?: boolean;
  /** Successful signed manager continuation that may authorize proof return to an unticketed inbox. */
  managerContinuation?: {
    version: 1;
    managerSessionId: string;
    employeeRunId: string;
    employeeSessionId: string;
    requestId: string;
    recordedAt: string;
  };
  updatedAt: string;
}

export const safeEmployeeReferenceId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value);
// Historical references remain readable; new employee tasks use ordinary UUIDs.
const EMPLOYEE_TASK_ID_RE = /^(?:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|et-[a-f0-9]{40})$/;

export const isEmployeeTaskReceiptId = (value: unknown): value is string =>
  typeof value === 'string' && EMPLOYEE_TASK_ID_RE.test(value);

export function employeeTaskIdFromResolvedTask(
  requestedId: string,
  task:
    | {
        id?: string;
        ticketId?: string;
        delegatedExecution?: { taskId?: string } | null;
      }
    | null
    | undefined
): string | null {
  if (/^et-[a-f0-9]{40}$/.test(requestedId)) {
    return requestedId;
  }
  const delegatedId = task?.delegatedExecution?.taskId;
  if (isEmployeeTaskReceiptId(delegatedId)) {
    return delegatedId;
  }
  if (typeof task?.id === 'string' && /^et-[a-f0-9]{40}$/.test(task.id)) {
    return task.id;
  }
  return null;
}

function receiptMatchesLookup(
  reference: EmployeeTaskReference,
  requestedId: string,
  resolvedTaskId?: string | null,
  resolvedTicketId?: string | null,
  employeeId?: string
): boolean {
  if (employeeId && reference.delegation.employeeId !== employeeId) {
    return false;
  }
  return (
    reference.delegation.employeeTaskId === requestedId ||
    reference.parentTaskId === requestedId ||
    reference.parentTaskId === resolvedTaskId ||
    reference.handoff?.task_id === requestedId ||
    reference.delegation.canonicalTicketId === requestedId ||
    (resolvedTicketId != null && reference.delegation.canonicalTicketId === resolvedTicketId)
  );
}

export async function listOutboundReceipts(
  storage: FileStorageManager,
  managerEmployeeId: string
): Promise<EmployeeTaskReference[]> {
  const directory = path.dirname(referencePath(storage, managerEmployeeId, `et-${'0'.repeat(40)}`));
  let filenames: string[] = [];
  try {
    filenames = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  }
  const references: EmployeeTaskReference[] = [];
  for (const filename of filenames.filter(name => EMPLOYEE_TASK_ID_RE.test(name.slice(0, -5)))) {
    try {
      references.push(
        await readEmployeeTaskReference(storage, managerEmployeeId, filename.slice(0, -5))
      );
    } catch {
      // Skip unreadable receipts; continue must still resolve the valid ones.
    }
  }
  return references;
}

export async function resolveEmployeeTaskReceiptId(
  storage: FileStorageManager,
  managerEmployeeId: string,
  taskId: string,
  employeeId?: string,
  workspaceId?: string
): Promise<string> {
  const requestedId = taskId.trim();
  if (isEmployeeTaskReceiptId(requestedId)) {
    return requestedId;
  }
  const resolved = await container.resolve(TaskService).getTaskForExecution(requestedId);
  const fromTask =
    !employeeId || resolved?.delegatedExecution?.employeeId === employeeId
      ? employeeTaskIdFromResolvedTask(requestedId, resolved)
      : null;
  if (fromTask) {
    return fromTask;
  }
  const matches = (await listOutboundReceipts(storage, managerEmployeeId)).filter(reference =>
    receiptMatchesLookup(
      reference,
      requestedId,
      resolved?.id ?? null,
      resolved?.ticketId ?? null,
      employeeId
    )
  );
  const uniqueIds = [...new Set(matches.map(reference => reference.delegation.employeeTaskId))];
  if (uniqueIds.length === 1) {
    return uniqueIds[0];
  }
  // Execution lookup is not an access grant. Even an existing local record must remain
  // indistinguishable from a missing task unless its workspace and local owner are authorized.
  if (
    uniqueIds.length === 0 &&
    workspaceId &&
    resolved &&
    !resolved.delegatedExecution &&
    !isEmployeeTaskReceiptId(resolved.id) &&
    authorizeTaskAction({
      action: 'get',
      task: resolved,
      taskId: resolved.id,
      callerEmployeeId: managerEmployeeId,
      employeeIdProvided: false,
    }).allowed
  ) {
    throw new Error(
      'No manager outbound delegation receipt matches this exact task. ' +
        'It is a local task, not a delegated manager task. Inspect or continue it through the owning employee\'s ' +
        'authenticated local p1_task path with its exact task and session identifiers. ' +
        'No replacement task, session, or receipt was selected or created.'
    );
  }
  throw new Error(
    `Invalid employee task reference: ${requestedId}. Use the exact task ID or its canonical ticket.`
  );
}

export function referencePath(
  storage: FileStorageManager,
  employeeId: string,
  taskId: string
): string {
  if (!safeEmployeeReferenceId(employeeId) || !isEmployeeTaskReceiptId(taskId))
    throw new Error('Invalid employee task reference');
  return path.join(
    storage.userDataPath,
    'employee-task-delegation',
    'outbound',
    employeeId,
    `${taskId}.json`
  );
}

export async function readEmployeeTaskReference(
  storage: FileStorageManager,
  managerEmployeeId: string,
  employeeTaskId: string
): Promise<EmployeeTaskReference> {
  return JSON.parse(
    await fs.readFile(referencePath(storage, managerEmployeeId, employeeTaskId), 'utf8')
  );
}

const receiptWrites = new Map<string, Promise<void>>();

async function withReceiptWrite<T>(filename: string, operation: () => Promise<T>): Promise<T> {
  const previous = receiptWrites.get(filename) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  const queued = previous.then(() => current);
  receiptWrites.set(filename, queued);
  await previous;
  const lockPath = `${filename}.lock`;
  let lock: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + 5000;
    while (!lock) {
      try {
        lock = await fs.open(lockPath, 'wx', 0o600);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (Date.now() >= deadline)
          throw new Error('Employee task receipt lock is busy; no new execution started');
        await new Promise<void>(resolve => setTimeout(resolve, 25));
      }
    }
    return await operation();
  } finally {
    try {
      if (lock) {
        await lock.close();
        await fs.unlink(lockPath);
      }
    } finally {
      release();
      if (receiptWrites.get(filename) === queued) receiptWrites.delete(filename);
    }
  }
}

export async function saveEmployeeTaskReference(
  storage: FileStorageManager,
  employeeId: string,
  reference: EmployeeTaskReference
) {
  const filename = referencePath(storage, employeeId, reference.delegation.employeeTaskId);
  await withReceiptWrite(filename, () => writeEmployeeTaskReference(filename, reference));
}

export async function linkEmployeeCompletionRun(
  storage: FileStorageManager,
  managerEmployeeId: string,
  sourceDeviceId: string,
  taskId: string,
  requestedTaskId: string,
  employeeId: string,
  deviceId: string,
  runId: string,
  sessionId: string,
) {
  const filename = referencePath(storage, managerEmployeeId, taskId);
  await withReceiptWrite(filename, async () => {
    let current: EmployeeTaskReference;
    try {
      current = await readEmployeeTaskReference(storage, managerEmployeeId, taskId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const { delegation, completionDelivery } = current;
    if (!completionDelivery || delegation.managerEmployeeId !== managerEmployeeId ||
        delegation.sourceDeviceId !== sourceDeviceId ||
        delegation.employeeTaskId !== taskId || delegation.employeeId !== employeeId ||
        delegation.targetDeviceId !== deviceId ||
        (requestedTaskId !== taskId && requestedTaskId !== completionDelivery.ticketId)) return;
    await writeEmployeeTaskReference(filename, {
      ...current,
      completionDelivery: { ...completionDelivery, runId, sessionId },
      updatedAt: new Date().toISOString(),
    });
  });
}

async function writeEmployeeTaskReference(
  filename: string,
  reference: EmployeeTaskReference,
  changePendingRead = false
) {
  await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
  try {
    const current = JSON.parse(await fs.readFile(filename, 'utf8')) as EmployeeTaskReference;
    if (!changePendingRead) reference.pendingRead = current.pendingRead;
    reference.createdAt =
      current.createdAt ??
      (current.latestResult?.task as { createdAt?: string } | undefined)?.createdAt ??
      null;
    if (current.creationIntent?.confirmedAt && !reference.creationIntent?.confirmedAt) {
      reference.creationIntent = current.creationIntent;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    reference.createdAt =
      (reference.latestResult?.task as { createdAt?: string } | undefined)?.createdAt ??
      (reference.handoff?.admission_status === 'created' ? reference.updatedAt : null);
  }
  const temporary = `${filename}.${randomUUID()}.pending`;
  try {
    await fs.writeFile(temporary, JSON.stringify(reference), { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, filename);
  } finally {
    await fs.unlink(temporary).catch(() => undefined);
  }
}

export async function reserveEmployeeRunRead(
  storage: FileStorageManager,
  employeeId: string,
  reference: EmployeeTaskReference,
  runId: string
): Promise<{ toolExecutionId: string; existing: boolean }> {
  const filename = referencePath(storage, employeeId, reference.delegation.employeeTaskId);
  return withReceiptWrite(filename, async () => {
    const current = await readEmployeeTaskReference(storage, employeeId, reference.delegation.employeeTaskId);
    if (current.pendingRead && current.pendingRead.runId !== runId)
      throw new Error('A different employee get_run execution is still awaiting exact recovery');
    const existing = Boolean(current.pendingRead);
    const pendingRead = current.pendingRead ?? {
      action: 'get_run' as const,
      runId,
      toolExecutionId: randomUUID(),
      attempted: false,
    };
    if (!existing) {
      current.pendingRead = pendingRead;
      await writeEmployeeTaskReference(filename, current, true);
    }
    reference.pendingRead = pendingRead;
    return { toolExecutionId: pendingRead.toolExecutionId, existing: pendingRead.attempted !== false };
  });
}

/** Atomic claim of the prepared original execution; legacy/uncertain attempts never replay. */
export async function markEmployeeRunReadAttempted(
  storage: FileStorageManager, employeeId: string, reference: EmployeeTaskReference, toolExecutionId: string, deadlineAt: number
): Promise<boolean> {
  const filename = referencePath(storage, employeeId, reference.delegation.employeeTaskId);
  return withReceiptWrite(filename, async () => {
    const current = await readEmployeeTaskReference(storage, employeeId, reference.delegation.employeeTaskId);
    if (current.pendingRead?.toolExecutionId !== toolExecutionId)
      throw new Error('Original employee read reservation changed');
    if (current.pendingRead.attempted !== false || Date.now() >= deadlineAt) return false;
    current.pendingRead.attempted = true;
    await writeEmployeeTaskReference(filename, current, true);
    reference.pendingRead = current.pendingRead;
    return true;
  });
}

export async function clearEmployeeRunRead(
  storage: FileStorageManager,
  employeeId: string,
  reference: EmployeeTaskReference,
  toolExecutionId: string
): Promise<void> {
  const filename = referencePath(storage, employeeId, reference.delegation.employeeTaskId);
  await withReceiptWrite(filename, async () => {
    const current = await readEmployeeTaskReference(storage, employeeId, reference.delegation.employeeTaskId);
    if (!current.pendingRead) {
      delete reference.pendingRead;
      return;
    }
    if (current.pendingRead?.toolExecutionId !== toolExecutionId)
      throw new Error('Employee get_run receipt changed before exact completion');
    delete current.pendingRead;
    await writeEmployeeTaskReference(filename, current, true);
    delete reference.pendingRead;
  });
}
