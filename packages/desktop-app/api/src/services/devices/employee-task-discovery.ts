import { createHash, randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import {
  parseEmployeeTaskDiscoveryRequest,
  hasEmployeeTaskHost,
  isEmployeeTaskDiscoveryAuthorized,
  isEmployeeDelegationId,
  type EmployeeTaskDiscoveryRequest,
  type EmployeeTaskDiscoveryQuery,
} from '@aglit-ai/types/employee-task-delegation';
import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import {
  readManagedDeviceIdentity,
  signedManagedDeviceRequest,
} from '@aglit-ai/crypto/managed-device-request';
import { managedRuntimeCatalog as registeredDevices } from '../core/managed-runtime-data';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { FileStorageManager } from '../core/file-storage-manager';
import { RemoteAccessService } from '../remote/remote-access-service';
import {
  getManagedWorkspaceDeviceAssignments,
  getManagedWorkspaceAgent,
} from '../workspace/workspace-service';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { resolveEmployeeActor } from './employee-directory';
import { customerPhoneScope } from './customer-phone-scope';
import { EmployeeManagementService } from '../agent/employee-management-service';

const catalog = normalizeRegisteredDeviceCatalog(registeredDevices);
const taskFields = [
  'task_id',
  'ticket_id',
  'name',
  'status',
  'employee_id',
  'parent_id',
  'kind',
  'updated_at',
  'chat_session_id',
  'run_id',
  'run_state',
  'run_is_active',
  'run_availability',
  'run_reason',
] as const;
const validTask = (task: Record<string, unknown>, employeeId: string): boolean =>
  Boolean(task) &&
  typeof task === 'object' &&
  !Array.isArray(task) &&
  isEmployeeDelegationId(task.task_id) &&
  task.employee_id === employeeId &&
  typeof task.name === 'string' &&
  task.name.length <= 20000 &&
  typeof task.ticket_id === 'string' &&
  (task.ticket_id === '' || /^[A-Z][A-Z0-9]*-[1-9][0-9]*$/.test(task.ticket_id)) &&
  typeof task.status === 'string' &&
  ['draft', 'active', 'paused', 'completed'].includes(task.status) &&
  typeof task.kind === 'string' &&
  ['task', 'project'].includes(task.kind) &&
  Number.isSafeInteger(task.updated_at) &&
  (task.parent_id === '' || isEmployeeDelegationId(task.parent_id)) &&
  (task.chat_session_id === '' ||
    task.chat_session_id === null ||
    isEmployeeDelegationId(task.chat_session_id)) &&
  (task.run_id === null || isEmployeeDelegationId(task.run_id)) &&
  (task.run_state === null ||
    (typeof task.run_state === 'string' &&
      [
        'waiting',
        'starting',
        'running',
        'paused',
        'succeeded',
        'failed',
        'cancelled',
        'unavailable',
      ].includes(task.run_state))) &&
  typeof task.run_is_active === 'boolean' &&
  ['available', 'unavailable'].includes(String(task.run_availability)) &&
  (!['running', 'starting'].includes(String(task.run_state)) || task.run_is_active === true) &&
  (task.run_reason === null || typeof task.run_reason === 'string');

/** Called only after consolidated signature authentication, and rechecks current roster. */
export async function readEmployeeTaskDiscovery(request: EmployeeTaskDiscoveryRequest) {
  const { delegation: scope, query } = parseEmployeeTaskDiscoveryRequest(request);
  const storage = container.resolve(FileStorageManager);
  const configuredTeam = await resolveWorkspaceScope(storage, {});
  if (!configuredTeam.workspaceId) throw new Error('Employee team is not configured');
  const assignments = await getManagedWorkspaceDeviceAssignments(
    storage,
    configuredTeam.workspaceId,
    scope.sourceDeviceId
  );
  if (!isEmployeeTaskDiscoveryAuthorized(scope, assignments, catalog))
    throw new Error('Employee discovery relationship revoked or unavailable');
  const authorizedEmployeeIds = assignments
    .filter(hasEmployeeTaskHost)
    .filter(owner =>
      isEmployeeTaskDiscoveryAuthorized(
        {
          ...scope,

          targetDeviceId: owner.primaryLaptopDeviceId,
          employeeId: owner.employeeId,
        },
        assignments,
        catalog
      )
    )
    .map(owner => owner.employeeId);
  const page = await storage.queryTaskDiscovery({
    teamConfigurationId: configuredTeam.workspaceId,
    employeeId: scope.employeeId,
    authorizedEmployeeIds,
    query,
  });
  return { ...page, observed_at: new Date().toISOString(), availability: 'available' as const };
}

export async function listEmployeeTasks(
  args: Record<string, unknown>,
  context?: ToolExecutionContext
) {
  const allowed = new Set([
    'action',
    'employee_id',
    'search',
    'status',
    'project_id',
    'limit',
    'cursor',
    'view',
    'read_task',
    'x_aglit_ai_tool_reason',
    'x_aglit_ai_risk_score',
    'x_aglit_ai_approval_request',
    'x_aglit_ai_tool_approval_image',
  ]);
  if (Object.keys(args).some(key => !allowed.has(key)))
    throw new Error('Unknown employee discovery input');
  const currentWork = args.view === 'current_work';
  if (args.view !== undefined && !['all', 'current_work'].includes(String(args.view)))
    throw new Error('Invalid task view');
  if (args.read_task !== undefined && typeof args.read_task !== 'boolean')
    throw new Error('Invalid exact read');
  if (
    (currentWork && args.cursor !== undefined) ||
    (args.read_task && (!args.employee_id || currentWork || args.cursor))
  )
    throw new Error('Exact read and current work require a fresh bounded query');
  if (!context?.employeeId || context.employeeTaskDelegation)
    throw new Error('Employee discovery requires the original authenticated agent session');
  const storage = container.resolve(FileStorageManager);
  const workspace = await resolveWorkspaceScope(storage, {}, context);
  // Personal native installations have an authenticated owner without a company
  // package. Reuse the same verified enrollment as employee/device discovery;
  // this partition authorizes only the original local employee, never peers.
  const personal = !workspace.workspaceId
    ? await customerPhoneScope(storage, context.employeeId)
    : null;
  if (!workspace.workspaceId && !personal)
    throw new Error('Employee task discovery requires a configured team or verified native owner');
  const workspaceId = workspace.workspaceId ?? personal!.scope.workspaceId;
  const sourceDeviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const assignments = personal
    ? personal.assignments
    : await getManagedWorkspaceDeviceAssignments(storage, workspaceId, sourceDeviceId);
  const self = resolveEmployeeActor(assignments, context.employeeId, sourceDeviceId);
  if (!self) throw new Error('Employee signing source is not assigned to this session');
  const scopeFor = (employee: typeof self) => ({
    version: 1 as const,
    managerEmployeeId: self.employeeId,

    sourceDeviceId,
    targetDeviceId: employee.primaryLaptopDeviceId,
    employeeId: employee.employeeId,
    requestId: randomUUID(),
  });
  const owners = assignments
    .filter(hasEmployeeTaskHost)
    .filter(
      entry =>
        (personal
          ? entry.employeeId === context.employeeId && entry.primaryLaptopDeviceId === sourceDeviceId
          : isEmployeeTaskDiscoveryAuthorized(scopeFor(entry), assignments, catalog)) &&
        (args.employee_id === undefined || args.employee_id === entry.employeeId)
    )
    .sort((a, b) => a.employeeId.localeCompare(b.employeeId));
  if (!owners.length) throw new Error('Requested employee is outside the authorized roster');
  const query: EmployeeTaskDiscoveryQuery = Object.fromEntries(
    ['search', 'status', 'project_id']
      .filter(key => args[key] !== undefined)
      .map(key => [key, args[key]])
  );
  if (currentWork) query.current_only = true;
  if (args.read_task) query.details = true;
  const limit = args.limit === undefined ? (currentWork ? 100 : 50) : (args.limit as number);
  if (currentWork && (owners.length > 100 || limit < owners.length))
    throw new Error(
      'Current-work limit must cover every authorized owner; use an employee filter for larger rosters'
    );
  const ownerLimit = currentWork ? Math.min(3, Math.floor(limit / owners.length)) : limit;
  // Shared strict parser rejects fields and limits before any remote request or SQL read.
  parseEmployeeTaskDiscoveryRequest({
    method: 'employee/tasks',
    delegation: scopeFor(self),
    query: { ...query, limit },
  });
  const signature = createHash('sha256')
    .update(
      JSON.stringify([
        workspaceId,
        self.employeeId,
        sourceDeviceId,
        owners.map(owner => [owner.employeeId, owner.employeeId, owner.primaryLaptopDeviceId]),
        query,
      ])
    )
    .digest('hex');
  let ownerIndex = 0,
    ownerCursor: string | undefined;
  if (args.cursor !== undefined) {
    if (typeof args.cursor !== 'string' || args.cursor.length > 2048)
      throw new Error('Invalid employee task cursor');
    let cursor;
    try {
      cursor = JSON.parse(Buffer.from(args.cursor, 'base64url').toString());
    } catch {}
    if (
      !cursor ||
      cursor.signature !== signature ||
      !Number.isInteger(cursor.owner_index) ||
      cursor.owner_index < 0 ||
      cursor.owner_index >= owners.length ||
      (cursor.owner_cursor !== undefined && typeof cursor.owner_cursor !== 'string') ||
      Object.keys(cursor).some(key => !['signature', 'owner_index', 'owner_cursor'].includes(key))
    )
      throw new Error('Employee roster or filters changed; restart discovery');
    ownerIndex = cursor.owner_index;
    ownerCursor = cursor.owner_cursor;
  }
  const tasks: Record<string, unknown>[] = [];
  const unavailableOwners: Record<string, unknown>[] = [];
  const employees: Record<string, unknown>[] = [];
  let ownersRead = 0;
  while (
    ownerIndex < owners.length &&
    tasks.length < limit &&
    ownersRead < (currentWork ? 100 : 4)
  ) {
    ownersRead++;
    context.abortSignal?.throwIfAborted();
    const owner = owners[ownerIndex];
    const profile = await (personal
      ? container.resolve(EmployeeManagementService).getAgent(owner.employeeId, { skipProviderHydration: true })
      : getManagedWorkspaceAgent(storage, workspaceId, owner.employeeId)).catch(() => null);
    const ownerInfo = {

      employee_name: profile?.name ?? null,
      device_id: owner.primaryLaptopDeviceId,
      employee_id: owner.employeeId,
    };
    if (!profile?.name) {
      employees.push({
        ...ownerInfo,
        availability: 'unavailable',
        execution_status: 'unavailable',
        task_ids: [],
      });
      unavailableOwners.push({
        ...ownerInfo,
        availability: 'unavailable',
        advisory:
          'Current employee profile is unavailable; task discovery is incomplete for this owner.',
      });
      ownerIndex++;
      ownerCursor = undefined;
      continue;
    }
    const request: EmployeeTaskDiscoveryRequest = {
      method: 'employee/tasks',
      delegation: scopeFor(owner),
      query: {
        ...query,
        limit: currentWork ? ownerLimit : args.read_task ? 1 : limit - tasks.length,
        ...(ownerCursor ? { cursor: ownerCursor } : {}),
      },
    };
    let page: Awaited<ReturnType<typeof readEmployeeTaskDiscovery>>;
    try {
      if (personal) {
        await personal.scope.assertCurrent();
        page = {
          ...await storage.queryTaskDiscovery({
            teamConfigurationId: workspaceId,
            employeeId: context.employeeId,
            authorizedEmployeeIds: [context.employeeId],
            query: request.query,
          }),
          observed_at: new Date().toISOString(),
          availability: 'available' as const,
        };
        await personal.scope.assertCurrent();
      } else if (owner.primaryLaptopDeviceId === sourceDeviceId) {
        page = await readEmployeeTaskDiscovery(request);
      } else {
        if (!owner.primaryLaptopPublicKey) throw new Error('Employee task host enrollment unavailable');
        const identity = readManagedDeviceIdentity(storage.userDataPath, sourceDeviceId);
        const response = await signedManagedDeviceRequest({
          baseUrl: getPublicApiBaseUrl(),
          path: `/remote-access/api/agents/${encodeURIComponent(owner.employeeId)}/tools/execute`,
          method: 'POST',
          deviceId: identity.deviceId,
          privateKey: identity.privateKey,
      targetPublicKey: owner.primaryLaptopPublicKey,
      targetDeviceId: owner.primaryLaptopDeviceId,
          body: { ...request },
          timeoutMs: 8000,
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
        page = response.discovery as typeof page;
        const observedAt = Date.parse(page?.observed_at);
        if (
          response.error ||
          page?.availability !== 'available' ||
          !Number.isFinite(observedAt) ||
          Date.now() - observedAt > 30000 ||
          observedAt - Date.now() > 5000 ||
          !Array.isArray(page.tasks) ||
          page.tasks.length > request.query.limit! ||
          page.tasks.some(task => !validTask(task, owner.employeeId)) ||
          typeof page.has_more !== 'boolean' ||
          (page.has_more &&
            (!page.tasks.length ||
              typeof page.next_cursor !== 'string' ||
              page.next_cursor.length > 2048))
        )
          throw new Error('Fresh scoped employee task page unavailable');
      }
    } catch {
      context.abortSignal?.throwIfAborted();
      unavailableOwners.push({
        ...ownerInfo,
        availability: 'unavailable',
        advisory:
          'Task discovery is incomplete for this owner; offline or stale data is not an empty task list.',
      });
      employees.push({
        ...ownerInfo,
        availability: 'unavailable',
        execution_status: 'unavailable',
        task_ids: [],
      });
      ownerIndex++;
      ownerCursor = undefined;
      continue;
    }
    for (const task of page.tasks) {
      tasks.push({
        ...Object.fromEntries(taskFields.map(field => [field, task[field]])),
        ...ownerInfo,
        ...(args.read_task && task.task_details && task.task_details.id === task.task_id
          ? {
              task_details: Object.fromEntries(
                Object.entries(task.task_details).filter(
                  ([key, value]) =>
                    [
                      'id',
                      'ticketId',
                      'name',
                      'description',
                      'status',
                      'kind',
                      'parentTaskId',
                    ].includes(key) &&
                    typeof value === 'string' &&
                    value.length <= 20000
                )
              ),
            }
          : {}),
        ticket_id: task.ticket_id || null,
        chat_session_id: task.chat_session_id || null,
        next_read: {
          tool: 'p1_employee',
          action: 'list_tasks',
          employee_id: owner.employeeId,
          search: task.task_id,
          read_task: true,
        },
        next_follow_up: {
          tool: owner.primaryLaptopDeviceId === sourceDeviceId ? 'p1_task' : 'p1_employee',
          arguments: {
            action: 'continue',
            ...(owner.primaryLaptopDeviceId === sourceDeviceId
              ? {}
              : { employee_id: owner.employeeId }),
            task_id: task.task_id,
            ...(task.chat_session_id ? { session_id: task.chat_session_id } : {}),
            ...(task.run_id ? { run_id: task.run_id } : {}),
            focus: false,
          },
          required_input: ['objective'],
          device_id: owner.primaryLaptopDeviceId,
          employee_id: owner.employeeId,
          availability: owner.primaryLaptopDeviceId === sourceDeviceId
            ? 'owning_authenticated_runtime_only'
            : 'signed_employee_continuation',
          advisory:
            'Read the original task and latest run before continuing with these exact identifiers. Preserve user holds; the authenticated continuation control rechecks authorization and admission.',
        },
      });
    }
    const live = page.tasks.find(task => task.run_is_active);
    employees.push({
      ...ownerInfo,
      availability: 'available',
      execution_status:
        live?.run_state ??
        (page.tasks.some(task => task.run_state === 'waiting')
          ? 'waiting'
          : page.tasks.some(task => task.run_state === 'paused')
            ? 'paused'
            : page.tasks.length
              ? 'unknown'
              : 'idle'),
      task_ids: page.tasks.map(task => task.task_id),
      has_more: page.has_more,
      next_read: {
        tool: 'p1_employee',
        action: 'list_tasks',
        employee_id: owner.employeeId,
      },
    });
    if (currentWork) {
      ownerIndex++;
      ownerCursor = undefined;
      continue;
    }
    if (page.has_more) {
      ownerCursor = page.next_cursor;
      break;
    }
    ownerIndex++;
    ownerCursor = undefined;
  }
  await personal?.scope.assertCurrent();
  const hasMore = ownerIndex < owners.length;
  return {
    success: true,
    action: 'list_tasks',
    tasks,
    ...(currentWork ? { employees } : {}),
    has_more: hasMore,
    partial: unavailableOwners.length > 0,
    unavailable_owners: unavailableOwners,
    observed_at: new Date().toISOString(),
    ordering: 'employee_id ascending, then updated_at and task_id descending',
    ...(hasMore
      ? {
          next_cursor: Buffer.from(
            JSON.stringify({
              signature,
              owner_index: ownerIndex,
              ...(ownerCursor ? { owner_cursor: ownerCursor } : {}),
            })
          ).toString('base64url'),
        }
      : {}),
  };
}
