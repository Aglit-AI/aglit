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
  managerAgentId: string
): Promise<EmployeeTaskReference[]> {
  const directory = path.dirname(referencePath(storage, managerAgentId, `et-${'0'.repeat(40)}`));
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
        await readEmployeeTaskReference(storage, managerAgentId, filename.slice(0, -5))
      );
    } catch {
      // Skip unreadable receipts; continue must still resolve the valid ones.
    }
  }
  return references;
}

export async function resolveEmployeeTaskReceiptId(
  storage: FileStorageManager,
  managerAgentId: string,
  taskId: string,
  employeeId?: string,
  workspaceId?: string
): Promise<string> {
  const requestedId = taskId.trim();
  if (isEmployeeTaskReceiptId(requestedId)) {
    return requestedId;
  }
  const resolved = await container.resolve(TaskService).getTaskForExecution(requestedId, workspaceId);
  const fromTask =
    !employeeId || resolved?.delegatedExecution?.employeeId === employeeId
      ? employeeTaskIdFromResolvedTask(requestedId, resolved)
      : null;
  if (fromTask) {
    return fromTask;
  }
  const matches = (await listOutboundReceipts(storage, managerAgentId)).filter(reference =>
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
    resolved.workspaceId === workspaceId &&
    !resolved.delegatedExecution &&
    !isEmployeeTaskReceiptId(resolved.id) &&
    authorizeTaskAction({
      action: 'get',
      task: resolved,
      callerAgentId: managerAgentId,
      employeeIdProvided: false,
      managedEmployeeHasManager: false,
      requireLocalOwnership: true,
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
  agentId: string,
  taskId: string
): string {
  if (!safeEmployeeReferenceId(agentId) || !isEmployeeTaskReceiptId(taskId))
    throw new Error('Invalid employee task reference');
  return path.join(
    storage.userDataPath,
    'employee-task-delegation',
    'outbound',
    agentId,
    `${taskId}.json`
  );
}

export async function readEmployeeTaskReference(
  storage: FileStorageManager,
  managerAgentId: string,
  employeeTaskId: string
): Promise<EmployeeTaskReference> {
  return JSON.parse(
    await fs.readFile(referencePath(storage, managerAgentId, employeeTaskId), 'utf8')
  );
}

export async function saveEmployeeTaskReference(
  storage: FileStorageManager,
  agentId: string,
  reference: EmployeeTaskReference
) {
  const filename = referencePath(storage, agentId, reference.delegation.employeeTaskId);
  await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
  try {
    const current = JSON.parse(await fs.readFile(filename, 'utf8')) as EmployeeTaskReference;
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
