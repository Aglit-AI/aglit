import type {
  EmployeeTaskDelegation,
  EmployeeTaskRequest,
  EmployeeFileTransferManifest,
  EmployeeDeviceAssignment,
  EmployeeCapacityScope,
  EmployeeCapacityRequest,
  EmployeeTaskDiscoveryQuery,
  EmployeeTaskDiscoveryRequest,
  EmployeeAttentionReportRequest,
  EmployeeDeferredResultRequest,
} from './generated/runtime-api-types';
import type { RegisteredDeviceCatalog } from './device-registration';
export type {
  EmployeeTaskDelegation,
  EmployeeTaskRequest,
  EmployeeFileTransferManifest,
  EmployeeCapacityScope,
  EmployeeCapacityRequest,
  EmployeeTaskDiscoveryQuery,
  EmployeeTaskDiscoveryRequest,
  EmployeeAttentionReportRequest,
  EmployeeDeferredResultRequest,
};
export type EmployeeTaskContinuationScope = {
  version: 1;
  managerEmployeeId: string;
  employeeId: string;
  sourceDeviceId: string;
  targetDeviceId: string;
  agentId: string;
  managerSessionId: string;
  employeeTaskId: string;
  employeeRunId: string;
  employeeSessionId: string;
  requestId: string;
};



export type EmployeeTaskHostAssignment = EmployeeDeviceAssignment & { primaryLaptopDeviceId: string };
export const hasEmployeeTaskHost = (assignment: EmployeeDeviceAssignment): assignment is EmployeeTaskHostAssignment =>
  typeof assignment.primaryLaptopDeviceId === 'string' && !!assignment.primaryLaptopDeviceId.trim();

const uniqueEmployeeIdentities = (assignments: readonly EmployeeDeviceAssignment[]): boolean => {
  const employees = new Set<string>(), agents = new Set<string>(), devices = new Set<string>();
  for (const entry of assignments) {
    if (!entry.employeeId?.trim() || employees.has(entry.employeeId) ||
        !entry.agentId?.trim() || agents.has(entry.agentId)) return false;
    employees.add(entry.employeeId); agents.add(entry.agentId);
    if (entry.primaryLaptopDeviceId !== undefined) {
      if (!hasEmployeeTaskHost(entry) || devices.has(entry.primaryLaptopDeviceId)) return false;
      devices.add(entry.primaryLaptopDeviceId);
    }
  }
  return true;
};

export const MAX_EMPLOYEE_FILE_TRANSFER_BYTES = 1024 * 1024 * 1024;
/** Only owner-installed workspace assignments can enroll employee signing keys. */
export function employeeTeamPublicKeys(
  assignments: readonly EmployeeDeviceAssignment[]
): ReadonlyMap<string, string> {
  if (!uniqueEmployeeIdentities(assignments)) throw new Error('Employee team identities must be unique');
  const keys = new Map<string, string>();
  const publicKeys = new Set<string>();
  for (const assignment of assignments) {
    // No laptop means no enrolled signing key or delegated task endpoint.
    if (!hasEmployeeTaskHost(assignment)) continue;
    if (assignment.primaryLaptopPublicKey === undefined) continue;
    const key = assignment.primaryLaptopPublicKey;
    if (
      typeof key !== 'string' ||
      !/^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----\s*$/.test(key)
    ) {
      throw new Error('Employee team requires an enrolled public key');
    }
    const normalized = key.replace(/\s/g, '');
    if (publicKeys.has(normalized)) throw new Error('Employee devices must have distinct keys');
    publicKeys.add(normalized);
    keys.set(assignment.primaryLaptopDeviceId, key);
  }
  return keys;
}

export const isEmployeeDelegationId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 256 &&
  /^[A-Za-z0-9][A-Za-z0-9_-]*(?![\s\S])/.test(value);

type DelegationValidationKind =
  | 'invalid_object'
  | 'missing_field'
  | 'unknown_field'
  | 'unsupported_version'
  | 'invalid_value'
  | 'scope_mismatch'
  | 'unsupported_operation';

/** Only parser-owned contract paths are retained; never retain rejected values or key names. */
class EmployeeDelegationValidationError extends Error {
  readonly kind: DelegationValidationKind;
  readonly fieldPath: string;
  constructor(message: string, kind: DelegationValidationKind, fieldPath: string) {
    super(message);
    this.kind = kind;
    this.fieldPath = fieldPath;
  }
}

/** Fits the existing PublicApiErrorResponse.message contract and survives managed transport. */
export function employeeDelegationValidationMessage(error: unknown, invalidJson = false): string {
  const kind = invalidJson
    ? 'invalid_json'
    : error instanceof EmployeeDelegationValidationError
      ? error.kind
      : 'invalid_request';
  const fieldPath =
    !invalidJson && error instanceof EmployeeDelegationValidationError ? error.fieldPath : '$';
  return `Invalid employee delegation request [schemaVersion=1; kind=${kind}; fieldPath=${fieldPath}]`;
}

function record(value: unknown, fieldPath = '$'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new EmployeeDelegationValidationError(
      'Invalid employee delegation object',
      'invalid_object',
      fieldPath
    );
  return value as Record<string, unknown>;
}
function exact(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
  fieldPath = '$'
): Record<string, unknown> {
  const { workspaceId: _retiredWorkspaceId, workspace_id: _retiredWorkspaceSelector, ...parsed } = record(value, fieldPath);
  const missing = required.find(key => !Object.prototype.hasOwnProperty.call(parsed, key));
  if (missing)
    throw new EmployeeDelegationValidationError(
      'Unknown or missing employee delegation fields',
      'missing_field',
      `${fieldPath}.${missing}`
    );
  if (
    Reflect.ownKeys(parsed).some(
      key => typeof key !== 'string' || ![...required, ...optional].includes(key)
    )
  )
    throw new EmployeeDelegationValidationError(
      'Unknown or missing employee delegation fields',
      'unknown_field',
      `${fieldPath}.*`
    );
  return parsed;
}
export function parseEmployeeCapacityRequest(value: unknown): EmployeeCapacityRequest {
  const parsed = exact(value, ['method', 'delegation']);
  if (parsed.method !== 'employee/capacity') throw new Error('Invalid employee capacity method');
  const ids = [
    'managerEmployeeId',
    'employeeId',
    'sourceDeviceId',
    'targetDeviceId',
    'agentId',
    'requestId',
  ];
  const scope = exact(parsed.delegation, ['version', ...ids]);
  if (scope.version !== 1 || ids.some(key => !isEmployeeDelegationId(scope[key])))
    throw new Error('Invalid employee capacity scope');
  return {
    method: 'employee/capacity',
    delegation: scope as unknown as EmployeeCapacityScope,
  };
}
export function parseEmployeeTaskDiscoveryRequest(value: unknown): EmployeeTaskDiscoveryRequest {
  const parsed = exact(value, ['method', 'delegation', 'query']);
  if (parsed.method !== 'employee/tasks') throw new Error('Invalid employee discovery method');
  const delegation = parseEmployeeCapacityRequest({
    method: 'employee/capacity',
    delegation: parsed.delegation,
  }).delegation;
  const query = exact(
    parsed.query,
    [],
    ['search', 'status', 'project_id', 'limit', 'cursor', 'current_only', 'details']
  );
  for (const field of ['current_only', 'details'])
    if (query[field] !== undefined && typeof query[field] !== 'boolean')
      throw new Error('Invalid employee discovery view');
  if (query.current_only && query.cursor) throw new Error('Current work does not accept a cursor');
  if (
    query.details &&
    (query.current_only ||
      query.cursor ||
      typeof query.search !== 'string' ||
      !(/^[a-z][a-z0-9]*-[1-9][0-9]*$/i.test(query.search) || isEmployeeDelegationId(query.search)))
  )
    throw new Error('Exact task detail read required');
  for (const [key, max] of [
    ['search', 200],
    ['project_id', 256],
    ['cursor', 2048],
  ] as const) {
    if (
      query[key] !== undefined &&
      (typeof query[key] !== 'string' || !query[key].trim() || query[key].length > max)
    )
      throw new Error('Invalid employee discovery query');
  }
  if (
    query.status !== undefined &&
    (typeof query.status !== 'string' ||
      !['draft', 'active', 'paused', 'completed'].includes(query.status))
  )
    throw new Error('Invalid employee discovery status');
  if (
    query.limit !== undefined &&
    (!Number.isInteger(query.limit) || Number(query.limit) < 1 || Number(query.limit) > 100)
  )
    throw new Error('Invalid employee discovery limit');
  return {
    method: 'employee/tasks',
    delegation,
    query: query as EmployeeTaskDiscoveryQuery,
  };
}

/** Read-only roster relationship. Signature and owner keys are verified by consolidated auth. */
export function isEmployeeTaskDiscoveryAuthorized(
  scope: EmployeeCapacityScope,
  assignments: readonly EmployeeDeviceAssignment[],
  _catalog?: RegisteredDeviceCatalog
): boolean {
  if (!scope.sourceDeviceId || !scope.targetDeviceId || !uniqueEmployeeIdentities(assignments)) return false;
  const sources = assignments.filter(entry => hasEmployeeTaskHost(entry) && entry.primaryLaptopDeviceId === scope.sourceDeviceId);
  const targets = assignments.filter(entry => entry.employeeId === scope.employeeId);
  if (sources.length !== 1 || targets.length !== 1) return false;
  const target = targets[0];
  if (!hasEmployeeTaskHost(target) || target.primaryLaptopDeviceId !== scope.targetDeviceId || target.agentId !== scope.agentId)
    return false;
  // Callers supply the roster selected from explicit squad membership before verifying the signer.
  return true;
}

export function parseEmployeeAttentionReportRequest(value: unknown): EmployeeAttentionReportRequest {
  const parsed = exact(value, ['method', 'delegation', 'report']);
  if (parsed.method !== 'employee/attention') throw new Error('Invalid employee attention method');
  const delegation = parseEmployeeTaskDelegation(parsed.delegation);
  const report = exact(parsed.report, ['runId', 'sessionId', 'status', 'summary'], ['imageUrl']);
  if (!isEmployeeDelegationId(report.runId) || !isEmployeeDelegationId(report.sessionId) ||
    !['needs_input', 'blocked', 'errored'].includes(String(report.status)) ||
    typeof report.summary !== 'string' || !report.summary.trim() || report.summary.length > 20000 ||
    (report.imageUrl !== undefined && (typeof report.imageUrl !== 'string' ||
      !report.imageUrl.trim() || report.imageUrl.length > 4096))) {
    throw new Error('Invalid employee attention report');
  }
  return { method: 'employee/attention', delegation, report } as EmployeeAttentionReportRequest;
}
export function parseEmployeeDeferredResultRequest(value: unknown): EmployeeDeferredResultRequest {
  const parsed = exact(value, ['method', 'delegation', 'taskId', 'runId', 'toolExecutionId']);
  if (parsed.method !== 'employee/result') throw new Error('Invalid employee result method');
  const delegation = parseEmployeeTaskDelegation(parsed.delegation);
  if (
    parsed.taskId !== delegation.employeeTaskId ||
    !isEmployeeDelegationId(parsed.runId) ||
    !isEmployeeDelegationId(parsed.toolExecutionId)
  )
    throw new Error('Invalid employee result scope');
  return {
    method: 'employee/result',
    delegation,
    taskId: parsed.taskId,
    runId: parsed.runId as string,
    toolExecutionId: parsed.toolExecutionId as string,
  };
}
export function parseEmployeeTaskContinuationRequest(value: unknown): {
  method: 'employee/continuation';
  continuation: EmployeeTaskContinuationScope;
} {
  const parsed = exact(value, ['method', 'continuation']);
  if (parsed.method !== 'employee/continuation')
    throw new Error('Invalid employee continuation method');
  const ids = [
    'managerEmployeeId',
    'employeeId',
    'sourceDeviceId',
    'targetDeviceId',
    'agentId',
    'managerSessionId',
    'employeeTaskId',
    'employeeRunId',
    'employeeSessionId',
    'requestId',
  ];
  const continuation = exact(parsed.continuation, ['version', ...ids]);
  if (continuation.version !== 1 || ids.some(key => !isEmployeeDelegationId(continuation[key])))
    throw new Error('Invalid employee continuation scope');
  return {
    method: 'employee/continuation',
    continuation: continuation as unknown as EmployeeTaskContinuationScope,
  };
}

export function parseEmployeeTaskDelegation(value: unknown): EmployeeTaskDelegation {
  const ids = [
    'managerEmployeeId',
    'employeeId',
    'sourceDeviceId',
    'targetDeviceId',
    'agentId',
    'originSessionId',
    'employeeTaskId',
    'requestId',
  ];
  const ticketFields = ['canonicalTicketId', 'canonicalTicketNumber'];
  const parsed = exact(
    value,
    ['version', ...ids],
    [
      ...ticketFields,
      'requestedByEmail',
      'creationRequestId',
      'projectParentTaskId',
      'senderOrigin',
    ],
    '$.delegation'
  );
  if (
    parsed.requestedByEmail !== undefined &&
    (typeof parsed.requestedByEmail !== 'string' ||
      parsed.requestedByEmail.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parsed.requestedByEmail))
  ) {
    throw new EmployeeDelegationValidationError(
      'Invalid delegation requester',
      'invalid_value',
      '$.delegation.requestedByEmail'
    );
  }
  if (parsed.version !== 1)
    throw new EmployeeDelegationValidationError(
      'Invalid employee delegation scope',
      'unsupported_version',
      '$.delegation.version'
    );
  const invalidId = [...ids, 'creationRequestId', 'projectParentTaskId'].find(
    key => (ids.includes(key) || parsed[key] !== undefined) && !isEmployeeDelegationId(parsed[key])
  );
  if (invalidId)
    throw new EmployeeDelegationValidationError(
      'Invalid employee delegation scope',
      'invalid_value',
      `$.delegation.${invalidId}`
    );
  const hasTicket = ticketFields.some(key => parsed[key] !== undefined);
  if (parsed.senderOrigin !== undefined) {
    const origin = exact(
      parsed.senderOrigin,
      ['kind', 'title', 'agentId', 'sessionId', 'deviceId'],
      ['taskId', 'ticketId'],
      '$.delegation.senderOrigin'
    );
    if (
      !['task', 'chat', 'project'].includes(String(origin.kind)) ||
      typeof origin.title !== 'string' ||
      !origin.title.trim() ||
      origin.title.length > 300 ||
      ['agentId', 'sessionId', 'deviceId'].some(
        key => !isEmployeeDelegationId(origin[key])
      ) ||
      origin.deviceId !== parsed.sourceDeviceId ||
      (origin.taskId !== undefined && !isEmployeeDelegationId(origin.taskId)) ||
      (origin.ticketId !== undefined &&
        (typeof origin.ticketId !== 'string' || origin.ticketId.length > 100))
    ) {
      throw new EmployeeDelegationValidationError(
        'Invalid sending conversation origin',
        'invalid_value',
        '$.delegation.senderOrigin'
      );
    }
    parsed.senderOrigin = origin;
  }
  if (
    hasTicket &&
    (typeof parsed.canonicalTicketId !== 'string' ||
      !/^[A-Z][A-Z0-9]*-[1-9][0-9]*(?![\s\S])/.test(parsed.canonicalTicketId) ||
      !Number.isSafeInteger(parsed.canonicalTicketNumber) ||
      Number(parsed.canonicalTicketNumber) < 1 ||
      !parsed.canonicalTicketId.endsWith(`-${parsed.canonicalTicketNumber}`))
  ) {
    throw new EmployeeDelegationValidationError(
      'Invalid canonical manager ticket',
      'invalid_value',
      '$.delegation.canonicalTicketId'
    );
  }
  return Object.fromEntries(
    [
      'version',
      ...ids,
      ...(parsed.creationRequestId ? ['creationRequestId'] : []),
      ...(hasTicket ? ticketFields : []),
      ...(parsed.requestedByEmail ? ['requestedByEmail'] : []),
      ...(parsed.projectParentTaskId ? ['projectParentTaskId'] : []),
      ...(parsed.senderOrigin ? ['senderOrigin'] : []),
    ].map(key => [key, parsed[key]])
  ) as unknown as EmployeeTaskDelegation;
}

export function employeeTaskCreationRequestId(scope: EmployeeTaskDelegation): string {
  return scope.creationRequestId ?? scope.requestId;
}

/** Ticket linkage may be added to legacy records; ownership fields never change. */
export function employeeTaskOwnership(scope: EmployeeTaskDelegation): Record<string, unknown> {
  const {
    requestId: _request,
    creationRequestId: _creationRequest,
    canonicalTicketId: _ticket,
    canonicalTicketNumber: _number,
    projectParentTaskId: _project,
    senderOrigin: _senderOrigin,
    ...ownership
  } = scope;
  return ownership;
}

/** Canonical task argument spellings only; this does not replace generated schema validation. */
export function assertEmployeeTaskArguments(
  args: Record<string, unknown>,
  scope: EmployeeTaskDelegation
): void {
  const action = String(args.action);
  const fields: Record<string, string[]> = {
    create: [
      'name',
      'description',
      'categories',
      'priority',
      'complexity',
      'parentTaskId',
      'delegation_message',
      'estimated_duration_minutes',
    ],
    run: ['taskId', 'focus', 'message'],
    get: ['taskId'],
    cancel: ['taskId'],
    get_run: ['taskId', 'runId'],
    list_runs: ['taskId', 'limit', 'cursor'],
    list_pending_approvals: ['task_id', 'session_id', 'limit'],
    approve_pending_tool: ['task_id', 'session_id', 'tool_execution_id', 'reason'],
    reject_pending_tool: ['task_id', 'session_id', 'tool_execution_id', 'reason'],
    update: ['taskId', 'name', 'description', 'status', 'priority', 'complexity', 'parentTaskId', 'cycle_start_date'],
    resume: ['task_id', 'run_id'],
    pause_until: ['task_id', 'run_id', 'session_id', 'reason', 'condition', 'resource'],
    continue: [
      'task_id',
      'run_id',
      'session_id',
      'objective',
      'message',
      'user_summary',
      'employee_instructions',
      'focus',
      'send_follow_up',
    ],
  };
  if (!fields[action])
    throw new EmployeeDelegationValidationError(
      'This task operation is not delegatable',
      'unsupported_operation',
      '$.params.arguments.action'
    );
  const snakeScope = [
    'resume',
    'pause_until',
    'continue',
    'list_pending_approvals',
    'approve_pending_tool',
    'reject_pending_tool',
  ].includes(action);
  const allowed = [
    'action',
    'x_aglit_ai_tool_reason',
    'x_aglit_ai_risk_score',
    'x_aglit_ai_approval_request',
    'x_aglit_ai_tool_approval_image',
    ...fields[action],
  ];
  if (Object.keys(args).some(key => !allowed.includes(key)))
    throw new EmployeeDelegationValidationError(
      'Unsupported delegated task arguments',
      'unknown_field',
      '$.params.arguments.*'
    );
  if (action !== 'create' && args[snakeScope ? 'task_id' : 'taskId'] !== scope.employeeTaskId)
    throw new EmployeeDelegationValidationError(
      'Delegated task mismatch',
      'scope_mismatch',
      `$.params.arguments.${snakeScope ? 'task_id' : 'taskId'}`
    );
  if (
    args.parentTaskId !== undefined &&
    args.parentTaskId !== null &&
    (args.parentTaskId !== scope.projectParentTaskId ||
      !['create', 'update'].includes(action) ||
      !isEmployeeDelegationId(args.parentTaskId))
  )
    throw new EmployeeDelegationValidationError(
      'Signed project parent mismatch',
      'scope_mismatch',
      '$.params.arguments.parentTaskId'
    );
  if (
    scope.projectParentTaskId &&
    (!['create', 'update'].includes(action) || args.parentTaskId !== scope.projectParentTaskId)
  )
    throw new EmployeeDelegationValidationError(
      'Signed project parent mismatch',
      'scope_mismatch',
      '$.params.arguments.parentTaskId'
    );
  if (
    args.complexity !== undefined &&
    !['low', 'medium', 'high'].includes(String(args.complexity))
  ) {
    throw new Error('Invalid task complexity');
  }
  if (
    args.delegation_message !== undefined &&
    (typeof args.delegation_message !== 'string' ||
      !args.delegation_message.trim() ||
      args.delegation_message.length > 20_000)
  ) {
    throw new Error('Invalid delegation message');
  }
  if (
    args.estimated_duration_minutes !== undefined &&
    (typeof args.estimated_duration_minutes !== 'number' ||
      !Number.isSafeInteger(args.estimated_duration_minutes) ||
      args.estimated_duration_minutes < 1 ||
      args.estimated_duration_minutes > 43_200)
  ) {
    throw new Error('Invalid delegation duration estimate');
  }
  if (
    action === 'update' &&
    args.cycle_start_date !== undefined &&
    args.cycle_start_date !== null &&
    (typeof args.cycle_start_date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(args.cycle_start_date) ||
      !Number.isFinite(Date.parse(`${args.cycle_start_date}T00:00:00Z`)) ||
      new Date(`${args.cycle_start_date}T00:00:00Z`).toISOString().slice(0, 10) !== args.cycle_start_date)
  )
    throw new EmployeeDelegationValidationError(
      'Invalid planning cycle date',
      'invalid_value',
      '$.params.arguments.cycle_start_date'
    );
  if (
    action === 'update' &&
    ((args.status !== undefined &&
      !['draft', 'active', 'paused', 'completed'].includes(String(args.status))) ||
      (args.status === undefined &&
        args.priority === undefined &&
        args.complexity === undefined &&
        args.name === undefined &&
        args.description === undefined &&
        args.parentTaskId === undefined &&
        args.cycle_start_date === undefined))
  )
    throw new Error('Provide a valid task status or task update');
}
export function parseEmployeeTaskRequest(value: unknown): EmployeeTaskRequest {
  const parsed = exact(value, ['method', 'params', 'delegation']);
  const params = exact(parsed.params, ['name', 'arguments'], [], '$.params');
  if (parsed.method !== 'tools/call' || params.name !== 'p1_task')
    throw new EmployeeDelegationValidationError(
      'Only employee task operations are accepted',
      'unsupported_operation',
      parsed.method !== 'tools/call' ? '$.method' : '$.params.name'
    );
  const delegation = parseEmployeeTaskDelegation(parsed.delegation);
  const { workspaceId: _retiredWorkspaceId, workspace_id: _retiredWorkspaceSelector, ...args } = record(params.arguments, '$.params.arguments');
  assertEmployeeTaskArguments(args, delegation);
  return {
    method: 'tools/call',
    params: { name: 'p1_task', arguments: args },
    delegation,
  };
}

/** Restrict communication to one explicit code-owned squad, independently of reporting lines. */
export function selectEmployeeTeamAssignments(
  assignments: readonly EmployeeDeviceAssignment[],
  teams: readonly { managerDeviceId: string; icDeviceIds: readonly string[] }[],
  sourceDeviceId: string
): EmployeeDeviceAssignment[] {
  if (!sourceDeviceId || !uniqueEmployeeIdentities(assignments)) return [];
  const members = teams.map(team => [team.managerDeviceId, ...team.icDeviceIds]);
  const selected = members.filter(devices => devices.includes(sourceDeviceId));
  if (selected.length !== 1 || new Set(selected[0]).size !== selected[0].length) return [];
  const deviceIds = new Set(selected[0]);
  // Missing, duplicate, or overlapping assignments cannot enlarge the trusted roster.
  for (const deviceId of deviceIds) {
    if (
      !deviceId ||
      members.filter(devices => devices.includes(deviceId)).length !== 1 ||
      assignments.filter(entry => entry.primaryLaptopDeviceId === deviceId).length !== 1
    )
      return [];
  }
  const scoped = assignments.filter((entry): entry is EmployeeTaskHostAssignment => hasEmployeeTaskHost(entry) && deviceIds.has(entry.primaryLaptopDeviceId));
  if (new Set(scoped.map(entry => entry.employeeId)).size !== scoped.length) return [];
  return scoped;
}

export function resolveEmployeeDelegationAssignments(
  scope: EmployeeTaskDelegation | EmployeeCapacityScope | EmployeeTaskContinuationScope,
  assignments: readonly EmployeeDeviceAssignment[]
) {
  if (!scope.sourceDeviceId || !scope.targetDeviceId || !uniqueEmployeeIdentities(assignments)) return null;
  const managers = assignments.filter((entry): entry is EmployeeTaskHostAssignment =>
    hasEmployeeTaskHost(entry) && entry.primaryLaptopDeviceId === scope.sourceDeviceId
  );
  const employees = assignments.filter((entry): entry is EmployeeTaskHostAssignment => hasEmployeeTaskHost(entry) && entry.employeeId === scope.employeeId);
  if (managers.length !== 1 || employees.length !== 1) return null;
  const manager = managers[0],
    employee = employees[0];
  return manager.primaryLaptopDeviceId === scope.sourceDeviceId &&
    employee.primaryLaptopDeviceId === scope.targetDeviceId &&
    employee.agentId === scope.agentId
    ? { manager, employee }
    : null;
}
/** Key verification and owner authorization remain in consolidated middleware. */
export function isEmployeeTaskDelegationAuthorized(
  scope: EmployeeTaskDelegation | EmployeeCapacityScope | EmployeeTaskContinuationScope,
  assignments: readonly EmployeeDeviceAssignment[],
  _catalog?: RegisteredDeviceCatalog
): boolean {
  if (!resolveEmployeeDelegationAssignments(scope, assignments)) return false;
  return true;
}

const PEER_COORDINATION_ACTIONS = new Set([
  'create',
  'continue',
  'get',
  'get_run',
  'list_runs',
  'run',
  'update',
  'cancel',
  'resume',
  'pause_until',
  'list_pending_approvals',
  'approve_pending_tool',
  'reject_pending_tool',
]);

export function isEmployeePeerCoordinationAction(action: string | undefined): boolean {
  return typeof action === 'string' && PEER_COORDINATION_ACTIONS.has(action);
}

/** Colleagues in an already selected code-owned squad; signer is sourceDeviceId.
 * Both consolidated boundaries must scope assignments with selectEmployeeTeamAssignments first.
 * Within that squad, task operations do not depend on reporting lines.
 */
export function resolveEmployeePeerAssignments(
  scope: EmployeeTaskDelegation | EmployeeCapacityScope,
  assignments: readonly EmployeeDeviceAssignment[]
) {
  if (!scope.sourceDeviceId || !scope.targetDeviceId || !uniqueEmployeeIdentities(assignments)) return null;
  const senders = assignments.filter((entry): entry is EmployeeTaskHostAssignment => hasEmployeeTaskHost(entry) && entry.primaryLaptopDeviceId === scope.sourceDeviceId);
  const recipients = assignments.filter((entry): entry is EmployeeTaskHostAssignment => hasEmployeeTaskHost(entry) && entry.employeeId === scope.employeeId);
  if (senders.length !== 1 || recipients.length !== 1) return null;
  const sender = senders[0];
  const recipient = recipients[0];
  if (
    !sender ||
    !recipient ||
    scope.targetDeviceId !== recipient.primaryLaptopDeviceId ||
    scope.agentId !== recipient.agentId
  ) {
    return null;
  }
  return { sender, recipient };
}

export function isEmployeePeerCoordinationAuthorized(
  scope: EmployeeTaskDelegation | EmployeeCapacityScope,
  assignments: readonly EmployeeDeviceAssignment[],
  _catalog: RegisteredDeviceCatalog | undefined,
  action?: string
): boolean {
  if (action !== 'capacity' && !isEmployeePeerCoordinationAction(action)) {
    return false;
  }
  if (!resolveEmployeePeerAssignments(scope, assignments)) return false;
  return true;
}

export function parseEmployeeFileTransferManifest(value: unknown): EmployeeFileTransferManifest {
  const fields = [
    'version',
    'delegation',
    'direction',
    'sourceSessionId',
    'targetAgentId',
    'targetSessionId',
    'assetPath',
    'byteCount',
    'sha256',
  ];
  const parsed = exact(value, fields, ['sourceAssetPath', 'sourceRunId', 'targetTaskId']);
  const delegation = parseEmployeeTaskDelegation(parsed.delegation);
  const assetName = typeof parsed.assetPath === 'string' ? parsed.assetPath.split('/') : [];
  if (
    parsed.version !== 1 ||
    !['to_employee', 'to_manager'].includes(String(parsed.direction)) ||
    !['sourceSessionId', 'targetAgentId', 'targetSessionId'].every(key =>
      isEmployeeDelegationId(parsed[key])
    ) ||
    (parsed.sourceRunId !== undefined && !isEmployeeDelegationId(parsed.sourceRunId)) ||
    (parsed.targetTaskId !== undefined && !isEmployeeDelegationId(parsed.targetTaskId)) ||
    (parsed.direction === 'to_employee' && !isEmployeeDelegationId(parsed.targetTaskId)) ||
    (parsed.direction === 'to_manager' && !isEmployeeDelegationId(parsed.sourceRunId)) ||
    assetName.length !== 3 ||
    assetName[0] !== 'transfers' ||
    assetName[1] !== delegation.requestId ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}(?![\s\S])/.test(assetName[2]) ||
    typeof parsed.byteCount !== 'number' ||
    !Number.isSafeInteger(parsed.byteCount) ||
    parsed.byteCount < 0 ||
    parsed.byteCount > MAX_EMPLOYEE_FILE_TRANSFER_BYTES ||
    typeof parsed.sha256 !== 'string' ||
    !/^[a-f0-9]{64}(?![\s\S])/.test(parsed.sha256)
  )
    throw new Error('Invalid employee file manifest');
  if (
    parsed.sourceAssetPath !== undefined &&
    (typeof parsed.sourceAssetPath !== 'string' ||
      parsed.sourceAssetPath.length > 2048 ||
      /[\\\u0000-\u001f\u007f]/.test(parsed.sourceAssetPath) ||
      parsed.sourceAssetPath.split('/').some(part => !part || part === '.' || part === '..'))
  ) {
    throw new Error('Invalid source asset provenance path');
  }
  return {
    version: 1,
    delegation,
    direction: parsed.direction as 'to_employee' | 'to_manager',
    sourceSessionId: parsed.sourceSessionId as string,
    sourceRunId: parsed.sourceRunId as string,
    ...(parsed.sourceAssetPath !== undefined
      ? { sourceAssetPath: parsed.sourceAssetPath as string }
      : {}),
    targetAgentId: parsed.targetAgentId as string,
    targetTaskId: parsed.targetTaskId as string,
    targetSessionId: parsed.targetSessionId as string,
    assetPath: parsed.assetPath as string,
    byteCount: parsed.byteCount,
    sha256: parsed.sha256,
  };
}
export function decodeEmployeeFileTransferManifestHeader(value: string): {
  manifest: EmployeeFileTransferManifest;
  rawJson: string;
} {
  if (!value || value.length > 16384 || !/^[A-Za-z0-9_-]+$/.test(value))
    throw new Error('Invalid employee manifest header');
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const rawJson = new TextDecoder('utf-8', { fatal: true }).decode(
    Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), c =>
      c.charCodeAt(0)
    )
  );
  const manifest = parseEmployeeFileTransferManifest(JSON.parse(rawJson));
  if (JSON.stringify(manifest) !== rawJson)
    throw new Error('Employee manifest must use canonical JSON');
  return { manifest, rawJson };
}
