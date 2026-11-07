import type { Task } from '@aglit-ai/types';
import { getTaskDefinitionEmployeeId } from '../../../../task/task-definition-contract';

export const isTeamTaskDependency = (
  task: Pick<Task, 'id'>,
  dependency: Pick<Task, 'id'> | null
): boolean =>
  Boolean(dependency && dependency.id !== task.id);

/** Reversible local scheduling controls; ownership is checked by TaskTool before mutation. */
export const isTaskPauseAction = (args: { action?: unknown; status?: unknown }): boolean =>
  args.action === 'pause_until' || (args.action === 'update' && args.status === 'paused');

const READ_ACTIONS = new Set(['get', 'get_run', 'list', 'list_runs', 'get_active_count', 'attention', 'get_notification_preferences']);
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
};

export type TaskActionAuthorization = { allowed: true } | { allowed: false; reason: string };

/** Local task authority comes from the authenticated employee context and stored definition.
 * Remote task operations use the current private employee tool channel. */
export const authorizeTaskAction = ({ action, task, taskId, callerEmployeeId,
  employeeIdProvided }: TaskActionAuthorizationInput): TaskActionAuthorization => {
  if (employeeIdProvided) return { allowed: false,
    reason: 'p1_task operates on local tasks. Use p1_employee for another computer.' };
  if (!callerEmployeeId) return { allowed: false, reason: 'Authenticated employee context required' };
  if (!taskId) return { allowed: true };
  if (!task || getTaskDefinitionEmployeeId(task) !== callerEmployeeId)
    return { allowed: false, reason: 'This task belongs to another employee.' };
  if (task.delegatedExecution?.role === 'manager' && !['get', 'get_run', 'list_runs'].includes(action))
    return { allowed: false, reason: 'Mirrored manager tasks are retired. Operate on the original employee task.' };
  return { allowed: true };
};
