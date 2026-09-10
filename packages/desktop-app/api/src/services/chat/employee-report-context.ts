import type { ToolExecutionContext } from '../tool/tool-provider-types';
import type { Task } from '@aglit-ai/types';

// In-process admission only. JSON/tool arguments cannot construct this symbol.
const EMPLOYEE_REPORT = Symbol('authenticated-employee-report');
type EmployeeReportAuthor = { kind: 'agent'; id: string; displayName: string };
type EmployeeReportPolicy = {
  wake: boolean;
  author: EmployeeReportAuthor;
  report?: { taskId: string; workspaceId: string; sourceSessionId: string; status: string };
};
type ReportContext = ToolExecutionContext & { [EMPLOYEE_REPORT]?: EmployeeReportPolicy };

/** Visibility and attribution apply to every report; only completion/blockers may wake an idle owner. */
export function employeeReportContext(
  context: ToolExecutionContext,
  policy: EmployeeReportPolicy
): ToolExecutionContext {
  return {
    ...context,
    [EMPLOYEE_REPORT]: Object.freeze({
      ...policy,
      author: Object.freeze({ ...policy.author }),
      ...(policy.report ? { report: Object.freeze({ ...policy.report }) } : {}),
    }),
  } as ReportContext;
}

export function getEmployeeReportScope(
  context?: ToolExecutionContext
): EmployeeReportPolicy['report'] {
  return (context as ReportContext | undefined)?.[EMPLOYEE_REPORT]?.report;
}

/** A late completion for an accepted run stays visible without reopening its manager. */
export function isAcceptedEmployeeReport(
  context: ToolExecutionContext | undefined,
  task: Task | null,
  managerAgentId: string,
  sessionId: string
): boolean {
  const report = getEmployeeReportScope(context);
  const execution = task?.delegatedExecution;
  return Boolean(
    report?.status === 'completed' &&
    task?.status === 'completed' &&
    task.resolution === 'completed' &&
    task.id === report.taskId &&
    task.workspaceId === report.workspaceId &&
    execution?.role === 'manager' &&
    execution.taskId === report.taskId &&
    execution.managerAgentId === managerAgentId &&
    execution.originSessionId === sessionId &&
    execution.employeeAgentId === getEmployeeReportAuthor(context)?.id &&
    execution.sessionId === report.sourceSessionId
  );
}

export function isEmployeeReportContext(context?: ToolExecutionContext): boolean {
  return Boolean((context as ReportContext | undefined)?.[EMPLOYEE_REPORT]);
}

export function shouldWakeForEmployeeReport(context?: ToolExecutionContext): boolean {
  return (context as ReportContext | undefined)?.[EMPLOYEE_REPORT]?.wake === true;
}

export function getEmployeeReportAuthor(
  context?: ToolExecutionContext
): EmployeeReportAuthor | undefined {
  return (context as ReportContext | undefined)?.[EMPLOYEE_REPORT]?.author;
}
