import { FileStorageManager } from '../../../../core/file-storage-manager';
import { listEmployeeDevices } from '../../../../devices/employee-device-inventory';
import { EmployeeManagementService } from '../../../../agent/employee-management-service';
import { RemoteAccessService } from '../../../../remote/remote-access-service';
import { employeeDeviceSettings } from '../../../../devices/employee-device-settings';
import { readFleetHealth } from '../../../../devices/fleet-health';
import { readOperationsHealth, recordOperationsFeatures } from '../../../../devices/operations-health';
import type { FleetOperationsMetric, OperationsFeatureEvent } from '@aglit-ai/types';
import type { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import {
  executeEmployeeTaskOperation,
  getManagedEmployeeComputerLoad,
  listManagedEmployees,
} from '../../../../devices/employee-task-dispatch';
import { listEmployeeTasks } from '../../../../devices/employee-task-discovery';
import { requestEmployeeVmRestart } from '../../../../devices/employee-vm-restart';
import { validateGeneratedToolInput } from '../../../tool-input-schema-validation';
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

export class EmployeeTool extends BaseTool {
  get id(): string {
    return 'p1_employee';
  }

  get displayName(): string {
    return 'Employee';
  }

  get shortDescription(): string {
    return 'Discover team resources, delegate work, and reassign existing tasks with history';
  }

  get categories(): string[] {
    return ['Builder'];
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const result = await this.executeAction(args, context);
      const outcome = result._meta?.result as { success?: boolean; error?: unknown; message?: unknown; summary?: unknown } | undefined;
      if (!result.isError && outcome?.success !== false) return result;
      const message = [outcome?.error, outcome?.message, outcome?.summary, result._meta?.error,
        ...result.content.map(item => item.type === 'text' ? item.text : undefined)]
        .find(value => typeof value === 'string' && value.trim());
      return this.employeeFailure(args, message, result._meta);
    } catch (error) {
      return this.employeeFailure(args, error instanceof Error ? error.message : error);
    }
  }

  private employeeFailure(args: Record<string, unknown>, reason: unknown, meta?: Record<string, unknown>) {
    const detail = typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim().slice(0, 600) : '';
    const action = typeof args.action === 'string' ? args.action : '';
    const readOnly = action.startsWith('list') || ['get', 'get_run', 'computer_load'].includes(action);
    const nextStep = readOnly ? 'Check the destination and try the lookup again.'
      : 'Check the original task or request on the destination before trying again.';
    const summary = /account session expired|model account owner sign-in required/i.test(detail)
      ? 'This computer’s Aglit sign-in expired. Sign in to Aglit on this computer, then try again.'
      : /(?:timed? out|timeout|deadline exceeded)/i.test(detail)
        ? `The employee request timed out. ${nextStep}`
        : /(?:team roster could not be fully refreshed|not in the authenticated roster)/i.test(detail)
          ? 'Aglit could not confirm this employee on the team’s computers. Refresh the employee list, check for unavailable computers, and use the employee ID shown there.'
          : /\b(?:choose|remove|select|refresh|check|try again|use p1_task)\b/i.test(detail) ? detail
            : detail ? `${detail} ${nextStep}` : `Aglit could not confirm the employee request. ${nextStep}`;
    return this.createErrorResult(summary, { ...meta, result: { ...(meta?.result as object),
      action, success: false, summary, ...(detail ? { error: detail } : {}) } });
  }

  private async executeAction(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (args.action === 'record_operations') {
      if (!validateGeneratedToolInput('p1_employee', args).ok || !context?.employeeId || context.employeeTaskDelegation ||
          (await container.resolve(EmployeeManagementService).getInstalledEmployee()).id !== context.employeeId)
        return this.createErrorResult('Original enrolled computer and valid performance observations required');
      await recordOperationsFeatures(args.events as OperationsFeatureEvent[]);
      return this.createSuccessResult({
        success: true, action: 'record_operations', supports_relay_errors: true, supports_relay_routes: true,
      }, 'Recorded performance observations');
    }
    if (args.action === 'fleet_health') {
      if (!validateGeneratedToolInput('p1_employee', args).ok || !context?.employeeId || context.employeeTaskDelegation ||
        (await container.resolve(EmployeeManagementService).getInstalledEmployee()).id !== context.employeeId)
        return this.createErrorResult('Original enrolled computer and valid fleet health inputs required');
      if (args.operations_metric !== undefined && args.operations_only !== true)
        return this.createErrorResult('A performance metric requires an operations-only read');
      if (args.operations_only === true) {
        const operations = await readOperationsHealth(args.operations_metric as FleetOperationsMetric | undefined);
        return this.createSuccessResult({
          success: true, action: 'fleet_health', observed_at: new Date(operations.observed_at).toISOString(),
          partial: false, devices: [], operations,
        }, 'Read service health history');
      }
      return this.createSuccessResult(await readFleetHealth(args.local_only === true, context));
    }
    if (args.action === 'task_queue') {
      if (!validateGeneratedToolInput('p1_employee', args).ok || !context?.employeeId || context.employeeTaskDelegation)
        return this.createErrorResult('An authorized source computer is required');
      const { manage } = await import('../../../../task/manifest-queue');
      return this.createSuccessResult(await manage(container.resolve(FileStorageManager),args,context));
    }
    if (args.action === 'resize_group') {
      if (!validateGeneratedToolInput('p1_employee', args).ok || !context?.employeeId ||
          context.employeeTaskDelegation || (args.limit !== undefined && !Number.isSafeInteger(args.limit)) ||
          (await container.resolve(EmployeeManagementService).getInstalledEmployee()).id !== context.employeeId)
        return this.createErrorResult('Original enrolled computer and valid group settings required');
      const {resizeTaskGroup} = await import('../../../../task/task-slots');
      return this.createSuccessResult(await resizeTaskGroup(container.resolve(FileStorageManager),
        args.id as string, args.limit as number | undefined, args.owner as string | undefined));
    }
    if (args.action === 'team_task_ids') {
      if (!validateGeneratedToolInput('p1_employee', args).ok ||
        (args.prefix !== undefined) !== (args.expected_revision !== undefined) ||
        (args.task_id !== undefined && args.prefix !== undefined) || !context?.employeeId || context.employeeTaskDelegation ||
        (await container.resolve(EmployeeManagementService).getInstalledEmployee()).id !== context.employeeId)
        return this.createErrorResult('Original enrolled team computer and valid task ID inputs required');
      const { teamTaskIds } = await import('../../../../task/team-task-ids');
      const storage = container.resolve<FileStorageManager>('StorageManager');
      const value = await teamTaskIds(storage, args.team_id as string, args.task_id !== undefined ? { action: 'reserve', taskId: args.task_id as string } : args.prefix === undefined ? { action: 'read' }
        : { action: 'write', prefix: args.prefix as string, expectedRevision: args.expected_revision as number });
      return this.createSuccessResult({ action: 'team_task_ids', team_id: args.team_id, ...value });
    }
    if (args.action === 'apply_team_autopilot') {
      if (!validateGeneratedToolInput('p1_employee', args).ok || !context?.employeeId || context.employeeTaskDelegation ||
          (await container.resolve(EmployeeManagementService).getInstalledEmployee()).id !== context.employeeId)
        return this.createErrorResult('Original team computer and an authorized Autopilot request required');
      const { applyTeamAutopilot } = await import('../../../../remote/team-autopilot');
      const enabled = await applyTeamAutopilot(container.resolve<FileStorageManager>('StorageManager'),
        context.employeeId, args.team_id as string, args.request_id as string);
      return this.createSuccessResult({ action: 'apply_team_autopilot', team_id: args.team_id, enabled });
    }
    if (args.action === 'apply_team_invite_link') {
      if (!validateGeneratedToolInput('p1_employee', args).ok || !context?.employeeId || context.employeeTaskDelegation ||
          (await container.resolve(EmployeeManagementService).getInstalledEmployee()).id !== context.employeeId)
        return this.createErrorResult('Original team computer and valid invite-link inputs required');
      const { desktopTeamExtension, TEAM_UNAVAILABLE_MESSAGE } = await import('../../../../../edition');
      const extension = desktopTeamExtension();
      if (!extension) return this.createErrorResult(TEAM_UNAVAILABLE_MESSAGE);
      try {
        const deviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
        const value = await extension.syncTeamInviteLink(container.resolve<FileStorageManager>('StorageManager'),
          deviceId, args.team_id as string, args.request_id as string);
        return this.createSuccessResult({ action: 'apply_team_invite_link', ...value });
      } catch (error) {
        return this.createErrorResult(error instanceof Error ? error.message : 'Invite link could not be saved.');
      }
    }
    if (args.action === 'admit_team_computer') {
      if (!validateGeneratedToolInput('p1_employee', args).ok || !context?.employeeId || context.employeeTaskDelegation ||
          (await container.resolve(EmployeeManagementService).getInstalledEmployee()).id !== context.employeeId)
        return this.createErrorResult('Original team computer and valid admission inputs required');
      // Only the team's current administrator, from the verified remote request (never from args).
      const caller = (context?.metadata?.remoteAuth as { userEmail?: unknown } | undefined)?.userEmail;
      const email = typeof caller === 'string' && caller.trim() ? caller.trim().toLowerCase() : undefined;
      if (!email) return this.createErrorResult('Open this team computer from the Console as the team owner to admit a computer.');
      try {
        await container.resolve(RemoteAccessService).assertTeamSecurityAdministrator(args.team_id as string, email);
        const { issueTeamAdmission } = await import('../../../../remote/team-admission');
        const deviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
        return this.createSuccessResult(await issueTeamAdmission(container.resolve<FileStorageManager>('StorageManager'), deviceId, {
          teamId: args.team_id as string, joinerDeviceId: args.device_id as string,
          joinerFingerprint: args.public_key_fingerprint as string }));
      } catch (error) {
        return this.createErrorResult(error instanceof Error ? error.message : 'The computer could not be admitted.');
      }
    }
    if (args.action === 'team_security_status' || args.action === 'apply_team_security') {
      if (!validateGeneratedToolInput('p1_employee',args).ok || !context?.employeeId || context.employeeTaskDelegation ||
          (await container.resolve(EmployeeManagementService).getInstalledEmployee()).id !== context.employeeId)
        return this.createErrorResult('Original team device and valid security inputs required');
      const { teamSecurityStatus, applyTeamSecurity } = await import('../../../../remote/team-security');
      const storage = container.resolve<FileStorageManager>('StorageManager');
      const deviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
      return this.createSuccessResult(args.action === 'team_security_status'
        ? await teamSecurityStatus(storage,deviceId,args.team_id as string)
        : await applyTeamSecurity(storage,deviceId,args.certificate as Parameters<typeof applyTeamSecurity>[2]));
    }
    if (args.action === 'create_team') {
      if (!validateGeneratedToolInput('p1_employee', args).ok || !context?.employeeId || context.employeeTaskDelegation)
        return this.createErrorResult('Original employee session and valid team setup inputs required.');
      if ((await container.resolve(EmployeeManagementService).getInstalledEmployee()).id !== context.employeeId)
        return this.createErrorResult('Selected agent does not own this computer.');
      const team = await container.resolve(RemoteAccessService).createAccountTeam({ name: args.name as string,
        requestId: args.request_id as string }) as { teamId: string; teamName: string };
      return this.createSuccessResult({ action: 'create_team', team_id: team.teamId, team_name: team.teamName });
    }
    if (args.action === 'remove_registration') {
      if (!validateGeneratedToolInput('p1_employee', args).ok || !context?.employeeId ||
          context.employeeId !== args.employee_id || context.employeeTaskDelegation)
        return this.createErrorResult('An explicit original employee agent and device are required.');
      if ((await container.resolve(EmployeeManagementService).getInstalledEmployee()).id !== args.employee_id)
        return this.createErrorResult('Selected agent does not own the executing computer');
      await container.resolve(RemoteAccessService).removeEmployeeRegistration(args.device_id as string);
      return this.createSuccessResult({action:args.action,success:true,employee_id:context.employeeId,
        device_id:args.device_id,removed:true,data_deleted:false});
    }
    if (['discover_devices', 'attach_device', 'detach_device', 'list_device_interfaces', 'register_device', 'set_device_description'].includes(String(args.action))) {
      if (!validateGeneratedToolInput('p1_employee', args).ok)
        return this.createErrorResult('Invalid employee device input.');
      return this.createSuccessResult(await employeeDeviceSettings(args, context));
    }
    if (args.action === 'reassign_task') {
      if (!validateGeneratedToolInput('p1_employee', args).ok)
        return this.createErrorResult('Invalid task reassignment input.');
      const { reassignEmployeeTask } = await import('../../../../devices/task-reassignment');
      try {
        return this.createSuccessResult(await reassignEmployeeTask(args, context));
      } catch (error) {
        // A rejected handoff is a tool error, not an uncertain HTTP failure.
        return this.createErrorResult(error instanceof Error ? error.message : String(error));
      }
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
    args = { ...args };
    const action = typeof args.action === 'string' ? args.action : '';
    if (TASK_APPROVAL_ACTIONS.has(action) && !validateGeneratedToolInput('p1_employee', args).ok)
      return this.createErrorResult('Invalid scoped employee approval input.');
    if (action === 'list_tasks') {
      if (args.view !== undefined && args.view !== 'all' && args.view !== 'current_work')
        return this.createErrorResult('Choose view "all" or "current_work" when listing employee tasks.');
      const validation = validateGeneratedToolInput('p1_employee', args);
      if (!validation.ok) return this.createErrorResult('Invalid employee task discovery input');
      if (args.swarm_until !== undefined || args.swarm_minutes !== undefined) {
        if (args.groups_only || args.read_task || args.cursor || args.status || args.project_id || args.search || args.view)
          throw Error('Swarm reporting accepts owner, group, time and limit filters only');
      }
      if (args.groups_only === true) {
        if (!context?.employeeId || context.employeeTaskDelegation) throw Error('Original employee session required');
        const {listTaskGroups} = await import('../../../../task/task-slots');
        return this.createSuccessResult(await listTaskGroups(container.resolve(FileStorageManager),
          typeof args.cursor === 'string' ? args.cursor : undefined));
      }
      const discoveryArgs = Object.fromEntries(
        [
          'action',
          'employee_id',
          'search',
          'status',
          'project_id',
          'teamConcurrencyId', 'employeeConcurrencyId', 'swarm_until', 'swarm_minutes',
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
      const inventory = await listEmployeeDevices(context,
        typeof args.employee_id === 'string' ? args.employee_id : undefined);
      const installed = await container.resolve(EmployeeManagementService).getInstalledEmployee();
      // Only inspect the executing runtime, never fan out native setup checks
      // across the team. Device-bound discovery may omit the employee selector.
      const employees = inventory.employees;
      if ((args.employee_id && args.employee_id !== installed.id) || !employees?.some(employee => employee.employee_id === installed.id && employee.device_id))
        return this.createSuccessResult(inventory);
      const { callLocalSdkIpc } = await import('@aglit-ai/sdk');
      const read = async (action: string) => {
        const result = await callLocalSdkIpc({ method: 'POST', path: '/computer-use/control', body: { action } });
        if (!result || typeof result !== 'object' || (result as { success?: boolean }).success === false) throw Error('Native setup status unavailable');
        return result;
      };
      const [native, browser] = await Promise.allSettled([read('status'), read('browser-status')]);
      const permissions = native.status === 'fulfilled' ? (native.value as {
        permissions?: { supported?: boolean; screenRecording?: string; accessibility?: string };
      }).permissions : undefined;
      const extension = browser.status === 'fulfilled' ? browser.value as {
        installed?: boolean; enabled?: boolean; connected?: boolean; detectionAvailable?: boolean;
        errorCode?: string; permissionRequired?: string;
        managedExtension?: { state?: string; bundledVersion?: string; liveVersion?: string; message?: string };
      } : undefined;
      const managed = extension?.managedExtension;
      return this.createSuccessResult({ ...inventory, employees: employees.map(employee => employee.employee_id !== installed.id ? employee : {
        ...employee,
        setup: {
          permissions: permissions && { supported: permissions.supported, screenRecording: permissions.screenRecording, accessibility: permissions.accessibility },
          browser: extension && { installed: extension.installed, enabled: extension.enabled, connected: extension.connected, detectionAvailable: extension.detectionAvailable,
            // BROWSER_PROFILE_ACCESS_DENIED: a person must allow Google Chrome in Files & Folders.
            ...(extension.errorCode ? { errorCode: extension.errorCode, permissionRequired: extension.permissionRequired } : {}),
            ...(managed ? { managedExtension: { state: managed.state, bundledVersion: managed.bundledVersion,
              liveVersion: managed.liveVersion, message: managed.message } } : {}) },
        },
      }) });
    }
    if (action === 'list') {
      const roster = await listManagedEmployees(context, args.include_capacity === true);
      return this.createSuccessResult({ ...roster, action: 'list' });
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
    return executeEmployeeTaskOperation(args, context);
  }
}
