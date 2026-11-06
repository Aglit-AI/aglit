import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { performDeferredEmployeeRunRead } from './employee-task-deferred-read';
import {
  listOutboundReceipts,
  readEmployeeTaskReference,
  saveEmployeeTaskReference,
  reserveEmployeeRunRead,
  markEmployeeRunReadAttempted,
  clearEmployeeRunRead,
  resolveEmployeeTaskReceiptId,
  isEmployeeTaskReceiptId,
  safeEmployeeReferenceId as safeId,
  type EmployeeTaskReference,
} from './employee-task-receipts';
export {
  readEmployeeTaskReference,
  saveEmployeeTaskReference,
  resolveEmployeeTaskReceiptId,
  isEmployeeTaskReceiptId,
  employeeTaskIdFromResolvedTask,
  type EmployeeTaskReference,
} from './employee-task-receipts';
import { resolveEmployeeActor } from './employee-directory';
import { employeeTaskSessionRequester } from './employee-task-session-requester';
export { listManagedEmployees, getManagedEmployeeComputerLoad } from './employee-directory';
import { createHash, randomUUID } from 'node:crypto';
import { resolveEmployeeHandoffState } from './employee-task-handoff-state';
import {
  needsCreationIdentityReconciliation,
  reconcileCreationIdentity,
} from './employee-task-creation-reconciliation';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import type { CallToolResult, Task } from '@aglit-ai/types';
import type { EmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import {
  employeeTaskCreationRequestId,
  isEmployeePeerCoordinationAction,
} from '@aglit-ai/types/employee-task-delegation';
import {
  readManagedDeviceIdentity,
  signedManagedDeviceRequest,
} from '@aglit-ai/crypto/managed-device-request';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { FileStorageManager } from '../core/file-storage-manager';
import { RemoteAccessService } from '../remote/remote-access-service';
import { resolveMessageOrigin } from '../chat/message-origin-runtime';
import { buildTaskMessagePresentation } from '../chat/task-message-presentation';
import { TaskService } from '../task/task-service';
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
import {
  confirmsEmployeeProjectAssociation,
  employeeProjectAssociationFailure,
} from './employee-project-association-result';
import { readSessionConfig } from '../chat/chat-history-service';
import { patchSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { isLegacyManagerInboxTask } from '../chat/legacy-manager-inbox';
import {
  continuationLabel,
  findRecentDuplicateCreation,
  hasUnambiguousEmployeeTaskMatch,
  rankEmployeeTaskReferences,
  referenceStatus,
} from './employee-task-reference-matching';

const allowedActions = new Set([
  'create',
  'run',
  'get',
  'get_run',
  'list_runs',
  'update',
  'cancel',
  'resume',
  'pause_until',
  'continue',
  'list_pending_approvals',
  'approve_pending_tool',
  'reject_pending_tool',
]);
const snakeCaseActions = new Set([
  'resume',
  'pause_until',
  'continue',
  'list_pending_approvals',
  'approve_pending_tool',
  'reject_pending_tool',
]);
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

/** Migrate pre-intent receipts only from the exact audited originating execution. */
async function recoverCreationIntent(
  storage: FileStorageManager,
  managerEmployeeId: string,
  reference: EmployeeTaskReference
) {
  if (reference.creationIntent) return;
  const scope = reference.delegation;
  if (!safeId(scope.originSessionId)) throw new Error('Invalid delegation origin');
  const directory = employeeStoragePath(storage.userDataPath, managerEmployeeId, 'sessions', scope.originSessionId, 'tool-use');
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
    typeof args.name !== 'string'
  ) {
    throw new Error('The audited creation intent does not match the delegated task');
  }
  reference.creationIntent = { arguments: creationInput(args, reference.parentTaskId) };
  await saveEmployeeTaskReference(storage, managerEmployeeId, reference);
}

/** Admission used by the provider lifecycle guard before permitting manager controls. */
export async function authorizeEmployeeTaskControl(
  args: Record<string, unknown>,
  context?: ToolExecutionContext
): Promise<void> {
  if (!context?.employeeId || !context.sessionId || !safeId(args.employee_id))
    throw new Error('Manager context is required');
  const storage = container.resolve(FileStorageManager);
  const workspace = await resolveWorkspaceScope(storage, {}, context);
  if (!workspace.workspaceId) throw new Error('Manager pack is required');
  const sourceDeviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const taskId = snakeCaseActions.has(String(args.action)) ? args.task_id : args.taskId;
  if (typeof taskId !== 'string') throw new Error('An exact delegated task is required');
  const assignments = await getManagedWorkspaceDeviceAssignments(
    storage,
    workspace.workspaceId,
    sourceDeviceId
  );
  const manager = resolveEmployeeActor(assignments, context.employeeId, sourceDeviceId);
  const report = assignments.find(entry => entry.employeeId === args.employee_id);
  if (!manager || !report?.primaryLaptopDeviceId || !report.primaryLaptopPublicKey)
    throw new Error('Both employees require assigned task computers in the authenticated team');
}

/** The target retains its real task/run state; the manager stores only a linked receipt. */
export async function executeEmployeeTaskOperation(
  args: Record<string, unknown>,
  context?: ToolExecutionContext,
  readOptions?: { deadlineAt: number }
): Promise<CallToolResult> {
  if (!allowedActions.has(String(args.action)) || !safeId(args.employee_id)) {
    throw new Error(
      'employee_id is supported only for delegated task creation, status, follow-up, priority, pause, and resume'
    );
  }
  if (!context?.id || !safeId(context.employeeId) || !safeId(context.sessionId)) {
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
  const sourceDeviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const workspace = await resolveWorkspaceScope(storage, {}, context);
  if (!workspace.workspaceId && args.action === 'continue') {
    const candidates: string[] = [];
    for (const reference of await listPackageReferences(storage)) {
      if (!reference.id) continue;
      try {
        const entries = await getManagedWorkspaceDeviceAssignments(
          storage,
          reference.id,
          sourceDeviceId
        );
        const manager = resolveEmployeeActor(entries, context.employeeId, sourceDeviceId);
        if (manager && entries.some(entry => entry.employeeId === args.employee_id))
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
  const assignments = await getManagedWorkspaceDeviceAssignments(
    storage,
    workspace.workspaceId,
    sourceDeviceId
  );
  const manager = resolveEmployeeActor(assignments, context.employeeId, sourceDeviceId);
  if (!manager) throw new Error('This agent is not assigned to the local employee laptop');
  const reports = assignments.filter(entry => entry.employeeId === args.employee_id);
  const peerReports = assignments.filter(
    entry => entry.employeeId === args.employee_id && entry.employeeId !== manager.employeeId
  );
  const peerCoordination =
    peerReports.length === 1 &&
    isEmployeePeerCoordinationAction(String(args.action)) &&
    (args.action === 'create' || typeof (args.task_id ?? args.taskId) === 'string');
  const delegationManagerEmployeeId = manager.employeeId;
  if (peerCoordination && !delegationManagerEmployeeId)
    throw new Error('Workspace coordination requires an assigned sender');
  if (reports.length !== 1 && !peerCoordination)
    throw new Error(
      peerReports.length === 1
        ? 'Use an exact existing team task identifier'
        : 'The employee is not assigned to the authenticated workspace'
    );
  const employee = reports.length === 1 ? reports[0] : peerReports[0];
  const targetDeviceId = employee.primaryLaptopDeviceId;
  const targetPublicKey = employee.primaryLaptopPublicKey;
  if (!targetDeviceId || !targetPublicKey)
    throw new Error('Employee task computer assignment is unavailable');
  const employeeProfile = await getManagedWorkspaceAgent(
    storage,
    workspace.workspaceId,
    employee.employeeId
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
        await listOutboundReceipts(storage, context.employeeId),
        objective,
        employee.employeeId,
        {
          sessionId: typeof args.session_id === 'string' ? args.session_id : undefined,
          runId: typeof args.run_id === 'string' ? args.run_id : undefined,
        }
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
  const callerSessionPath = employeeStoragePath(storage.userDataPath, context.employeeId, 'sessions', context.sessionId);
  const callerConfig = readSessionConfig(callerSessionPath);
  const requestedByEmail = employeeTaskSessionRequester(callerConfig);
  const coordinationOnly =
    args.action !== 'create' && isEmployeePeerCoordinationAction(String(args.action));
  if (coordinationOnly) {
    const taskId = snakeCaseActions.has(String(args.action)) ? args.task_id : args.taskId;
    if (typeof taskId !== 'string')
      throw new Error('An exact task identifier is required to continue a teammate task');
    // Standups and employee-owned tasks have normal UUIDs, not manager outbound receipts.
    // Only coordination reaches this branch; the signed recipient boundary proves ownership.
    if (!safeId(taskId)) throw new Error('Use the exact task ID returned by the owning employee');
    const canonicalTaskId = taskId;
    if (snakeCaseActions.has(String(args.action))) args.task_id = canonicalTaskId;
    else args.taskId = canonicalTaskId;
    reference = {
      delegation: {
        version: 1,
        managerEmployeeId: delegationManagerEmployeeId!,

        sourceDeviceId,
        targetDeviceId: targetDeviceId,
        employeeId: employee.employeeId,
        originSessionId: context.sessionId,
        employeeTaskId: canonicalTaskId,
        requestId,
        ...(requestedByEmail ? { requestedByEmail } : {}),
      },
      parentTaskId: canonicalTaskId,
      employeeDisplayName: employeeProfile.name,
      peerCoordination: true,
      updatedAt: new Date().toISOString(),
    };
  } else if (args.action === 'create') {
    let requestedProjectId = args.project_id;
    if (requestedProjectId !== undefined) {
      if (args.parentTaskId !== undefined || !safeId(requestedProjectId))
        throw new Error('Invalid Project creation scope');
      const project = await container
        .resolve(TaskService)
        .getTaskForLifecycle(requestedProjectId, workspace.workspaceId);
      if (!project || project.kind !== 'project') {
        throw new Error('Manager-owned project not found in the assigned workspace');
      }
      requestedProjectId = project.id;
    }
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
    const duplicate = findRecentDuplicateCreation(
      await listOutboundReceipts(storage, context.employeeId),
      {
        employeeId: employee.employeeId,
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
    const employeeTaskId = randomUUID();
    reference = {
      delegation: {
        version: 1,
        managerEmployeeId: delegationManagerEmployeeId!,

        sourceDeviceId,
        targetDeviceId: targetDeviceId,
        employeeId: employee.employeeId,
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
      reference = await readEmployeeTaskReference(storage, context.employeeId, employeeTaskId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    // Publish the recoverable identity before sending a mutating request.
    await saveEmployeeTaskReference(storage, context.employeeId, reference);
  } else {
    throw new Error('Unsupported team task operation');
  }
  const managerProfile = await getManagedWorkspaceAgent(
    storage,
    workspace.workspaceId,
    manager.employeeId
  );
  if (reference.handoff && managerProfile?.name) {
    reference.handoff = { ...reference.handoff, manager_name: managerProfile.name };
  }
  const taskService = container.resolve(TaskService);
  if (args.action === 'update' && args.parentTaskId !== undefined) {
    if (args.parentTaskId !== null) {
      if (typeof args.parentTaskId !== 'string') throw new Error('Invalid project identifier');
      const project = await taskService.getTaskForLifecycle(
        args.parentTaskId,
        workspace.workspaceId
      );
      if (!project || project.kind !== 'project') {
        throw new Error('Manager-owned project not found in the assigned workspace');
      }
    }
  }
  if (!peerCoordination && !coordinationOnly && args.action !== 'create') {
    const canonicalTask = await ensureCanonicalManagerTask(
      taskService,
      reference,
      context.employeeId,
      args
    );
    await saveEmployeeTaskReference(storage, context.employeeId, reference);
    if (args.action === 'run') {
      const blocked = await taskService.getIncompleteDependencyIds(canonicalTask);
      if (blocked.length) throw new Error('The canonical manager task has incomplete dependencies');
    }
  }
  if (!coordinationOnly && args.action === 'continue' && args.send_follow_up === false) {
    const canonicalTask = await ensureCanonicalManagerTask(
      taskService,
      reference,
      context.employeeId,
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
    options: { deliveryRequestId?: string; creationRequestId?: string; timeoutMs?: number } = {}
  ) => {
    context.abortSignal?.throwIfAborted();
    const deliveryRequestId = options.deliveryRequestId ?? randomUUID();
    const senderOrigin = ['create', 'continue', 'run'].includes(action)
      ? await resolveMessageOrigin(context, identity.deviceId)
      : undefined;
    const { senderOrigin: _previousSenderOrigin, ...delegationScope } = reference.delegation;
    const payload = await signedManagedDeviceRequest({
      baseUrl,
      path: `/remote-access/api/agents/${encodeURIComponent(employee.employeeId)}/tools/execute`,
      method: 'POST',
      deviceId: identity.deviceId,
      privateKey: identity.privateKey,
      targetPublicKey: targetPublicKey,
      targetDeviceId: targetDeviceId,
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
          ...delegationScope,
          ...(senderOrigin ? { senderOrigin } : {}),
          requestId: deliveryRequestId,
          ...((action === 'update' || action === 'create') && typeof input.parentTaskId === 'string'
            ? { projectParentTaskId: input.parentTaskId }
            : {}),
          ...(options.creationRequestId ? { creationRequestId: options.creationRequestId } : {}),
        },
      },
      timeoutMs: options.timeoutMs ?? 45000,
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
  const readExactResult = async (runId: string, toolExecutionId: string, timeoutMs = 30000) => {
    context.abortSignal?.throwIfAborted();
    if (timeoutMs <= 0) return null;
    const payload = await signedManagedDeviceRequest({
      baseUrl,
      path: `/remote-access/api/agents/${encodeURIComponent(employee.employeeId)}/tools/execute`,
      method: 'POST',
      deviceId: identity.deviceId,
      privateKey: identity.privateKey,
      targetPublicKey: targetPublicKey,
      targetDeviceId: targetDeviceId,
      body: {
        method: 'employee/result',
        delegation: { ...reference.delegation, requestId: randomUUID() },
        taskId: reference.delegation.employeeTaskId,
        runId,
        toolExecutionId,
      },
      timeoutMs,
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
      throw new Error(`Employee exact result read failed: ${JSON.stringify(payload.error)}`);
    const exact = payload.result as {
      status?: string;
      toolExecutionId?: string;
      response?: CallToolResult;
    } | undefined;
    if (!exact || exact.toolExecutionId !== toolExecutionId ||
      !['pending', 'completed', 'failed'].includes(exact.status ?? ''))
      throw new Error('Invalid employee exact result response');
    if (exact.status === 'pending') return null;
    if (!exact.response || !Array.isArray(exact.response.content))
      throw new Error('Employee exact result has no tool response');
    return exact.response;
  };
  const permitted = [
    'list_pending_approvals',
    'approve_pending_tool',
    'reject_pending_tool',
  ].includes(String(args.action))
    ? ['task_id', 'session_id', 'tool_execution_id', 'reason', 'limit']
    : args.action === 'create'
      ? creationFields
      : args.action === 'run'
        ? ['taskId', 'focus', 'message']
        : args.action === 'cancel'
          ? ['taskId']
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
  if (args.action === 'cancel') input.x_aglit_ai_tool_reason = args.reason;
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
      context.employeeId,
      readRequestId,
      new Date().toISOString()
    );
    await saveEmployeeTaskReference(storage, context.employeeId, reference);
  }
  let result: CallToolResult;
  let recovered = false;
  if (args.action === 'run' && !coordinationOnly && !reference.creationIntent?.confirmedAt) {
    await recoverCreationIntent(storage, context.employeeId, reference);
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
    await saveEmployeeTaskReference(storage, context.employeeId, reference);
  }
  const continuationRequestId = args.action === 'continue' ? randomUUID() : undefined;
  const runRequestId = args.action === 'run'
    ? createHash('sha256').update(`employee-run:${context.id}`).digest('hex')
    : undefined;
  const runId = args.action === 'get_run' && typeof args.runId === 'string' ? args.runId : null;
  const runReadDeadlineAt = runId ? Math.min(Date.now() + 45000, readOptions?.deadlineAt ?? Infinity) : undefined;
  const reservedRead = runId
    ? await reserveEmployeeRunRead(storage, context.employeeId, reference, runId)
    : undefined;
  const readExecutionId = reservedRead?.toolExecutionId;
  const readOwnerEmployeeId = context.employeeId;
  if (runId && reservedRead && runReadDeadlineAt) {
    result = await performDeferredEmployeeRunRead<CallToolResult>({
      existing: reservedRead.existing,
      deadlineAt: runReadDeadlineAt,
      executionId: reservedRead.toolExecutionId,
      invoke: async timeoutMs => {
        const ownsAttempt = await markEmployeeRunReadAttempted(storage, readOwnerEmployeeId, reference, reservedRead.toolExecutionId, runReadDeadlineAt);
        if (!ownsAttempt) return readExactResult(runId, reservedRead.toolExecutionId, Math.max(0, runReadDeadlineAt - Date.now()));
        // The durable attempted claim precedes this one SDK invocation. From here
        // every failure is uncertain and retains this exact execution for recovery.
        const remaining = Math.min(timeoutMs, runReadDeadlineAt - Date.now());
        if (remaining <= 0) return null; // Preserve the claimed ID; never dispatch beyond the page budget.
        return invoke('get_run', input, {
          deliveryRequestId: reservedRead.toolExecutionId,
          timeoutMs: remaining,
        });
      },
      readExact: timeoutMs => readExactResult(runId, reservedRead.toolExecutionId, timeoutMs),
      throwIfAborted: () => context.abortSignal?.throwIfAborted(),
    }) as CallToolResult;
  } else try {
    result = await invoke(
      String(args.action),
      input,
      args.action === 'create'
        ? { creationRequestId: employeeTaskCreationRequestId(reference.delegation) }
        : continuationRequestId
          ? { deliveryRequestId: continuationRequestId }
          : runRequestId
            ? { deliveryRequestId: runRequestId }
            : undefined
    );
  } catch (error) {
    context.abortSignal?.throwIfAborted();
    if (runRequestId) {
      // The destination uses this signed request ID as the durable run ID. Read
      // that exact run after an uncertain transport result; a different run on
      // the task may belong to another caller and cannot prove this dispatch.
      let observed: CallToolResult;
      try {
        observed = await invoke('get_run', {
          taskId: reference.delegation.employeeTaskId,
          runId: runRequestId,
        });
      } catch {
        throw new Error('Employee run response was lost and the exact execution receipt is unavailable; inspect the existing task before retrying');
      }
      const observedOutcome = observed._meta?.result as Record<string, unknown> | undefined;
      const runValue = observedOutcome?.run;
      const run = runValue && typeof runValue === 'object' && !Array.isArray(runValue)
        ? runValue as Record<string, unknown>
        : undefined;
      if (observed.isError || run?.id !== runRequestId ||
          run.taskId !== reference.delegation.employeeTaskId ||
          typeof run.chatSessionId !== 'string' || !run.chatSessionId) {
        throw new Error('Employee run response was lost and the exact execution receipt is unavailable; inspect the existing task before retrying');
      }
      result = {
        ...observed,
        content: [
          { type: 'text', text: 'Recovered the exact employee run after a lost dispatch response.' },
          ...observed.content,
        ],
        _meta: {
          ...observed._meta,
          result: {
            success: true,
            action: 'run',
            status: typeof run.status === 'string' ? run.status : 'started',
            taskId: reference.delegation.employeeTaskId,
            runId: runRequestId,
            sessionId: run.chatSessionId,
            run,
            ...(observedOutcome?.durable_state
              ? { durable_state: observedOutcome.durable_state }
              : {}),
            recoveredFromUncertainDispatch: true,
          },
        },
      };
      recovered = true;
    } else {
      if (
        !['create', 'run', 'update'].includes(String(args.action)) ||
        (args.action === 'update' && args.parentTaskId === undefined)
      )
        throw error;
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
  }
  if (runId && readExecutionId) {
    if (!result) {
      return {
        content: [{ type: 'text', text: `Employee get_run execution ${readExecutionId} is still pending; exact recovery will use this same execution.` }],
        _meta: { result: { action: 'get_run', status: 'pending', toolExecutionId: readExecutionId } },
      };
    }
    await clearEmployeeRunRead(storage, context.employeeId, reference, readExecutionId);
  }
  const outcome = result._meta?.result;
  if (args.action === 'create' && !result.isError && reference.creationIntent) {
    // A signed response is not proof that execution retained delegation scope.
    assertEmployeeTaskCreationIdentity(result, reference.delegation.employeeTaskId);
    adoptEmployeeCreatedTicket(result, reference);
    reference.creationIntent.confirmedAt = new Date().toISOString();
  }
  if (
    args.action === 'create' &&
    reference.projectTaskId &&
    !result.isError &&
    !confirmsEmployeeProjectAssociation(result, {
      taskId: reference.delegation.employeeTaskId,
      parentTaskId: reference.projectTaskId,
      action: recovered ? 'get' : 'run',
    })
  ) {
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
      parentTaskId: args.parentTaskId === null ? null : String(args.parentTaskId),
      action: recovered ? 'get' : 'update',
    });
    if (associationFailure) {
      throw new Error(
        `Employee did not confirm the exact Project association on its task (${associationFailure})`
      );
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
  let canonicalManagerTask: Task | undefined;
  if ((!peerCoordination && !coordinationOnly) || args.action === 'create') {
    const hasAcceptanceEvidence =
      (reference.latestResult?.task as Partial<Task> | undefined)?.acceptanceEvidence !== undefined;
    if (hasAcceptanceEvidence && (peerCoordination || result.isError))
      throw new Error('Acceptance evidence requires a successful manager delegation response');
    // Preserve ordinary dispatch receipt durability; evidence must validate before any receipt write.
    if (!hasAcceptanceEvidence)
      await saveEmployeeTaskReference(storage, context.employeeId, reference);
    if (!peerCoordination && !result.isError)
      canonicalManagerTask = await syncCanonicalManagerTaskResult(
        container.resolve(TaskService),
        reference,
        context.employeeId
      );
    if (hasAcceptanceEvidence) await saveEmployeeTaskReference(storage, context.employeeId, reference);
  }
  const continuationOutcome = outcome as Record<string, unknown> | undefined;
  const continuationTicketId =
    continuationOutcome?.selectedTaskId === reference.delegation.employeeTaskId &&
    typeof continuationOutcome.selectedTicketId === 'string'
      ? continuationOutcome.selectedTicketId
      : reference.delegation.canonicalTicketId;
  const employeeSessionId =
    canonicalManagerTask?.delegatedExecution?.sessionId ??
    (typeof continuationOutcome?.selectedChatSessionId === 'string'
      ? continuationOutcome.selectedChatSessionId
      : undefined);
  const navigation =
    !result.isError && employeeSessionId
      ? {
          kind: 'chat' as const,
          path: `/devices/${encodeURIComponent(reference.delegation.targetDeviceId)}/chats/${encodeURIComponent(employeeSessionId)}`,
          sessionId: employeeSessionId,
          employeeId: reference.delegation.employeeId,
          deviceId: reference.delegation.targetDeviceId,
        }
      : undefined;
  const messagePresentation =
    args.action === 'continue' &&
    !result.isError &&
    continuationOutcome?.followUpQueued === true &&
    managerProfile?.name &&
    employeeSessionId
      ? buildTaskMessagePresentation(
          { kind: 'agent', id: manager.employeeId, displayName: managerProfile.name },
          {
            kind: 'task',
            title: reference.handoff?.task_name ?? 'Task',
            ticketId: continuationTicketId ?? canonicalManagerTask?.ticketId,
            sessionId: employeeSessionId,
            employeeId: reference.delegation.employeeId,
            deviceId: reference.delegation.targetDeviceId,
          },
          args.user_summary ?? args.message ?? args.objective,
          reference.employeeDisplayName
        )
      : {};
  return {
    ...result,
    content: [
      {
        type: 'text',
        text: `${reference.employeeDisplayName}: ${recovered ? 'Recovered current task state after an unconfirmed response. ' : ''}`,
      },
      ...(Array.isArray(result.content) ? result.content : []),
    ],
    _meta: {
      ...result._meta,
      employeeTask: reference,
      ...(navigation ? { navigation } : {}),
      ...messagePresentation,
    },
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
