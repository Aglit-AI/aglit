import type { ToolExecutionContext } from '../tool/tool-provider-types';

export const PRIVATE_TASK_CONTINUATION_EMPLOYEE_META = 'privateTaskContinuationEmployeeId';

export type TaskContinuationAuthor = {
  kind: 'agent' | 'system';
  id: string;
  displayName: string;
  role?: string;
  origin?: import('@aglit-ai/types').MessageOrigin;
};
const TASK_CONTINUATION_AUTHOR = Symbol('authenticated-task-continuation-author');
type AuthoredContext = ToolExecutionContext & {
  [TASK_CONTINUATION_AUTHOR]?: TaskContinuationAuthor;
};

/** Internal provenance, separate from the employee run's execution ownership. */
export function withTaskContinuationAuthor(
  context: ToolExecutionContext,
  author?: TaskContinuationAuthor
): ToolExecutionContext {
  return author
    ? ({ ...context, [TASK_CONTINUATION_AUTHOR]: Object.freeze({ ...author }) } as AuthoredContext)
    : context;
}

export function getTaskContinuationAuthor(
  context?: ToolExecutionContext
): TaskContinuationAuthor | undefined {
  return (context as AuthoredContext | undefined)?.[TASK_CONTINUATION_AUTHOR];
}
