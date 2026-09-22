import type { Task } from '@aglit-ai/types';
import type { EmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';

const READ_ACTIONS = new Set(['get', 'get_run', 'list', 'list_runs', 'get_active_count']);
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
]);
const DELEGATED_ACTIONS = new Set(['create', ...MANAGER_ROUTED_TASK_ACTIONS]);

export const taskActionIdentifier = (
  action: string,
  args: { task_id?: unknown; taskId?: unknown }
): string | undefined => {
  const value = ['resume', 'pause_until', 'continue'].includes(action) ? args.task_id : args.taskId;
  return typeof value === 'string' && value ? value : undefined;
};

type TaskActionAuthorizationInput = {
  action: string;
  task: Task | null;
  taskId?: string;
  callerAgentId?: string;
  callerSessionId?: string;
  employeeIdProvided: boolean;
  managedEmployeeHasManager: boolean;
  delegation?: EmployeeTaskDelegation;
};

export type TaskActionAuthorization = { allowed: true } | { allowed: false; reason: string };

export const authorizeTaskAction = ({
  action,
  task,
  taskId,
  callerAgentId,
  callerSessionId,
  employeeIdProvided,
  managedEmployeeHasManager,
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
      (action !== 'create' && taskId !== delegation.employeeTaskId)
    ) {
      return {
        allowed: false,
        reason: 'Employee task operation is outside the delegated task scope',
      };
    }
    return { allowed: true };
  }

  if (!managedEmployeeHasManager || !taskActionNeedsManagedEmployeeCheck(action)) {
    return { allowed: true };
  }

  const resumesOwningSessionTask =
    action === 'resume' &&
    task?.chatSessionId === callerSessionId &&
    task?.delegatedExecution?.role !== 'manager' &&
    (!task?.delegatedExecution?.employeeAgentId ||
      task?.delegatedExecution.employeeAgentId === callerAgentId);

  return resumesOwningSessionTask
    ? { allowed: true }
    : {
        allowed: false,
        reason:
          'Local task management belongs to your manager. Report progress on the assigned task. Roster and teammate follow-ups use p1_employee.',
      };
};
