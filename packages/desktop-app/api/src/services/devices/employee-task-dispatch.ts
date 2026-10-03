import { fetchEmployeeCapacity, readLocalEmployeeCapacity } from './employee-capacity';
import {
  resolveEmployeeDeviceInventory,
  selectEmployeeDirectoryAssignments,
} from './registered-device-service';
import { createHash, randomUUID } from 'node:crypto';
import { resolveEmployeeHandoffState } from './employee-task-handoff-state';
import {
  needsCreationIdentityReconciliation,
  reconcileCreationIdentity,
} from './employee-task-creation-reconciliation';
import type { EmployeeTaskHandoffMetadata } from '@aglit-ai/types/tool-types';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import type { CallToolResult } from '@aglit-ai/types';
import type { EmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import {
  employeeTaskCreationRequestId,
  isEmployeePeerCoordinationAction,
} from '@aglit-ai/types/employee-task-delegation';
import {
  readManagedDeviceIdentity,
  signedManagedDeviceRequest,
} from '@aglit-ai/crypto/managed-device-request';
import registeredDevices from '../../../../../public-api/src/worker/registered-device-catalog.json';
import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { FileStorageManager } from '../core/file-storage-manager';
import { getDeviceId } from '../remote/remote-access-service';
import { TaskService } from '../task/task-service';
import { getTaskDefinitionAgentId } from '../task/task-definition-contract';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import {
  getManagedWorkspaceDeviceAssignments,
  getManagedWorkspaceAgent,
  listPackageReferences,
} from '../workspace/workspace-service';
import {
  ensureCanonicalManagerTask,
  syncCanonicalManagerTaskResult,
} from './canonical-employee-task';
import { assertEmployeeTaskCreationIdentity } from './employee-task-result';
import { confirmsEmployeeProjectAssociation, employeeProjectAssociationFailure } from './employee-project-association-result';
import { readSessionConfig } from '../chat/chat-history-service';
import { requireOutboundEmployeeTaskReference } from './employee-task-outbound-receipt';
import { patchSessionConfigFile } from '../chat/session-config-utils';
import { isLegacyManagerInboxTask } from '../chat/legacy-manager-inbox';
import {
  continuationLabel,
  findRecentDuplicateCreation,
  hasUnambiguousEmployeeTaskMatch,
  rankEmployeeTaskReferences,
  referenceStatus,
} from './employee-task-reference-matching';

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

const allowedActions = new Set([
  'create',
  'run',
  'get',
  'get_run',
  'list_runs',
  'update',
  'resume',
  'pause_until',
  'continue',
]);
const snakeCaseActions = new Set(['resume', 'pause_until', 'continue']);
const creationFields = [
  'name',
  'description',
  'categories',
  'priority',
  'complexity',
  'delegation_message',
  'estimated_duration_minutes',
];
const creationInput = (args: Record<string, unknown>, parentTaskId?: string) => ({
  ...Object.fromEntries(
    creationFields.filter(key => args[key] !== undefined).map(key => [key, args[key]])
  ),
  ...(parentTaskId ? { parentTaskId } : {}),
});
const safeId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value);

type ManagedWorkspaceDeviceAssignment = Awaited<
  ReturnType<typeof getManagedWorkspaceDeviceAssignments>
>[number];

function resolveEmployeeActor(
  assignments: ManagedWorkspaceDeviceAssignment[],
  agentId: string,
  sourceDeviceId: string
): ManagedWorkspaceDeviceAssignment | undefined {
  const exact = assignments.filter(
    entry => entry.agentId === agentId && entry.primaryLaptopDeviceId === sourceDeviceId
  );
  if (exact.length === 1) return exact[0];

  const agentAssignments = assignments.filter(entry => entry.agentId === agentId);
  if (agentAssignments.length !== 1) return undefined;
  const actor = agentAssignments[0];
  const localEmployee = assignments.find(entry => entry.primaryLaptopDeviceId === sourceDeviceId);
  // A manager chat may be routed through a direct report's signed laptop. In that case the
  // device owner, not the remote agent persona, is the authorized sender. This preserves the
  // device-bound audit identity and lets same-team peers coordinate without impersonating the
  // manager's laptop.
  return localEmployee?.managerEmployeeId === actor.employeeId ? localEmployee : undefined;
}

const EMPLOYEE_TASK_ID_RE = /^et-[a-f0-9]{40}$/;

function adoptEmployeeCreatedTicket(
  result: CallToolResult,
  reference: EmployeeTaskReference
): void {
  const outcome = result._meta?.result;
  const task =
    outcome && typeof outcome === 'object' && !Array.isArray(outcome)
      ? (outcome as Record<string, unknown>).task
      : null;
  const taskRecord =
    task && typeof task === 'object' && !Array.isArray(task)
      ? (task as Record<string, unknown>)
      : null;
  const ticketId = taskRecord?.ticketId;
  const ticketNumber = taskRecord?.ticketNumber;
  if (
    typeof ticketId !== 'string' ||
    !Number.isSafeInteger(ticketNumber) ||
    Number(ticketNumber) < 1 ||
    !ticketId.endsWith(`-${ticketNumber}`)
  ) {
    throw new Error('Employee did not persist a canonical task ticket');
  }
  reference.delegation = {
    ...reference.delegation,
    canonicalTicketId: ticketId,
    canonicalTicketNumber: Number(ticketNumber),
  };
}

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
  if (isEmployeeTaskReceiptId(requestedId)) {
    return requestedId;
  }
  const delegatedId = task?.delegatedExecution?.taskId;
  if (isEmployeeTaskReceiptId(delegatedId)) {
    return delegatedId;
  }
  if (isEmployeeTaskReceiptId(task?.id)) {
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

async function listOutboundReceipts(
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
  employeeId?: string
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
  throw new Error(
    `Invalid employee task reference: ${requestedId}. Delegated continue/run needs the et- task id, or an AGLI ticket that maps to one outbound receipt.`
  );
}

function referencePath(storage: FileStorageManager, agentId: string, taskId: string): string {
  if (!safeId(agentId) || !isEmployeeTaskReceiptId(taskId))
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

/** Migrate pre-intent receipts only from the exact audited originating execution. */
async function recoverCreationIntent(
  storage: FileStorageManager,
  managerAgentId: string,
  reference: EmployeeTaskReference
) {
  if (reference.creationIntent) return;
  const scope = reference.delegation;
  if (!safeId(scope.originSessionId)) throw new Error('Invalid delegation origin');
  const directory = path.join(
    storage.userDataPath,
    'agents',
    managerAgentId,
    'sessions',
    scope.originSessionId,
    'tool-use'
  );
  const matches = (await fs.readdir(directory)).filter(filename => {
    const executionId = /_([a-f0-9-]+)\.json$/.exec(filename)?.[1];
    return (
      executionId && createHash('sha256').update(executionId).digest('hex') === scope.requestId
    );
  });
  if (matches.length !== 1)
    throw new Error('The original audited employee creation intent is unavailable');
  const execution = JSON.parse(await fs.readFile(path.join(directory, matches[0]), 'utf8'));
  const args = execution.request?.arguments;
  if (
    !['p1_task', 'p1_employee'].includes(execution.request?.toolName) ||
    args?.action !== 'create' ||
    args.employee_id !== scope.employeeId ||
    (args.workspaceId !== undefined && args.workspaceId !== scope.workspaceId) ||
    typeof args.name !== 'string'
  ) {
    throw new Error('The audited creation intent does not match the delegated task');
  }
  reference.creationIntent = { arguments: creationInput(args, reference.parentTaskId) };
  await saveEmployeeTaskReference(storage, managerAgentId, reference);
}

/** Admission used by the provider lifecycle guard before permitting manager controls. */
export async function authorizeEmployeeTaskControl(
  args: Record<string, unknown>,
  context?: ToolExecutionContext
): Promise<void> {
  if (!context?.agentId || !context.sessionId || !safeId(args.employee_id))
    throw new Error('Manager context is required');
  const storage = container.resolve(FileStorageManager);
  const workspace = await resolveWorkspaceScope(storage, {}, context);
  if (!workspace.workspaceId) throw new Error('Manager pack is required');
  const sourceDeviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  const taskId = snakeCaseActions.has(String(args.action)) ? args.task_id : args.taskId;
  if (typeof taskId !== 'string') throw new Error('An exact delegated task is required');
  const receiptId = await resolveEmployeeTaskReceiptId(
    storage,
    context.agentId,
    taskId,
    typeof args.employee_id === 'string' ? args.employee_id : undefined
  );
  const managerAgentId = context.agentId;
  const reference = await requireOutboundEmployeeTaskReference(
    () => readEmployeeTaskReference(storage, managerAgentId, receiptId),
    receiptId
  );
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, workspace.workspaceId);
  const manager = resolveEmployeeActor(assignments, context.agentId, sourceDeviceId);
  const report = assignments.find(
    entry =>
      entry.employeeId === args.employee_id && entry.managerEmployeeId === manager?.employeeId
  );
  const scope = reference.delegation;
  if (
    !manager ||
    !report ||
    scope.managerEmployeeId !== manager.employeeId ||
    scope.employeeId !== report.employeeId ||
    scope.agentId !== report.agentId ||
    scope.sourceDeviceId !== sourceDeviceId ||
    scope.targetDeviceId !== report.primaryLaptopDeviceId ||
    scope.workspaceId !== workspace.workspaceId
  ) {
    throw new Error('Only the assigned manager may control this delegated employee task');
  }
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

/** Discovery is code-owned; live capacity reads require explicit opt-in. */
export async function listManagedEmployees(
  context?: ToolExecutionContext,
  workspaceId?: string,
  includeCapacity = false
): Promise<Record<string, unknown>> {
  if (!context?.agentId) throw new Error('Employee discovery requires an agent session');
  const storage = container.resolve(FileStorageManager);
  const workspace = await resolveWorkspaceScope(storage, { workspaceId }, context);
  if (!workspace.workspaceId) throw new Error('Employee discovery requires a company pack');
  if (workspace.workspaceIdSource !== 'explicit' && workspace.workspaceIdSource !== 'session') {
    throw new Error('Employee discovery requires an explicit or session company pack');
  }
  const sourceDeviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, workspace.workspaceId);
  if (assignments.length === 0)
    return { success: true, action: 'list', self: null, employees: [], teammates: [] };
  const self = resolveEmployeeActor(assignments, context.agentId, sourceDeviceId);
  if (!self) throw new Error('The current agent is not assigned to this employee laptop');
  const reports = assignments.filter(entry => entry.managerEmployeeId === self.employeeId);
  const teammates = assignments.filter(
    entry =>
      Boolean(self.managerEmployeeId) &&
      entry.managerEmployeeId === self.managerEmployeeId &&
      entry.employeeId !== self.employeeId
  );
  const directoryAssignments = selectEmployeeDirectoryAssignments(
    assignments,
    [self, ...reports, ...teammates].map(entry => entry.employeeId)
  );
  const describe = async (employee: typeof self) => {
    const profile = await getManagedWorkspaceAgent(
      storage,
      workspace.workspaceId!,
      employee.agentId
    );
    if (!profile?.name) throw new Error('The code-owned employee profile is unavailable');
    return {
      employee_id: employee.employeeId,
      name: profile.name,
      description: profile.description ?? profile.shortDescription ?? '',
      agent_id: employee.agentId,
      device_id: employee.primaryLaptopDeviceId,
      registered_devices: resolveEmployeeDeviceInventory(registeredDevices, directoryAssignments, {
        workspaceId: workspace.workspaceId!,
        agentId: employee.agentId,
        primaryLaptopDeviceId: employee.primaryLaptopDeviceId,
      }).devices,
      ...(employee.managerEmployeeId ? { manager_employee_id: employee.managerEmployeeId } : {}),
    };
  };
  const references: EmployeeTaskReference[] = [];
  const directory = path.dirname(referencePath(storage, self.agentId, 'et-' + '0'.repeat(40)));
  let filenames: string[] = [];
  // Fresh capacity is authoritative for current work; do not also load historical receipts.
  if (!includeCapacity) {
    try {
      filenames = await fs.readdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  for (const filename of filenames.filter(name => /^et-[a-f0-9]{40}\.json$/.test(name))) {
    try {
      const reference = await readEmployeeTaskReference(
        storage,
        self.agentId,
        filename.slice(0, -5)
      );
      if (
        reference.delegation.workspaceId !== workspace.workspaceId ||
        reference.delegation.managerEmployeeId !== self.employeeId ||
        reference.delegation.sourceDeviceId !== sourceDeviceId
      )
        continue;
      const assigned = reports.find(
        report =>
          report.employeeId === reference.delegation.employeeId &&
          report.agentId === reference.delegation.agentId &&
          report.primaryLaptopDeviceId === reference.delegation.targetDeviceId
      );
      if (!assigned) continue;
      references.push(reference);
    } catch (error) {
      // A malformed or dangling receipt cannot hide unrelated assigned employees.
      console.warn('[EmployeeTaskDispatch] Skipping invalid directory receipt', {
        taskId: filename.slice(0, -5),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  // One bounded fan-out, never a recurring UI poll or a provider launch.
  const capacities = includeCapacity
    ? await Promise.all(
        reports.map(report =>
          fetchEmployeeCapacity(
            workspace.workspaceId!,
            self.agentId,
            sourceDeviceId,
            report.employeeId,
            context
          )
        )
      )
    : [];
  const teammateCapacities = includeCapacity
    ? await Promise.all(
        teammates.map(teammate =>
          fetchEmployeeCapacity(
            workspace.workspaceId!,
            self.agentId,
            sourceDeviceId,
            teammate.employeeId,
            context
          )
        )
      )
    : [];
  const employees = [];
  for (const [index, report] of reports.entries()) {
    employees.push({
      ...(await describe(report)),
      ...(includeCapacity
        ? { capacity: capacities[index] }
        : {
            delegated_tasks: references
              .filter(
                reference =>
                  reference.delegation.employeeId === report.employeeId &&
                  reference.delegation.workspaceId === workspace.workspaceId &&
                  reference.delegation.managerEmployeeId === self.employeeId
              )
              .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
              .slice(0, 20)
              .map(reference => {
                const task = reference.latestResult?.task as Record<string, unknown> | undefined;
                return {
                  task_id: reference.delegation.employeeTaskId,
                  name: task?.name ?? reference.handoff?.task_name,
                  status:
                    reference.lastKnownStatus?.status ??
                    task?.status ??
                    reference.latestResult?.status ??
                    'unknown',
                  ...(reference.lastKnownStatus
                    ? { status_updated_at: reference.lastKnownStatus.observedAt }
                    : {}),
                  updated_at: reference.updatedAt,
                };
              }),
          }),
    });
  }
  const teammateEntries = [];
  for (const [index, teammate] of teammates.entries()) {
    teammateEntries.push({
      ...(await describe(teammate)),
      ...(includeCapacity ? { capacity: teammateCapacities[index] } : {}),
    });
  }
  const manager = assignments.find(entry => entry.employeeId === self.managerEmployeeId);
  const selfCapacity = includeCapacity
    ? await readLocalEmployeeCapacity(workspace.workspaceId, self.agentId).catch(() => ({
        status: 'unavailable',
        observed_at: new Date().toISOString(),
        advisory: 'Local capacity is unknown because a fresh metrics snapshot was unavailable.',
      }))
    : undefined;
  return {
    success: true,
    action: 'list',
    self: { ...(await describe(self)), ...(includeCapacity ? { capacity: selfCapacity } : {}) },
    ...(manager ? { manager: await describe(manager) } : {}),
    employees,
    teammates: teammateEntries,
  };
}

/** One authenticated, read-only employee load snapshot for allocation decisions. */
export async function getManagedEmployeeComputerLoad(
  employeeId: string,
  context?: ToolExecutionContext,
  workspaceId?: string
): Promise<Record<string, unknown>> {
  if (!context?.agentId || !safeId(employeeId))
    throw new Error('Employee load requires a manager agent session and employee_id');
  const storage = container.resolve(FileStorageManager);
  const workspace = await resolveWorkspaceScope(storage, { workspaceId }, context);
  if (!workspace.workspaceId) throw new Error('Employee load requires a company pack');
  const sourceDeviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, workspace.workspaceId);
  const self = resolveEmployeeActor(assignments, context.agentId, sourceDeviceId);
  if (!self) throw new Error('The current agent is not assigned to this employee laptop');
  const employee = assignments.find(
    entry => entry.employeeId === employeeId && entry.managerEmployeeId === self.employeeId
  );
  if (!employee) throw new Error('The requested employee is not a direct report');
  const profile = await getManagedWorkspaceAgent(storage, workspace.workspaceId, employee.agentId);
  if (!profile?.name) throw new Error('The code-owned employee profile is unavailable');
  const capacity = await fetchEmployeeCapacity(
    workspace.workspaceId,
    self.agentId,
    sourceDeviceId,
    employee.employeeId,
    context
  );
  return {
    success: true,
    action: 'computer_load',
    employee: {
      employee_id: employee.employeeId,
      name: profile.name,
      agent_id: employee.agentId,
      device_id: employee.primaryLaptopDeviceId,
    },
    capacity,
  };
}

/** The target retains its real task/run state; the manager stores only a linked receipt. */
export async function executeEmployeeTaskOperation(
  args: Record<string, unknown>,
  context?: ToolExecutionContext
): Promise<CallToolResult> {
  if (!allowedActions.has(String(args.action)) || !safeId(args.employee_id)) {
    throw new Error(
      'employee_id is supported only for delegated task creation, status, follow-up, priority, pause, and resume'
    );
  }
  if (!context?.id || !safeId(context.agentId) || !safeId(context.sessionId)) {
    throw new Error('Employee delegation requires an originating agent session and execution');
  }
  if (context.employeeTaskDelegation)
    throw new Error('Employee control requests cannot delegate again');
  if (args.action === 'create' && args.blockedByTaskIds !== undefined) {
    throw new Error(
      'blockedByTaskIds is not supported for delegated tasks. Keep the task as a draft and run it explicitly when prerequisites are satisfied.'
    );
  }
  const unsupported = [
    'sequence',
    'trigger',
    'executionContext',
    'parameters',
    'arguments',
    'provider',
    'autoApproveTools',
    'requestedByEmail',
    'allowedNotificationRecipientEmails',
    'images',
    'imageUrl',
  ];
  if (unsupported.some(key => args[key] !== undefined)) {
    throw new Error(
      'Delegate an objective using name/description; execution and approval settings belong to the employee'
    );
  }
  const storage = container.resolve(FileStorageManager);
  const sourceDeviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  const workspace = await resolveWorkspaceScope(storage, {}, context);
  if (!workspace.workspaceId && args.action === 'continue') {
    const candidates: string[] = [];
    for (const reference of await listPackageReferences(storage)) {
      if (!reference.id) continue;
      try {
        const entries = await getManagedWorkspaceDeviceAssignments(storage, reference.id);
        const manager = resolveEmployeeActor(entries, context.agentId, sourceDeviceId);
        if (
          manager &&
          entries.some(
            entry =>
              entry.employeeId === args.employee_id &&
              entry.managerEmployeeId === manager.employeeId
          )
        )
          candidates.push(reference.id);
      } catch {
        /* Ignore non-managed package references. */
      }
    }
    if (candidates.length === 1)
      (workspace as { workspaceId?: string }).workspaceId = candidates[0];
  }
  if (!workspace.workspaceId)
    throw new Error('Employee delegation requires the originating company pack');
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, workspace.workspaceId);
  const manager = resolveEmployeeActor(assignments, context.agentId, sourceDeviceId);
  if (!manager) throw new Error('This agent is not assigned to the local employee laptop');
  const reports = assignments.filter(
    entry => entry.employeeId === args.employee_id && entry.managerEmployeeId === manager.employeeId
  );
  const peerReports = assignments.filter(
    entry =>
      entry.employeeId === args.employee_id &&
      Boolean(manager.managerEmployeeId) &&
      entry.managerEmployeeId === manager.managerEmployeeId &&
      entry.employeeId !== manager.employeeId
  );
  const peerCoordination =
    reports.length !== 1 &&
    peerReports.length === 1 &&
    isEmployeePeerCoordinationAction(String(args.action));
  const delegationManagerEmployeeId = peerCoordination
    ? manager.managerEmployeeId
    : manager.employeeId;
  if (peerCoordination && !delegationManagerEmployeeId)
    throw new Error('Teammate coordination requires a shared manager');
  if (reports.length !== 1 && !peerCoordination)
    throw new Error(
      peerReports.length === 1
        ? 'Teammates can create, continue, or read team tasks; other lifecycle changes stay with the manager'
        : 'The employee is not a direct report of this manager'
    );
  const employee = reports.length === 1 ? reports[0] : peerReports[0];
  const devices = normalizeRegisteredDeviceCatalog(registeredDevices).devices;
  const target = devices.find(
    entry =>
      entry.descriptor.deviceId === employee.primaryLaptopDeviceId &&
      entry.descriptor.kind === 'laptop' &&
      entry.workspaceIds.includes(workspace.workspaceId!)
  );
  if (!target || employee.primaryLaptopDeviceId === sourceDeviceId)
    throw new Error('Employee laptop assignment is unavailable');
  const employeeProfile = await getManagedWorkspaceAgent(
    storage,
    workspace.workspaceId,
    employee.agentId
  );
  if (!employeeProfile?.name) throw new Error('The code-owned employee profile is unavailable');
  const identity = readManagedDeviceIdentity(storage.userDataPath, sourceDeviceId);
  const requestId = createHash('sha256').update(context.id).digest('hex');
  let reference: EmployeeTaskReference;
  if (args.action === 'continue') {
    const requestedTaskId = snakeCaseActions.has(String(args.action)) ? args.task_id : args.taskId;
    if (typeof requestedTaskId !== 'string' && !peerCoordination) {
      const objective =
        typeof args.objective === 'string'
          ? args.objective.trim()
          : typeof args.employee_instructions === 'string'
            ? args.employee_instructions.trim()
            : typeof args.message === 'string'
              ? args.message.trim()
              : '';
      if (!objective) throw new Error('An objective is required to find an employee task');
      const candidates = rankEmployeeTaskReferences(
        await listOutboundReceipts(storage, context.agentId),
        objective,
        employee.employeeId
      );
      const top = candidates[0];
      const unambiguous = hasUnambiguousEmployeeTaskMatch(candidates);
      if (!unambiguous || args.send_follow_up === false) {
        const decision = unambiguous
          ? 'continued'
          : candidates.length > 0
            ? 'needs_review'
            : 'create_new';
        const selected = unambiguous ? top : undefined;
        return {
          content: [
            {
              type: 'text',
              text:
                decision === 'continued' && selected
                  ? `Matched existing employee task ${selected.ticketId ?? selected.taskId}: ${selected.name}`
                  : decision === 'needs_review'
                    ? 'Multiple employee tasks match this objective; choose an exact task identifier.'
                    : 'No matching unfinished employee task exists; create a new delegation.',
            },
          ],
          _meta: {
            ...(selected ? { employeeTask: selected.reference } : {}),
            result: {
              success: true,
              action: 'continue',
              decision,
              ...(selected
                ? {
                    selectedTaskId: selected.taskId,
                    ...(selected.ticketId ? { selectedTicketId: selected.ticketId } : {}),
                  }
                : {}),
              followUpQueued: false,
              candidates: candidates.map(({ reference: _reference, ...candidate }) => candidate),
              rationale:
                decision === 'continued'
                  ? 'One unfinished direct-report task matches the objective.'
                  : decision === 'needs_review'
                    ? 'More than one unfinished direct-report task matches the objective.'
                    : 'No unfinished direct-report task matches the objective.',
            },
          },
        };
      }
      args.task_id = top!.taskId;
    }
  }
  if (peerCoordination && args.action !== 'create') {
    const taskId = snakeCaseActions.has(String(args.action)) ? args.task_id : args.taskId;
    if (typeof taskId !== 'string')
      throw new Error('An exact task identifier is required to continue a teammate task');
    const canonicalTaskId = await resolveEmployeeTaskReceiptId(
      storage,
      context.agentId,
      taskId,
      employee.employeeId
    );
    if (snakeCaseActions.has(String(args.action))) args.task_id = canonicalTaskId;
    else args.taskId = canonicalTaskId;
    reference = {
      delegation: {
        version: 1,
        managerEmployeeId: delegationManagerEmployeeId!,
        employeeId: employee.employeeId,
        sourceDeviceId,
        targetDeviceId: employee.primaryLaptopDeviceId,
        workspaceId: workspace.workspaceId,
        agentId: employee.agentId,
        originSessionId: context.sessionId,
        employeeTaskId: canonicalTaskId,
        requestId,
      },
      parentTaskId: canonicalTaskId,
      employeeDisplayName: employeeProfile.name,
      peerCoordination: true,
      updatedAt: new Date().toISOString(),
    };
  } else if (args.action === 'create') {
    let requestedProjectId = args.project_id;
    if (requestedProjectId !== undefined) {
      if (peerCoordination || args.parentTaskId !== undefined || !safeId(requestedProjectId))
        throw new Error('Invalid Project creation scope');
      const project = await container.resolve(TaskService).getTaskForLifecycle(
        requestedProjectId,
        workspace.workspaceId
      );
      if (
        !project ||
        project.kind !== 'project' ||
        project.workspaceId !== workspace.workspaceId ||
        getTaskDefinitionAgentId(project) !== context.agentId
      ) {
        throw new Error('Manager-owned project not found in the assigned workspace');
      }
      requestedProjectId = project.id;
    }
    const callerSessionPath = path.join(
      storage.userDataPath,
      'agents',
      context.agentId,
      'sessions',
      context.sessionId
    );
    const callerConfig = readSessionConfig(callerSessionPath);
    const legacyManagerTaskId =
      typeof callerConfig?.taskId === 'string' ? callerConfig.taskId.trim() : '';
    if (isLegacyManagerInboxTask(callerConfig)) {
      const taskService = container.resolve(TaskService);
      const legacyManagerTask = await taskService.resolveTaskBySessionId(context.sessionId);
      if (legacyManagerTask?.id === legacyManagerTaskId) {
        await taskService.updateTask(legacyManagerTask.id, { chatSessionId: null });
      }
      await patchSessionConfigFile(path.join(callerSessionPath, 'session-config.json'), () => ({
        taskId: undefined,
        task_id: undefined,
      }));
    }
    const requester = callerConfig?.remoteAuth?.userEmail ?? callerConfig?.requestedByEmail;
    const requestedByEmail =
      typeof requester === 'string' ? requester.trim().toLowerCase() : undefined;
    const duplicate = findRecentDuplicateCreation(
      await listOutboundReceipts(storage, context.agentId),
      {
        employeeId: employee.employeeId,
        workspaceId: workspace.workspaceId,
        originSessionId: context.sessionId,
        requestId,
        name: String(args.name ?? ''),
        now: Date.now(),
      }
    );
    if (duplicate) {
      if ((duplicate.projectTaskId ?? undefined) !== requestedProjectId) {
        throw new Error('Existing delegation has a different Project association');
      }
      return {
        content: [
          {
            type: 'text',
            text: `Reused the matching delegation already being created for ${employeeProfile.name}: ${continuationLabel(duplicate)}`,
          },
        ],
        _meta: {
          employeeTask: duplicate,
          employeeTaskCreateDisposition: 'existing',
          result: {
            success: true,
            action: 'create',
            decision: 'continued',
            taskId: duplicate.delegation.employeeTaskId,
            ...(duplicate.delegation.canonicalTicketId
              ? { selectedTicketId: duplicate.delegation.canonicalTicketId }
              : {}),
            task: duplicate.latestResult?.task ?? {
              id: duplicate.delegation.employeeTaskId,
              name: continuationLabel(duplicate),
              status: referenceStatus(duplicate),
            },
          },
        },
      };
    }
    const employeeTaskId =
      'et-' +
      createHash('sha256')
        .update(
          JSON.stringify([
            workspace.workspaceId,
            delegationManagerEmployeeId,
            employee.employeeId,
            sourceDeviceId,
            employee.primaryLaptopDeviceId,
            employee.agentId,
            context.sessionId,
            requestId,
          ])
        )
        .digest('hex')
        .slice(0, 40);
    reference = {
      delegation: {
        version: 1,
        managerEmployeeId: delegationManagerEmployeeId!,
        employeeId: employee.employeeId,
        sourceDeviceId,
        targetDeviceId: employee.primaryLaptopDeviceId,
        workspaceId: workspace.workspaceId,
        agentId: employee.agentId,
        originSessionId: context.sessionId,
        employeeTaskId,
        requestId,
        ...(requestedByEmail ? { requestedByEmail } : {}),
      },
      employeeDisplayName: employeeProfile.name,
      ...(peerCoordination ? { peerCoordination: true } : {}),
      ...(typeof requestedProjectId === 'string' ? { projectTaskId: requestedProjectId } : {}),
      creationIntent: { arguments: creationInput(args, requestedProjectId as string | undefined) },
      handoff: {
        employee_id: employee.employeeId,
        employee_name: employeeProfile.name,
        task_id: employeeTaskId,
        ...(typeof args.name === 'string' ? { task_name: args.name } : {}),
        ...(typeof args.delegation_message === 'string'
          ? { message: args.delegation_message }
          : {}),
        admission_status: 'unknown',
        estimated_duration_minutes:
          typeof args.estimated_duration_minutes === 'number'
            ? args.estimated_duration_minutes
            : null,
        estimate_source: typeof args.estimated_duration_minutes === 'number' ? 'manager' : null,
      },
      updatedAt: new Date().toISOString(),
    };
    // A retry retains the original receipt, canonical ticket, and completed execution evidence.
    try {
      reference = await readEmployeeTaskReference(storage, context.agentId, employeeTaskId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    // Publish the recoverable identity before sending a mutating request.
    await saveEmployeeTaskReference(storage, context.agentId, reference);
  } else {
    const requestedTaskId = snakeCaseActions.has(String(args.action)) ? args.task_id : args.taskId;
    if (typeof requestedTaskId !== 'string')
      throw new Error('An exact task identifier is required for the delegated employee task');
    const taskId = await resolveEmployeeTaskReceiptId(
      storage,
      context.agentId,
      requestedTaskId,
      employee.employeeId
    );
    const managerAgentId = context.agentId;
    reference = await requireOutboundEmployeeTaskReference(
      () => readEmployeeTaskReference(storage, managerAgentId, taskId),
      taskId
    );
    const scope = reference.delegation;
    if (
      scope.managerEmployeeId !== manager.employeeId ||
      scope.employeeId !== employee.employeeId ||
      scope.sourceDeviceId !== sourceDeviceId ||
      scope.targetDeviceId !== employee.primaryLaptopDeviceId ||
      scope.workspaceId !== workspace.workspaceId ||
      scope.agentId !== employee.agentId
    ) {
      throw new Error('Employee task reference no longer matches the code-owned relationship');
    }
  }
  const managerProfile = await getManagedWorkspaceAgent(
    storage,
    workspace.workspaceId,
    manager.agentId
  );
  if (reference.handoff && managerProfile?.name) {
    reference.handoff = { ...reference.handoff, manager_name: managerProfile.name };
  }
  const taskService = container.resolve(TaskService);
  if (args.action === 'update' && args.parentTaskId !== undefined) {
    if (peerCoordination) throw new Error('Only the assigned manager may associate a project');
    if (args.parentTaskId !== null) {
      if (typeof args.parentTaskId !== 'string') throw new Error('Invalid project identifier');
      const project = await taskService.getTaskForLifecycle(
        args.parentTaskId,
        workspace.workspaceId
      );
      if (
        !project ||
        project.kind !== 'project' ||
        project.workspaceId !== workspace.workspaceId ||
        getTaskDefinitionAgentId(project) !== context.agentId
      ) {
        throw new Error('Manager-owned project not found in the assigned workspace');
      }
    }
  }
  if (!peerCoordination && args.action !== 'create') {
    const canonicalTask = await ensureCanonicalManagerTask(
      taskService,
      reference,
      context.agentId,
      args
    );
    await saveEmployeeTaskReference(storage, context.agentId, reference);
    if (args.action === 'run') {
      const blocked = await taskService.getIncompleteDependencyIds(canonicalTask);
      if (blocked.length) throw new Error('The canonical manager task has incomplete dependencies');
    }
  }
  if (args.action === 'continue' && args.send_follow_up === false) {
    const canonicalTask = await ensureCanonicalManagerTask(
      taskService,
      reference,
      context.agentId,
      args
    );
    return {
      content: [
        {
          type: 'text',
          text: `Matched existing employee task ${canonicalTask.ticketId ?? canonicalTask.id}: ${canonicalTask.name}`,
        },
      ],
      _meta: {
        employeeTask: reference,
        result: {
          success: true,
          action: 'continue',
          decision: 'continued',
          selectedTaskId: reference.delegation.employeeTaskId,
          ...(reference.delegation.canonicalTicketId
            ? { selectedTicketId: reference.delegation.canonicalTicketId }
            : {}),
          followUpQueued: false,
          candidates: [],
          rationale: 'The exact delegated task exists; no follow-up was requested.',
        },
      },
    };
  }
  const baseUrl = getPublicApiBaseUrl();
  const invoke = async (
    action: string,
    input: Record<string, unknown>,
    options: { deliveryRequestId?: string; creationRequestId?: string } = {}
  ) => {
    context.abortSignal?.throwIfAborted();
    const deliveryRequestId = options.deliveryRequestId ?? randomUUID();
    const payload = await signedManagedDeviceRequest({
      baseUrl,
      path: `/remote-access/api/agents/${encodeURIComponent(employee.agentId)}/tools/execute`,
      method: 'POST',
      deviceId: identity.deviceId,
      privateKey: identity.privateKey,
      body: {
        method: 'tools/call',
        params: {
          name: 'p1_task',
          arguments: {
            ...input,
            action,
          },
        },
        delegation: {
          ...reference.delegation,
          requestId: deliveryRequestId,
          ...((action === 'update' || action === 'create') && typeof input.parentTaskId === 'string'
            ? { projectParentTaskId: input.parentTaskId }
            : {}),
          ...(options.creationRequestId ? { creationRequestId: options.creationRequestId } : {}),
        },
      },
      timeoutMs: 45000,
      ...(context.abortSignal
        ? {
            fetchImpl: ((url, init) =>
              fetch(url, {
                ...init,
                signal: AbortSignal.any([
                  context.abortSignal!,
                  ...(init?.signal ? [init.signal] : []),
                ]),
              })) as typeof fetch,
          }
        : {}),
    });
    if (payload.error)
      throw new Error(`Employee task request failed: ${JSON.stringify(payload.error)}`);
    const result = payload.result as CallToolResult;
    if (!result || !Array.isArray(result.content))
      throw new Error('Invalid employee task response');
    return result;
  };
  const permitted =
    args.action === 'create'
      ? creationFields
      : args.action === 'run'
        ? ['taskId', 'focus', 'message']
        : args.action === 'update'
          ? ['taskId', 'name', 'description', 'status', 'priority', 'complexity', 'parentTaskId']
          : args.action === 'resume'
            ? ['task_id', 'run_id']
            : args.action === 'pause_until'
              ? ['task_id', 'run_id', 'session_id', 'reason', 'condition', 'resource']
              : args.action === 'continue'
                ? [
                    'task_id',
                    'run_id',
                    'session_id',
                    'objective',
                    'message',
                    'user_summary',
                    'employee_instructions',
                    'focus',
                    'send_follow_up',
                  ]
                : ['taskId', 'runId', 'limit'];
  const input = Object.fromEntries(
    permitted.filter(key => args[key] !== undefined).map(key => [key, args[key]])
  );
  if (args.action === 'create' && reference.projectTaskId)
    input.parentTaskId = reference.projectTaskId;
  else if (args.action === 'create' && reference.parentTaskId)
    input.parentTaskId = reference.parentTaskId;
  if (args.action === 'run' && needsCreationIdentityReconciliation(reference)) {
    const readRequestId = randomUUID();
    const verified = await invoke(
      'get',
      { taskId: reference.delegation.employeeTaskId },
      { deliveryRequestId: readRequestId }
    );
    reference = reconcileCreationIdentity(
      reference,
      verified,
      context.agentId,
      readRequestId,
      new Date().toISOString()
    );
    await saveEmployeeTaskReference(storage, context.agentId, reference);
  }
  let result: CallToolResult;
  let recovered = false;
  if (args.action === 'run' && !reference.creationIntent?.confirmedAt) {
    await recoverCreationIntent(storage, context.agentId, reference);
    let creationResult: CallToolResult;
    try {
      // Reuse the original creation identity. Destination replay claims remain intact:
      // an already consumed mutation can only be recovered by reading its task.
      creationResult = await invoke('create', reference.creationIntent!.arguments, {
        creationRequestId: employeeTaskCreationRequestId(reference.delegation),
      });
    } catch (creationError) {
      context.abortSignal?.throwIfAborted();
      try {
        creationResult = await invoke('get', { taskId: reference.delegation.employeeTaskId });
      } catch (recoveryError) {
        throw new Error(
          `Employee task creation failed and exact recovery read also failed. Create: ${
            creationError instanceof Error ? creationError.message : String(creationError)
          }. Recovery: ${
            recoveryError instanceof Error ? recoveryError.message : String(recoveryError)
          }`
        );
      }
    }
    if (creationResult.isError) return creationResult;
    assertEmployeeTaskCreationIdentity(creationResult, reference.delegation.employeeTaskId);
    adoptEmployeeCreatedTicket(creationResult, reference);
    reference.creationIntent!.confirmedAt = new Date().toISOString();
    await saveEmployeeTaskReference(storage, context.agentId, reference);
  }
  const continuationRequestId = args.action === 'continue' ? randomUUID() : undefined;
  try {
    result = await invoke(
      String(args.action),
      input,
      args.action === 'create'
        ? { creationRequestId: employeeTaskCreationRequestId(reference.delegation) }
        : continuationRequestId
          ? { deliveryRequestId: continuationRequestId }
          : undefined
    );
  } catch (error) {
    context.abortSignal?.throwIfAborted();
    if (!['create', 'run', 'update'].includes(String(args.action)) ||
      (args.action === 'update' && args.parentTaskId === undefined)) throw error;
    // Never repeat a mutation. Read the preallocated task after an ambiguous response.
    try {
      result = await invoke('get', { taskId: reference.delegation.employeeTaskId });
    } catch (recoveryError) {
      throw new Error(
        `Employee task ${String(args.action)} failed and exact recovery read also failed. Operation: ${
          error instanceof Error ? error.message : String(error)
        }. Recovery: ${
          recoveryError instanceof Error ? recoveryError.message : String(recoveryError)
        }`
      );
    }
    recovered = true;
  }
  const outcome = result._meta?.result;
  if (args.action === 'create' && !result.isError && reference.creationIntent) {
    // A signed response is not proof that execution retained delegation scope.
    assertEmployeeTaskCreationIdentity(result, reference.delegation.employeeTaskId);
    adoptEmployeeCreatedTicket(result, reference);
    reference.creationIntent.confirmedAt = new Date().toISOString();
  }
  if (args.action === 'create' && reference.projectTaskId && !result.isError &&
    !confirmsEmployeeProjectAssociation(result, {
      taskId: reference.delegation.employeeTaskId,
      workspaceId: workspace.workspaceId,
      parentTaskId: reference.projectTaskId,
      action: recovered ? 'get' : 'run',
    })) {
    throw new Error('Employee did not confirm the exact Project association on creation');
  }
  if (outcome && typeof outcome === 'object' && !Array.isArray(outcome)) {
    reference.latestResult = outcome as Record<string, unknown>;
    const returnedTask = (outcome as Record<string, unknown>).task;
    const returnedStatus =
      (outcome as Record<string, unknown>).status ??
      (returnedTask && typeof returnedTask === 'object'
        ? (returnedTask as Record<string, unknown>).status
        : undefined);
    if (!result.isError && typeof returnedStatus === 'string') {
      reference.lastKnownStatus = { status: returnedStatus, observedAt: new Date().toISOString() };
    }
    if (reference.handoff && !result.isError) {
      const state = resolveEmployeeHandoffState(
        typeof (outcome as Record<string, unknown>).action === 'string'
          ? String((outcome as Record<string, unknown>).action)
          : String(args.action),
        outcome as Record<string, unknown>,
        recovered
      );
      // A task-only read cannot replace an observed run state with lifecycle "active".
      if (
        state.admission_status !== 'unknown' ||
        args.action === 'create' ||
        args.action === 'run'
      ) {
        Object.assign(reference.handoff, state);
      }
    }
  }
  if (args.action === 'update' && args.parentTaskId !== undefined) {
    const associationFailure = employeeProjectAssociationFailure(result, {
      taskId: reference.delegation.employeeTaskId,
      workspaceId: workspace.workspaceId,
      parentTaskId: args.parentTaskId === null ? null : String(args.parentTaskId),
      action: recovered ? 'get' : 'update',
    });
    if (associationFailure) {
      throw new Error(`Employee did not confirm the exact Project association on its task (${associationFailure})`);
    }
    const projectTaskId = args.parentTaskId === null ? undefined : String(args.parentTaskId);
    await taskService.updateTask(reference.delegation.employeeTaskId, {
      parentTaskId: projectTaskId ?? null,
    });
    reference.projectTaskId = projectTaskId ?? null;
  }
  if (
    args.action === 'continue' &&
    !result.isError &&
    continuationRequestId &&
    typeof args.run_id === 'string' &&
    typeof args.session_id === 'string'
  ) {
    reference.managerContinuation = {
      version: 1,
      managerSessionId: context.sessionId,
      employeeRunId: args.run_id,
      employeeSessionId: args.session_id,
      requestId: continuationRequestId,
      recordedAt: new Date().toISOString(),
    };
  }
  reference.updatedAt = new Date().toISOString();
  if (!peerCoordination || args.action === 'create') {
    await saveEmployeeTaskReference(storage, context.agentId, reference);
    if (!peerCoordination && !result.isError)
      await syncCanonicalManagerTaskResult(
        container.resolve(TaskService),
        reference,
        context.agentId
      );
  }
  return {
    ...result,
    content: [
      {
        type: 'text',
        text: `${reference.employeeDisplayName}: ${recovered ? 'Recovered current task state after an unconfirmed response. ' : ''}`,
      },
      ...(Array.isArray(result.content) ? result.content : []),
    ],
    _meta: { ...result._meta, employeeTask: reference },
  };
}

export async function refreshEmployeeTaskReference(
  employeeId: string,
  employeeTaskId: string,
  context: ToolExecutionContext
): Promise<EmployeeTaskReference> {
  const result = await executeEmployeeTaskOperation(
    { action: 'get', employee_id: employeeId, taskId: employeeTaskId },
    context
  );
  if (result.isError) throw new Error('Unable to refresh the delegated task before file transfer');
  return result._meta!.employeeTask as EmployeeTaskReference;
}
