import { randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import type { CallToolResult } from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { privateEmployeeRosterFor, executePrivateEmployeeTool, openPrivateEmployeeTaskRunWatch } from './private-employee-tools';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { isEmployeeTaskReceiptId, linkEmployeeCompletionRun, safeEmployeeReferenceId,
  saveEmployeeTaskReference } from './employee-task-receipts';
export { readEmployeeTaskReference, saveEmployeeTaskReference, resolveEmployeeTaskReceiptId,
  isEmployeeTaskReceiptId, employeeTaskIdFromResolvedTask, type EmployeeTaskReference } from './employee-task-receipts';
export { listManagedEmployees, getManagedEmployeeComputerLoad } from './employee-directory';

const actions = new Set(['create','run','get','get_run','list_runs','update','cancel','resume','pause_until','continue',
  'list_pending_approvals','approve_pending_tool','reject_pending_tool']);
// Routing only: the signed private channel and the receiver still authorize every call.
// Re-reading every paired computer before each task operation (and the completion
// poller does several every 15s) overloaded the relay and slow peers, so their
// roster reads timed out and teammates looked disconnected. Reuse a recent match.
const ROUTE_TTL_MS = 60_000;
const routes = new Map<string, { at: number; employee: Awaited<ReturnType<typeof privateEmployeeRosterFor>>['employees'][number] }>();
export function clearEmployeeRouteCache() { routes.clear(); }
async function target(args: Record<string, unknown>, context?: ToolExecutionContext) {
  if (!context?.employeeId || !context.sessionId || context.employeeTaskDelegation ||
      typeof args.employee_id !== 'string' || !args.employee_id.trim()) throw Error('Original employee session and destination required');
  const storage = container.resolve(FileStorageManager);
  const key = `${context.employeeId}:${args.employee_id}`;
  const cached = routes.get(key);
  if (cached && Date.now() - cached.at < ROUTE_TTL_MS) return { storage, employee: cached.employee, context };
  // Only the destination computer is read; other computers being slow or offline cannot block it.
  const roster = await privateEmployeeRosterFor(storage, context, args.employee_id);
  const matches = roster.employees.filter(e => e.employeeId === args.employee_id);
  if (matches.length > 1) throw Error('More than one authorized device reported this employee. Refresh the roster and verify the destination before continuing.');
  if (!matches.length) {
    routes.delete(key);
    if (roster.unavailable.length) throw Error('The team roster could not be fully refreshed: ' +
      roster.unavailable.map(entry => `${entry.device_name || entry.device_id || 'account devices'}: ${entry.advisory}`).join('; ').slice(0, 400) +
      '. Retry shortly; do not re-pair for this error.');
    throw Error('The destination employee was not found on authorized devices. Refresh the roster and verify the employee ID.');
  }
  if (matches[0].local) throw Error('Use p1_task for local employee tasks');
  const now = Date.now();
  for (const employee of roster.employees) if (!employee.local && roster.employees.filter(e => e.employeeId === employee.employeeId).length === 1)
    routes.set(`${context.employeeId}:${employee.employeeId}`, { at: now, employee });
  return { storage, employee: matches[0], context };
}
/** The receiver applies canonical task ownership, lease and tool approvals. */
export async function authorizeEmployeeTaskControl(args: Record<string, unknown>, context?: ToolExecutionContext): Promise<void> {
  await target(args, context);
}

export async function bindEmployeeTaskRunWatch(employeeId: string, taskId: string, runId: string,
  context: ToolExecutionContext, signal: AbortSignal): Promise<() => Promise<Response>> {
  const selected = await target({ employee_id: employeeId }, { ...context, abortSignal: signal });
  signal.throwIfAborted();
  return () => openPrivateEmployeeTaskRunWatch(selected.storage, selected.employee, taskId, runId, signal);
}

/** One canonical task operation over the existing paired, signed private tunnel.
 * No mirrored tasks, company package, manager inbox or second execution protocol. */
export async function executeEmployeeTaskOperation(args: Record<string, unknown>, context?: ToolExecutionContext,
  readOptions?: { deadlineAt: number }): Promise<CallToolResult> {
  if (!actions.has(String(args.action))) throw Error('Unsupported employee task operation');
  const selected = await target(args, context);
  const canonical = { ...args };
  delete canonical.employee_id;
  if (canonical.action === 'cancel') delete canonical.reason;
  const signal = readOptions
    ? AbortSignal.any([...(selected.context.abortSignal ? [selected.context.abortSignal] : []),
      AbortSignal.timeout(Math.max(1, readOptions.deadlineAt - Date.now()))])
    : selected.context.abortSignal;
  const requestId = randomUUID();
  const result = await executePrivateEmployeeTool(selected.storage, selected.employee, 'p1_task', canonical,
    { ...selected.context, abortSignal: signal }, undefined, requestId).catch(error => {
    // A failed call may mean the employee moved; route the next call from a fresh roster.
    routes.delete(`${context!.employeeId}:${String(args.employee_id)}`);
    throw error;
  });
  const outcome = result._meta?.result;
  const requestedTaskId = typeof args.task_id === 'string' ? args.task_id.trim() :
    typeof args.taskId === 'string' ? args.taskId.trim() : undefined;
  if (!result.isError && outcome?.success === true && outcome.action === args.action &&
      isEmployeeTaskReceiptId(outcome.taskId) && safeEmployeeReferenceId(context?.employeeId) &&
      safeEmployeeReferenceId(context?.sessionId)) {
    const sourceDeviceId = getLocalSessionDeviceId();
    try {
      if (args.action === 'create' && sourceDeviceId && outcome.task?.id === outcome.taskId &&
          outcome.task.kind !== 'project' && typeof outcome.task.ticketId === 'string') {
        await saveEmployeeTaskReference(selected.storage, context.employeeId, {
          delegation: { version: 1, requestId, managerEmployeeId: context.employeeId, sourceDeviceId,
            targetDeviceId: selected.employee.deviceId, employeeId: selected.employee.employeeId,
            originSessionId: context.sessionId, employeeTaskId: outcome.taskId },
          employeeDisplayName: selected.employee.name,
          completionDelivery: { ticketId: outcome.task.ticketId },
          updatedAt: new Date().toISOString(),
        });
      } else if (args.action === 'run' && requestedTaskId && sourceDeviceId &&
          outcome.employeeId === selected.employee.employeeId && safeEmployeeReferenceId(outcome.runId) &&
          safeEmployeeReferenceId(outcome.sessionId)) {
        await linkEmployeeCompletionRun(selected.storage, context.employeeId, sourceDeviceId,
          outcome.taskId, requestedTaskId, selected.employee.employeeId, selected.employee.deviceId,
          outcome.runId, outcome.sessionId);
      }
    } catch (error) {
      console.warn('[EmployeeCompletion] Could not save the completion binding:', error);
    }
  }
  return { ...result, _meta: { ...result._meta, remoteEmployeeId:selected.employee.employeeId,
    remoteDeviceId:selected.employee.deviceId } } as CallToolResult;
}
