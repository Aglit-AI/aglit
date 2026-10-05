import { promises as fs } from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import registeredDevices from '../../../../../public-api/src/worker/registered-device-catalog.json';
import { FileStorageManager } from '../core/file-storage-manager';
import { getDeviceId } from '../remote/remote-access-service';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import {
  getManagedWorkspaceDeviceAssignments,
  getManagedWorkspaceAgent,
} from '../workspace/workspace-service';
import { fetchEmployeeCapacity } from './employee-capacity';
import {
  resolveEmployeeDeviceInventory,
  selectEmployeeDirectoryAssignments,
} from './registered-device-service';
import {
  readEmployeeTaskReference,
  referencePath,
  safeEmployeeReferenceId as safeId,
  type EmployeeTaskReference,
} from './employee-task-receipts';

type ManagedWorkspaceDeviceAssignment = Awaited<
  ReturnType<typeof getManagedWorkspaceDeviceAssignments>
>[number];

export function resolveEmployeeActor(
  assignments: ManagedWorkspaceDeviceAssignment[],
  agentId: string,
  sourceDeviceId: string
): ManagedWorkspaceDeviceAssignment | undefined {
  const exact = assignments.filter(
    entry => entry.agentId === agentId && entry.primaryLaptopDeviceId === sourceDeviceId
  );
  if (exact.length === 1) return exact[0];

  const agentAssignments = assignments.filter(entry => entry.agentId === agentId);
  if (agentAssignments.length !== 1) return undefined;
  const actor = agentAssignments[0];
  const localEmployee = assignments.find(entry => entry.primaryLaptopDeviceId === sourceDeviceId);
  // A manager chat may be routed through a direct report's signed laptop. In that case the
  // device owner, not the remote agent persona, is the authorized sender. This preserves the
  // device-bound audit identity and lets same-team peers coordinate without impersonating the
  // manager's laptop.
  return localEmployee?.managerEmployeeId === actor.employeeId ? localEmployee : undefined;
}

/** Discovery is code-owned; live capacity reads require explicit opt-in. */
export async function listManagedEmployees(
  context?: ToolExecutionContext,
  workspaceId?: string,
  includeCapacity = false
): Promise<Record<string, unknown>> {
  if (!context?.agentId) throw new Error('Employee discovery requires an agent session');
  const storage = container.resolve(FileStorageManager);
  const workspace = await resolveWorkspaceScope(storage, { workspaceId }, context);
  if (!workspace.workspaceId) throw new Error('Employee discovery requires a company pack');
  if (workspace.workspaceIdSource !== 'explicit' && workspace.workspaceIdSource !== 'session') {
    throw new Error('Employee discovery requires an explicit or session company pack');
  }
  const sourceDeviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, workspace.workspaceId);
  if (assignments.length === 0)
    return { success: true, action: 'list', self: null, employees: [], teammates: [] };
  const self = resolveEmployeeActor(assignments, context.agentId, sourceDeviceId);
  if (!self) throw new Error('The current agent is not assigned to this employee laptop');
  const reports = assignments.filter(entry => entry.managerEmployeeId === self.employeeId);
  const teammates = assignments.filter(
    entry =>
      entry.employeeId !== self.employeeId &&
      entry.employeeId !== self.managerEmployeeId &&
      entry.managerEmployeeId !== self.employeeId
  );
  const directoryAssignments = selectEmployeeDirectoryAssignments(
    assignments,
    [self, ...reports, ...teammates].map(entry => entry.employeeId)
  );
  const describe = async (employee: typeof self) => {
    const profile = await getManagedWorkspaceAgent(
      storage,
      workspace.workspaceId!,
      employee.agentId
    );
    if (!profile?.name) throw new Error('The code-owned employee profile is unavailable');
    return {
      employee_id: employee.employeeId,
      name: profile.name,
      description: profile.description ?? profile.shortDescription ?? '',
      agent_id: employee.agentId,
      device_id: employee.primaryLaptopDeviceId,
      registered_devices: resolveEmployeeDeviceInventory(registeredDevices, directoryAssignments, {
        workspaceId: workspace.workspaceId!,
        agentId: employee.agentId,
        primaryLaptopDeviceId: employee.primaryLaptopDeviceId,
      }).devices,
      ...(employee.managerEmployeeId ? { manager_employee_id: employee.managerEmployeeId } : {}),
    };
  };
  const references: EmployeeTaskReference[] = [];
  const directory = path.dirname(referencePath(storage, self.agentId, 'et-' + '0'.repeat(40)));
  let filenames: string[] = [];
  // Fresh capacity is authoritative for current work; do not also load historical receipts.
  if (!includeCapacity) {
    try {
      filenames = await fs.readdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  for (const filename of filenames.filter(name => /^et-[a-f0-9]{40}\.json$/.test(name))) {
    try {
      const reference = await readEmployeeTaskReference(
        storage,
        self.agentId,
        filename.slice(0, -5)
      );
      if (
        reference.delegation.workspaceId !== workspace.workspaceId ||
        reference.delegation.managerEmployeeId !== self.employeeId ||
        reference.delegation.sourceDeviceId !== sourceDeviceId
      )
        continue;
      const assigned = reports.find(
        report =>
          report.employeeId === reference.delegation.employeeId &&
          report.agentId === reference.delegation.agentId &&
          report.primaryLaptopDeviceId === reference.delegation.targetDeviceId
      );
      if (!assigned) continue;
      references.push(reference);
    } catch (error) {
      // A malformed or dangling receipt cannot hide unrelated assigned employees.
      console.warn('[EmployeeTaskDispatch] Skipping invalid directory receipt', {
        taskId: filename.slice(0, -5),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  // One bounded fan-out, never a recurring UI poll or a provider launch.
  const capacities = includeCapacity
    ? await Promise.all(
        reports.map(report =>
          fetchEmployeeCapacity(
            workspace.workspaceId!,
            self.agentId,
            sourceDeviceId,
            report.employeeId,
            context
          )
        )
      )
    : [];
  const teammateCapacities = includeCapacity
    ? await Promise.all(
        teammates.map(teammate =>
          fetchEmployeeCapacity(
            workspace.workspaceId!,
            self.agentId,
            sourceDeviceId,
            teammate.employeeId,
            context
          )
        )
      )
    : [];
  const employees = [];
  for (const [index, report] of reports.entries()) {
    employees.push({
      ...(await describe(report)),
      ...(includeCapacity
        ? { capacity: capacities[index] }
        : {
            delegated_tasks: references
              .filter(
                reference =>
                  reference.delegation.employeeId === report.employeeId &&
                  reference.delegation.workspaceId === workspace.workspaceId &&
                  reference.delegation.managerEmployeeId === self.employeeId
              )
              .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
              .slice(0, 20)
              .map(reference => {
                const task = reference.latestResult?.task as Record<string, unknown> | undefined;
                return {
                  task_id: reference.delegation.employeeTaskId,
                  name: task?.name ?? reference.handoff?.task_name,
                  status:
                    reference.lastKnownStatus?.status ??
                    task?.status ??
                    reference.latestResult?.status ??
                    'unknown',
                  ...(reference.lastKnownStatus
                    ? { status_updated_at: reference.lastKnownStatus.observedAt }
                    : {}),
                  updated_at: reference.updatedAt,
                };
              }),
          }),
    });
  }
  const teammateEntries = [];
  for (const [index, teammate] of teammates.entries()) {
    teammateEntries.push({
      ...(await describe(teammate)),
      ...(includeCapacity ? { capacity: teammateCapacities[index] } : {}),
    });
  }
  const manager = assignments.find(entry => entry.employeeId === self.managerEmployeeId);
  return {
    success: true,
    action: 'list',
    self: await describe(self),
    ...(manager ? { manager: await describe(manager) } : {}),
    employees,
    teammates: teammateEntries,
  };
}

/** One authenticated, read-only employee load snapshot for allocation decisions. */
export async function getManagedEmployeeComputerLoad(
  employeeId: string,
  context?: ToolExecutionContext,
  workspaceId?: string
): Promise<Record<string, unknown>> {
  if (!context?.agentId || !safeId(employeeId))
    throw new Error('Employee load requires a manager agent session and employee_id');
  const storage = container.resolve(FileStorageManager);
  const workspace = await resolveWorkspaceScope(storage, { workspaceId }, context);
  if (!workspace.workspaceId) throw new Error('Employee load requires a company pack');
  const sourceDeviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, workspace.workspaceId);
  const self = resolveEmployeeActor(assignments, context.agentId, sourceDeviceId);
  if (!self) throw new Error('The current agent is not assigned to this employee laptop');
  const employee = assignments.find(
    entry => entry.employeeId === employeeId && entry.employeeId !== self.employeeId
  );
  if (!employee) throw new Error('The requested employee is not another assigned workspace employee');
  const profile = await getManagedWorkspaceAgent(storage, workspace.workspaceId, employee.agentId);
  if (!profile?.name) throw new Error('The code-owned employee profile is unavailable');
  const capacity = await fetchEmployeeCapacity(
    workspace.workspaceId,
    self.agentId,
    sourceDeviceId,
    employee.employeeId,
    context
  );
  return {
    success: true,
    action: 'computer_load',
    employee: {
      employee_id: employee.employeeId,
      name: profile.name,
      agent_id: employee.agentId,
      device_id: employee.primaryLaptopDeviceId,
    },
    capacity,
  };
}
