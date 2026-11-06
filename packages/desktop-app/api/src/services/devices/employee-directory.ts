import { hasEmployeeTaskHost } from '@aglit-ai/types/employee-task-delegation';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import { managedRuntimeCatalog as registeredDevices } from '../core/managed-runtime-data';
import { FileStorageManager } from '../core/file-storage-manager';
import { RemoteAccessService } from '../remote/remote-access-service';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import {
  getManagedWorkspaceDeviceAssignments,
  getManagedWorkspaceAgent,
} from '../workspace/workspace-service';
import { fetchEmployeeCapacity, readLocalEmployeeCapacity } from './employee-capacity';
import { customerPhoneScope } from './customer-phone-scope';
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

type EmployeeTaskHostAssignment = ManagedWorkspaceDeviceAssignment & { primaryLaptopDeviceId: string };

export function resolveEmployeeActor(
  assignments: ManagedWorkspaceDeviceAssignment[],
  employeeId: string,
  sourceDeviceId: string
): EmployeeTaskHostAssignment | undefined {
  if (!sourceDeviceId) return undefined;
  const hosts = assignments.filter(hasEmployeeTaskHost);
  const exact = hosts.filter(
    entry => entry.employeeId === employeeId && entry.primaryLaptopDeviceId === sourceDeviceId
  );
  if (exact.length === 1) return exact[0];

  const agentAssignments = assignments.filter(entry => entry.employeeId === employeeId);
  if (agentAssignments.length !== 1 || !hasEmployeeTaskHost(agentAssignments[0])) return undefined;
  const localEmployee = hosts.find(entry => entry.primaryLaptopDeviceId === sourceDeviceId);
  // A manager chat may be routed through a direct report's signed laptop. In that case the
  // device owner, not the remote agent persona, is the authorized sender. This preserves the
  // device-bound audit identity and lets same-team peers coordinate without impersonating the
  // manager's laptop.
  return localEmployee;
}

/** Discovery is code-owned; live capacity reads require explicit opt-in. */
export async function listManagedEmployees(
  context?: ToolExecutionContext,
  includeCapacity = false
): Promise<Record<string, unknown>> {
  if (!context?.employeeId) throw new Error('Employee discovery requires an agent session');
  const callerEmployeeId = context.employeeId;
  const storage = container.resolve(FileStorageManager);
  const workspace = await resolveWorkspaceScope(storage, {}, context);
  const localRoster = async (): Promise<Record<string, unknown>> => {
    if (context.employeeTaskDelegation) throw new Error('Delegated employee discovery requires a company pack');
    const agent = await container.resolve(EmployeeManagementService).getAgent(callerEmployeeId, { skipProviderHydration: true });
    const deviceId = getLocalSessionDeviceId();
    if (!agent?.name || agent.id !== context.employeeId || !deviceId) {
      throw new Error('The configured local task owner is unavailable');
    }
    const localDevices = await customerPhoneScope(storage, context.employeeId);
    const inventory = localDevices ? resolveEmployeeDeviceInventory(localDevices.registry,
      localDevices.assignments, localDevices.scope).devices : [];
    return {
      success: true, action: 'list',
      self: {  employee_id: agent.id, device_id: deviceId,
        name: agent.name, description: agent.description ?? agent.shortDescription ?? '', registered_devices: inventory },
      employees: [], teammates: [],
    };
  };
  if (!workspace.workspaceId) return localRoster();
  const sourceDeviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(
    storage,
    workspace.workspaceId,
    sourceDeviceId
  );
  if (assignments.length === 0) {
    // An installed package with no employee assignments must not hide this
    // original native owner's private registry. Delegated/team scopes stay exact.
    if (!context.employeeTaskDelegation && (await customerPhoneScope(storage, context.employeeId))?.personalOwner)
      return localRoster();
    return { success: true, action: 'list', self: null, employees: [], teammates: [] };
  }
  const self = resolveEmployeeActor(assignments, context.employeeId, sourceDeviceId);
  if (!self) throw new Error('The current agent is not assigned to this employee laptop');
  const teammates = assignments.filter(hasEmployeeTaskHost).filter(
    entry => entry.employeeId !== self.employeeId
  );
  const directoryAssignments = selectEmployeeDirectoryAssignments(
    assignments,
    [self, ...teammates].map(entry => entry.employeeId)
  );
  const describe = async (employee: typeof self) => {
    const profile = await getManagedWorkspaceAgent(
      storage,
      workspace.workspaceId!,
      employee.employeeId
    );
    if (!profile?.name) throw new Error('The code-owned employee profile is unavailable');
    return {

      name: profile.name,
      description: profile.description ?? profile.shortDescription ?? '',
      employee_id: employee.employeeId,
      device_id: employee.primaryLaptopDeviceId,
      registered_devices: resolveEmployeeDeviceInventory(registeredDevices, directoryAssignments, {
        workspaceId: workspace.workspaceId!,
        employeeId: employee.employeeId,
        primaryLaptopDeviceId: employee.primaryLaptopDeviceId,
      }).devices,
    };
  };
  const references: EmployeeTaskReference[] = [];
  const directory = path.dirname(referencePath(storage, self.employeeId, 'et-' + '0'.repeat(40)));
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
        self.employeeId,
        filename.slice(0, -5)
      );
      if (
        reference.delegation.managerEmployeeId !== self.employeeId ||
        reference.delegation.sourceDeviceId !== sourceDeviceId
      )
        continue;
      const assigned = teammates.find(
        report =>
          report.employeeId === reference.delegation.employeeId &&
          report.employeeId === reference.delegation.employeeId &&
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
  const selfCapacity = includeCapacity
    ? await readLocalEmployeeCapacity(self.employeeId).catch(() => ({
        status: 'unavailable',
        observed_at: new Date().toISOString(),
        advisory: 'Local capacity is unknown because a fresh native metrics snapshot was unavailable.',
      }))
    : undefined;
  const capacities = includeCapacity
    ? await Promise.all(
        teammates.map(report =>
          fetchEmployeeCapacity(
            workspace.workspaceId!,
            self.employeeId,
            sourceDeviceId,
            report.employeeId,
            context
          )
        )
      )
    : [];
  const teammateEntries = [];
  for (const [index, report] of teammates.entries()) {
    teammateEntries.push({
      ...(await describe(report)),
      ...(includeCapacity
        ? { capacity: capacities[index] }
        : {
            delegated_tasks: references
              .filter(
                reference =>
                  reference.delegation.employeeId === report.employeeId &&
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
  return {
    success: true,
    action: 'list',
    self: { ...(await describe(self)), ...(includeCapacity ? { capacity: selfCapacity } : {}) },
    employees: [],
    teammates: teammateEntries,
  };
}

/** One authenticated, read-only employee load snapshot for allocation decisions. */
export async function getManagedEmployeeComputerLoad(
  employeeId: string,
  context?: ToolExecutionContext
): Promise<Record<string, unknown>> {
  if (!context?.employeeId || !safeId(employeeId))
    throw new Error('Employee load requires a manager agent session and employee_id');
  const storage = container.resolve(FileStorageManager);
  const workspace = await resolveWorkspaceScope(storage, {}, context);
  if (!workspace.workspaceId) throw new Error('Employee load requires a company pack');
  const sourceDeviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(
    storage,
    workspace.workspaceId,
    sourceDeviceId
  );
  const self = resolveEmployeeActor(assignments, context.employeeId, sourceDeviceId);
  if (!self) throw new Error('The current agent is not assigned to this employee laptop');
  const employee = assignments.find(
    entry => entry.employeeId === employeeId && entry.employeeId !== self.employeeId
  );
  if (!employee)
    throw new Error('The requested employee is not another assigned workspace employee');
  if (!hasEmployeeTaskHost(employee))
    throw new Error('This employee has no assigned task computer');
  const profile = await getManagedWorkspaceAgent(storage, workspace.workspaceId, employee.employeeId);
  if (!profile?.name) throw new Error('The code-owned employee profile is unavailable');
  const capacity = await fetchEmployeeCapacity(
    workspace.workspaceId,
    self.employeeId,
    sourceDeviceId,
    employee.employeeId,
    context
  );
  return {
    success: true,
    action: 'computer_load',
    employee: {

      name: profile.name,
      employee_id: employee.employeeId,
      device_id: employee.primaryLaptopDeviceId,
    },
    capacity,
  };
}
