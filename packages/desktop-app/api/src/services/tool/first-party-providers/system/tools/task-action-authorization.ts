import type { Task } from '@aglit-ai/types';
import type { EmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';

export const isTeamTaskDependency = (
  task: Pick<Task, 'id'>,
  dependency: Pick<Task, 'id'> | null
): boolean =>
  Boolean(dependency && dependency.id !== task.id);

/** Reversible local scheduling controls; ownership is checked by TaskTool before mutation. */
export const isTaskPauseAction = (args: { action?: unknown; status?: unknown }): boolean =>
  args.action === 'pause_until' || (args.action === 'update' && args.status === 'paused');

const READ_ACTIONS = new Set(['get', 'get_run', 'list', 'list_runs', 'get_active_count', 'attention', 'get_notification_preferences']);
export const taskActionNeedsManagedEmployeeCheck = (action: string): boolean =>
  !READ_ACTIONS.has(action);
export const MANAGER_ROUTED_TASK_ACTIONS = new Set([
  'run',
  'resume',
  'pause_until',
  'continue',
  'get',
  'get_run',
  'list_runs',
  'update',
  'cancel',
  'list_pending_approvals',
  'approve_pending_tool',
  'reject_pending_tool',
]);
const DELEGATED_ACTIONS = new Set(['create', 'attention', ...MANAGER_ROUTED_TASK_ACTIONS]);

export const taskActionIdentifier = (
  action: string,
  args: { task_id?: unknown; taskId?: unknown }
): string | undefined => {
  const value = [
    'resume',
    'pause_until',
    'continue',
    'add_participant',
    'list_pending_approvals',
    'approve_pending_tool',
    'reject_pending_tool',
  ].includes(action)
    ? args.task_id
    : args.taskId;
  return typeof value === 'string' && value ? value : undefined;
};

type TaskActionAuthorizationInput = {
  action: string;
  task: Task | null;
  taskId?: string;
  callerEmployeeId?: string;
  callerSessionId?: string;
  employeeIdProvided: boolean;
  managedEmployeeHasManager: boolean;
  authenticatedWorkspaceId?: string;
  requireLocalOwnership?: boolean;
  delegation?: EmployeeTaskDelegation;
};

export type TaskActionAuthorization = { allowed: true } | { allowed: false; reason: string };

const taskEmployeeId = (task: Task | null): string | undefined => {
  if (!task) return undefined;
  const sequence = task.sequence as unknown as {
    tool?: { employeeId?: unknown; config?: { employeeId?: unknown } };
  };
  const candidate = sequence?.tool?.employeeId ?? sequence?.tool?.config?.employeeId;
  return typeof candidate === 'string' && candidate ? candidate : undefined;
};

export const authorizeTaskAction = ({
  action,
  task,
  taskId,
  callerEmployeeId,
  callerSessionId,
  employeeIdProvided,
  managedEmployeeHasManager,
  authenticatedWorkspaceId,
  requireLocalOwnership = false,
  delegation,
}: TaskActionAuthorizationInput): TaskActionAuthorization => {
  if (employeeIdProvided && !MANAGER_ROUTED_TASK_ACTIONS.has(action)) {
    return {
      allowed: false,
      reason:
        'Employee roster and delegation moved to p1_employee. Use p1_employee action="list" for the roster, and p1_employee with employee_id for create/continue/run/get on another laptop. p1_task is local tasks only.',
    };
  }

  if (delegation) {
    if (
      !DELEGATED_ACTIONS.has(action) ||
      (!['create', 'attention'].includes(action) && taskId !== delegation.employeeTaskId)
    ) {
      return {
        allowed: false,
        reason: 'Employee task operation is outside the delegated task scope',
      };
    }
    return { allowed: true };
  }

  if (authenticatedWorkspaceId && task && !requireLocalOwnership) {
    // This membership was resolved from the configured roster on this device,
    // and TaskTool loaded the task from the same authenticated local store.
    return { allowed: true };
  }

  if (
    !requireLocalOwnership &&
    (!managedEmployeeHasManager || !taskActionNeedsManagedEmployeeCheck(action))
  ) {
    return { allowed: true };
  }

  // p1_task is the local task boundary. A managed employee still owns tasks created on its
  // laptop; the manager relationship must not turn those ad-hoc tasks into manager receipts.
  // Cross-device manager/direct-report/sibling operations remain on authenticated p1_employee.
  const localTaskOwner = taskEmployeeId(task);
  const ownsLocalTask =
    task?.delegatedExecution?.role !== 'manager' &&
    Boolean(callerEmployeeId) &&
    (localTaskOwner === callerEmployeeId ||
      task?.delegatedExecution?.employeeId === callerEmployeeId);
  const createsOrConfiguresLocalTask = !taskId && !requireLocalOwnership;

  return ownsLocalTask || createsOrConfiguresLocalTask
    ? { allowed: true }
    : {
        allowed: false,
        reason:
          'This task is not owned by the local employee agent. Manager and teammate task operations use p1_employee.',
      };
};
