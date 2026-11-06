import { EmployeeManagementService } from '../../../../agent/employee-management-service';
import { RemoteAccessService } from '../../../../remote/remote-access-service';
import { employeeDeviceSettings } from '../../../../devices/employee-device-settings';
import { omitRetiredWorkspaceSelectors } from './workspace-scope';
import type { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import {
  executeEmployeeTaskOperation,
  getManagedEmployeeComputerLoad,
  listManagedEmployees,
  type EmployeeTaskReference,
} from '../../../../devices/employee-task-dispatch';
import { scopeEmployeeTaskResult } from '../../../../devices/employee-task-result';
import { readEmployeeDelegationCapability, employeeDelegationCreateDenial } from '../../../../devices/employee-delegation-capability';
import { listEmployeeTasks } from '../../../../devices/employee-task-discovery';
import { requestEmployeeVmRestart } from '../../../../devices/employee-vm-restart';
import { validateGeneratedToolInput } from '../../../tool-input-schema-validation';
import { TaskService } from '../../../../task/task-service';
import { container } from 'tsyringe';
import { TASK_APPROVAL_ACTIONS } from '../../../../task/task-approval-oversight';

const EMPLOYEE_ACTIONS = new Set([
  'restart_vm',
  'list',
  'list_devices',
  'list_tasks',
  'computer_load',
  'create',
  'continue',
  'run',
  'get',
  'get_run',
  'list_runs',
  'update',
  'resume',
  'pause_until',
  'cancel',
  'list_pending_approvals',
  'approve_pending_tool',
  'reject_pending_tool',
]);

const EMPLOYEE_ID_REQUIRED = new Set([
  'restart_vm',
  'computer_load',
  'create',
  'continue',
  'run',
  'get',
  'get_run',
  'list_runs',
  'update',
  'resume',
  'pause_until',
  'cancel',
  'list_pending_approvals',
  'approve_pending_tool',
  'reject_pending_tool',
]);

const recoveredDraftHasNoRun = (result: CallToolResult): boolean => {
  const outcome = result._meta?.result;
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) return false;
  const record = outcome as Record<string, unknown>;
  const task =
    record.task && typeof record.task === 'object' && !Array.isArray(record.task)
      ? (record.task as Record<string, unknown>)
      : null;
  return (
    record.action === 'get' &&
    task?.status === 'draft' &&
    typeof record.runId !== 'string' &&
    typeof record.sessionId !== 'string' &&
    typeof task.chatSessionId !== 'string'
  );
};

const hasDurableRunAdmission = (result: CallToolResult): boolean => {
  const outcome = result._meta?.result;
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) return false;
  const record = outcome as Record<string, unknown>;
  return (
    record.action === 'run' &&
    ['started', 'queued', 'waiting', 'paused'].includes(String(record.status ?? ''))
  );
};

export class EmployeeTool extends BaseTool {
  get id(): string {
    return 'p1_employee';
  }

  get displayName(): string {
    return 'Employee';
  }

  get shortDescription(): string {
    return 'List employees and their devices, discover team tasks, and delegate work';
  }

  get categories(): string[] {
    return ['Builder'];
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (args.action === 'remove_registration') {
      if (!validateGeneratedToolInput('p1_employee', args).ok || !context?.employeeId ||
          context.employeeId !== args.employee_id || context.employeeTaskDelegation)
        return this.createErrorResult('An explicit original employee agent and device are required.');
      if ((await container.resolve(EmployeeManagementService).getInstalledEmployee()).id !== args.employee_id)
        return this.createErrorResult('Selected agent does not own this employee registration');
      await container.resolve(RemoteAccessService).removeEmployeeRegistration(args.device_id as string);
      return this.createSuccessResult({action:args.action,success:true,employee_id:context.employeeId,
        device_id:args.device_id,removed:true,data_deleted:false});
    }
    if (['discover_devices', 'attach_device', 'detach_device', 'list_device_interfaces', 'register_device'].includes(String(args.action))) {
      if (!validateGeneratedToolInput('p1_employee', args).ok)
        return this.createErrorResult('Invalid employee device input.');
      return this.createSuccessResult(await employeeDeviceSettings(args, context));
    }
    if (args.action === 'list_runs' && !validateGeneratedToolInput('p1_employee', args).ok)
      return this.createErrorResult('Invalid employee run list input.');
    if (args.action === 'restart_vm') {
      if (!validateGeneratedToolInput('p1_employee', args).ok)
        return this.createErrorResult('Invalid employee restart input.');
      return this.createSuccessResult(await requestEmployeeVmRestart(
        args.employee_id as string,
        typeof args.request_id === 'string' ? args.request_id : undefined,
        context
      ));
    }
    // Validate before capability reads or any normal create admission. Unknown
    // fields cannot turn a malformed request into qualifying denial evidence.
    if (['list', 'list_devices', 'create'].includes(String(args.action)) && !validateGeneratedToolInput('p1_employee', args).ok)
      return this.createErrorResult('Invalid employee discovery or create input.');
    args = omitRetiredWorkspaceSelectors(args);
    const action = typeof args.action === 'string' ? args.action : '';
    if (TASK_APPROVAL_ACTIONS.has(action) && !validateGeneratedToolInput('p1_employee', args).ok)
      return this.createErrorResult('Invalid scoped employee approval input.');
    if (action === 'list_tasks') {
      const validation = validateGeneratedToolInput('p1_employee', args);
      if (!validation.ok) return this.createErrorResult('Invalid employee task discovery input');
      const discoveryArgs = Object.fromEntries(
        [
          'action',
          'employee_id',
          'search',
          'status',
          'project_id',
          'limit',
          'cursor',
          'view',
          'read_task',
        ]
          .filter(key => args[key] !== undefined)
          .map(key => [key, args[key]])
      );
      return this.createSuccessResult(await listEmployeeTasks(discoveryArgs, context));
    }
    if (!action || !EMPLOYEE_ACTIONS.has(action)) {
      return this.createErrorResult(
        'action is required. Valid p1_employee actions: list, list_devices, list_tasks, computer_load, restart_vm, create, continue, run, get, get_run, list_runs, update, resume, pause_until, cancel. Local tasks stay on p1_task.'
      );
    }
    if (action === 'list_devices') {
      const roster = await listManagedEmployees(context);
      const entries = [roster.self, ...(Array.isArray(roster.teammates) ? roster.teammates : [])]
        .filter((value): value is Record<string, unknown> => Boolean(value && typeof value === 'object'));
      const selected = typeof args.employee_id === 'string'
        ? entries.filter(entry => entry.employee_id === args.employee_id) : entries;
      if (args.employee_id && selected.length !== 1) return this.createErrorResult('Employee is not in the authenticated roster.');
      return this.createSuccessResult({ success: true, action, employees: selected.map(entry => ({
         employee_id: entry.employee_id, device_id: entry.device_id, name: entry.name,
        devices: Array.isArray(entry.registered_devices) ? entry.registered_devices : [],
      })) });
    }
    if (action === 'list') {
      const roster = await listManagedEmployees(context, args.include_capacity === true);
      const delegationCapability = await readEmployeeDelegationCapability(context);
      return this.createSuccessResult({ ...roster, action: 'list', delegationCapability });
    }
    if (EMPLOYEE_ID_REQUIRED.has(action) && typeof args.employee_id !== 'string') {
      return this.createErrorResult(
        'employee_id is required for employee reads and mutations. Use p1_task for local tasks on this laptop.'
      );
    }
    if (action === 'computer_load') {
      return this.createSuccessResult(
        await getManagedEmployeeComputerLoad(args.employee_id as string, context)
      );
    }
    if (action === 'create') {
      const capability = await readEmployeeDelegationCapability(context);
      const denial = employeeDelegationCreateDenial(args, context, capability);
      if (denial) {
        const error = 'No enrolled same-team peer is available';
        return this.createErrorResult(error, {
          result: { success: false, action: 'error', error, delegationDenial: denial },
        });
      }
    }
    let result = await executeEmployeeTaskOperation(args, context);
    let reference = result._meta?.employeeTask as EmployeeTaskReference | undefined;
    const createDisposition = result._meta?.employeeTaskCreateDisposition;
    if (
      action === 'create' &&
      !result.isError &&
      reference &&
      context &&
      createDisposition !== 'existing'
    ) {
      // A delegation is useful only once it owns a durable run/chat. Start it as part of the
      // create operation so capacity-blocked work still has one persistent conversation. Keep a
      // distinct deterministic execution id: create and run are independently replay-safe.
      // Current employees create and admit the task in one signed request. Retain the
      // separate run for older deployed employees during a mixed-version rollout.
      if (!hasDurableRunAdmission(result)) {
        result = await executeEmployeeTaskOperation(
          {
            action: 'run',
            employee_id: args.employee_id,
            taskId: reference.delegation.employeeTaskId,
            focus: false,
          },
          { ...context, id: `${context.id}:employee-auto-run` }
        );
        reference = result._meta?.employeeTask as EmployeeTaskReference | undefined;
      }
      if (!result.isError && reference && recoveredDraftHasNoRun(result)) {
        // The exact recovery read proves the first launch did not allocate a run or session.
        // Retry once with a distinct signed execution id; never retry an admitted launch.
        result = await executeEmployeeTaskOperation(
          {
            action: 'run',
            employee_id: args.employee_id,
            taskId: reference.delegation.employeeTaskId,
            focus: false,
          },
          { ...context, id: `${context.id}:employee-auto-run-retry` }
        );
        reference = result._meta?.employeeTask as EmployeeTaskReference | undefined;
      }
    }
    // Preserve the concrete employee-side validation/transport failure. Trying to
    // scope a failed auto-run as a canonical task replaces the useful cause with a
    // misleading "Canonical manager task is unavailable" error.
    if (result.isError) {
      return result;
    }
    if (!reference && action === 'continue' && !result.isError) {
      return result;
    }
    if (!reference || !context?.employeeId) {
      throw new Error('Delegated task receipt is missing');
    }
    if (reference.peerCoordination) {
      return result;
    }
    const managerTask = await container
      .resolve(TaskService)
      // Delegated et-* tasks are local authenticated replicas. Use the exact
      // delegated lookup so managed-workspace alias resolution cannot hide the
      // canonical task that executeEmployeeTaskOperation just persisted.
      .getDelegatedTaskForExecution(reference.delegation.employeeTaskId);
    if (!managerTask) {
      if (action === 'create' && createDisposition === 'existing') return result;
      throw new Error('Canonical manager task is unavailable');
    }
    return scopeEmployeeTaskResult(result, reference, managerTask, context.employeeId);
  }
}
