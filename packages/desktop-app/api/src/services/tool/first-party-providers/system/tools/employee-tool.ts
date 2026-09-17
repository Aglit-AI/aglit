import type { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import {
  executeEmployeeTaskOperation,
  listManagedEmployees,
  type EmployeeTaskReference,
} from '../../../../devices/employee-task-dispatch';
import { scopeEmployeeTaskResult } from '../../../../devices/employee-task-result';
import { TaskService } from '../../../../task/task-service';
import { container } from 'tsyringe';

const EMPLOYEE_ACTIONS = new Set([
  'list',
  'create',
  'continue',
  'run',
  'get',
  'get_run',
  'list_runs',
  'update',
  'resume',
  'pause_until',
]);

const EMPLOYEE_ID_REQUIRED = new Set([
  'create',
  'continue',
  'run',
  'get',
  'get_run',
  'list_runs',
  'update',
  'resume',
  'pause_until',
]);

export class EmployeeTool extends BaseTool {
  get id(): string {
    return 'p1_employee';
  }

  get displayName(): string {
    return 'Employee';
  }

  get shortDescription(): string {
    return 'List teammates and delegate work to employee laptops';
  }

  get categories(): string[] {
    return ['Builder'];
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = typeof args.action === 'string' ? args.action : '';
    if (!action || !EMPLOYEE_ACTIONS.has(action)) {
      return this.createErrorResult(
        'action is required. Valid p1_employee actions: list, create, continue, run, get, get_run, list_runs, update, resume, pause_until. Local tasks stay on p1_task.'
      );
    }
    if (action === 'list') {
      const roster = await listManagedEmployees(
        context,
        typeof args.workspace_id === 'string' ? args.workspace_id : undefined,
        args.include_capacity === true
      );
      return this.createSuccessResult({ ...roster, action: 'list' });
    }
    if (EMPLOYEE_ID_REQUIRED.has(action) && typeof args.employee_id !== 'string') {
      return this.createErrorResult(
        'employee_id is required for p1_employee mutations. Use p1_task for local tasks on this laptop.'
      );
    }
    const result = await executeEmployeeTaskOperation(args, context);
    const reference = result._meta?.employeeTask as EmployeeTaskReference | undefined;
    if (!reference || !context?.agentId) {
      throw new Error('Delegated task receipt is missing');
    }
    if (reference.peerCoordination) {
      return result;
    }
    const managerTask = await container
      .resolve(TaskService)
      .getTaskForExecution(reference.delegation.employeeTaskId);
    if (!managerTask) {
      throw new Error('Canonical manager task is unavailable');
    }
    return scopeEmployeeTaskResult(result, reference, managerTask, context.agentId);
  }
}
