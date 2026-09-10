import type { ToolExecutionContext } from '../tool/tool-provider-types';

// In-process admission only. JSON/tool arguments cannot construct this symbol.
const EMPLOYEE_REPORT = Symbol('authenticated-employee-report');
type EmployeeReportAuthor = { kind: 'agent'; id: string; displayName: string };
type EmployeeReportPolicy = { wake: boolean; author: EmployeeReportAuthor };
type ReportContext = ToolExecutionContext & { [EMPLOYEE_REPORT]?: EmployeeReportPolicy };

/** Visibility and attribution apply to every report; only completion/blockers may wake an idle owner. */
export function employeeReportContext(
  context: ToolExecutionContext, policy: EmployeeReportPolicy
): ToolExecutionContext {
  return { ...context, [EMPLOYEE_REPORT]: Object.freeze({ ...policy, author: Object.freeze({ ...policy.author }) }) } as ReportContext;
}

export function isEmployeeReportContext(context?: ToolExecutionContext): boolean {
  return Boolean((context as ReportContext | undefined)?.[EMPLOYEE_REPORT]);
}

export function shouldWakeForEmployeeReport(context?: ToolExecutionContext): boolean {
  return (context as ReportContext | undefined)?.[EMPLOYEE_REPORT]?.wake === true;
}

export function getEmployeeReportAuthor(context?: ToolExecutionContext): EmployeeReportAuthor | undefined {
  return (context as ReportContext | undefined)?.[EMPLOYEE_REPORT]?.author;
}
