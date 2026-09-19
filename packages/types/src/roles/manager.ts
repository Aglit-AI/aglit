import { IC_TOOL_ACTIONS } from './ic';

/** Manager = IC set plus roster/delegation. No agent-creation or pack-publish tools. */
export const MANAGER_TOOL_ACTIONS: Record<string, string[]> = {
  ...IC_TOOL_ACTIONS,
  p1_task: [...IC_TOOL_ACTIONS.p1_task, 'create', 'run', 'get_run', 'list_runs'],
  p1_employee: [
    'list',
    'computer_load',
    'get',
    'create',
    'continue',
    'run',
    'get_run',
    'list_runs',
    'update',
    'resume',
    'pause_until',
  ],
  p1_system: [...IC_TOOL_ACTIONS.p1_system, 'computer_metrics'],
};
