import { container } from 'tsyringe';
import type { CallToolResult } from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { privateEmployeeRoster, executePrivateEmployeeTool } from './private-employee-tools';
export { readEmployeeTaskReference, saveEmployeeTaskReference, resolveEmployeeTaskReceiptId,
  isEmployeeTaskReceiptId, employeeTaskIdFromResolvedTask, type EmployeeTaskReference } from './employee-task-receipts';
export { listManagedEmployees, getManagedEmployeeComputerLoad } from './employee-directory';

const actions = new Set(['create','run','get','get_run','list_runs','update','cancel','resume','pause_until','continue',
  'list_pending_approvals','approve_pending_tool','reject_pending_tool']);
async function target(args: Record<string, unknown>, context?: ToolExecutionContext) {
  if (!context?.employeeId || !context.sessionId || context.employeeTaskDelegation ||
      typeof args.employee_id !== 'string' || !args.employee_id.trim()) throw Error('Original employee session and destination required');
  const storage = container.resolve(FileStorageManager);
  const roster = await privateEmployeeRoster(storage, context);
  const matches = roster.employees.filter(e => e.employeeId === args.employee_id);
  if (matches.length !== 1) throw Error('The destination employee is unavailable through the authorized private devices');
  if (matches[0].local) throw Error('Use p1_task for local employee tasks');
  return { storage, employee: matches[0], context };
}
/** The receiver applies canonical task ownership, lease and tool approvals. */
export async function authorizeEmployeeTaskControl(args: Record<string, unknown>, context?: ToolExecutionContext): Promise<void> {
  await target(args, context);
}
/** One canonical task operation over the existing paired, signed private tunnel.
 * No mirrored tasks, company package, manager inbox or second execution protocol. */
export async function executeEmployeeTaskOperation(args: Record<string, unknown>, context?: ToolExecutionContext,
  readOptions?: { deadlineAt: number }): Promise<CallToolResult> {
  if (!actions.has(String(args.action))) throw Error('Unsupported employee task operation');
  const selected = await target(args, context);
  const canonical = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'employee_id'));
  const signal = readOptions
    ? AbortSignal.any([...(selected.context.abortSignal ? [selected.context.abortSignal] : []),
      AbortSignal.timeout(Math.max(1, readOptions.deadlineAt - Date.now()))])
    : selected.context.abortSignal;
  const result = await executePrivateEmployeeTool(selected.storage, selected.employee, 'p1_task', canonical,
    { ...selected.context, abortSignal: signal });
  return { ...result, _meta: { ...result._meta, remoteEmployeeId:selected.employee.employeeId,
    remoteDeviceId:selected.employee.deviceId } } as CallToolResult;
}
