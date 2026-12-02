import { isMobileNativeRuntimeView, mobileNativeRuntimeDeviceId, privateNativeRuntimeConfiguredAgent } from '../api/private-native-runtime';
import { useQuery } from '@tanstack/react-query';
import type {
  P1EmployeeListOutput,
  TaskEmployeeDirectoryEntry,
} from '@aglit-ai/types/generated/tool-schemas';
import { executeTool } from './useToolsAPI';
import { useTaskQueryIdentity } from './useTaskQueryIdentity';
import { isTransientTaskLoadError, taskLoadError, taskLoadRecovery } from './taskQueryHelpers';

export type TaskCollectionScope = {
  deviceId: string;
  employeeId: string;
};
export type TaskDirectoryEmployee = {

  managerEmployeeId?: string;
  name: string;
  employeeId: string;
  deviceId: string;
};

const employeeFromResponse = (entry: TaskEmployeeDirectoryEntry): TaskDirectoryEmployee | null => {
  if (!entry.device_id?.trim()) return null;
  return {
    managerEmployeeId: entry.manager_employee_id,
    name: entry.name,
    employeeId: entry.employee_id,
    deviceId: entry.device_id,
  };
};

export const taskDirectoryFromResponse = (response: P1EmployeeListOutput) => ({
  self: response.self ? employeeFromResponse(response.self) : null,
  manager: response.manager ? employeeFromResponse(response.manager) : null,
  employees: response.employees.map(employeeFromResponse).filter((entry): entry is TaskDirectoryEmployee => entry !== null),
  teammates: (response.teammates ?? []).map(employeeFromResponse).filter((entry): entry is TaskDirectoryEmployee => entry !== null),
});

async function loadDirectory(scope: TaskCollectionScope, signal: AbortSignal) {
  if (isMobileNativeRuntimeView()) {
    const employeeId = await privateNativeRuntimeConfiguredAgent(), deviceId = mobileNativeRuntimeDeviceId();
    if (!deviceId || scope.deviceId !== deviceId || scope.employeeId !== employeeId) throw new Error('Foreign native task scope');
    const self: TaskDirectoryEmployee = {  employeeId, deviceId, name: 'Assistant on this phone' };
    return { self, manager: null, employees: [], teammates: [] };
  }
  const result = await executeTool({
    toolName: 'p1_employee',
    args: { action: 'list' },
    ...scope,
    persistExecution: false,
    signal,
    x_aglit_ai_tool_reason: 'Load task employees',
  });
  if (!result.success || !result.data || result.data.action !== 'list') {
    throw taskLoadError(result, 'Could not load task employees');
  }
  return taskDirectoryFromResponse(result.data);
}

/** Directory reads resolve ownership; only the resolved manager lists tasks. */
export function useTaskEmployeeDirectory(scope: TaskCollectionScope, enabled: boolean) {
  const identity = useTaskQueryIdentity(scope.deviceId);
  const ready = enabled && identity.ready && Boolean(scope.deviceId && scope.employeeId);
  const directoryKey = (target: TaskCollectionScope) => [
    'task-employees',
    identity.key,
    target.deviceId,
    target.employeeId,
  ];
  const source = useQuery({
    queryKey: directoryKey(scope),
    queryFn: ({ signal }) => loadDirectory(scope, signal),
    enabled: ready,
    staleTime: 60_000,
    ...taskLoadRecovery,
  });
  const manager = source.data?.manager;
  const collectionScope = manager
    ? {
        deviceId: manager.deviceId,
        employeeId: manager.employeeId,
      }
    : scope;
  const managerDirectory = useQuery({
    queryKey: directoryKey(collectionScope),
    queryFn: ({ signal }) => loadDirectory(collectionScope, signal),
    enabled: ready && Boolean(manager),
    staleTime: 60_000,
    ...taskLoadRecovery,
  });
  const directory = manager ? managerDirectory.data : source.data;
  const sourceError = source.data && isTransientTaskLoadError(source.error) ? null : source.error;
  const managerError = managerDirectory.data && isTransientTaskLoadError(managerDirectory.error)
    ? null : managerDirectory.error;
  const error = sourceError || (manager ? managerError : null);
  const owner = directory?.self;
  const employees = directory
    ? Array.from(new Map(
        [...(owner ? [owner] : []), ...directory.employees, ...directory.teammates]
          .map(employee => [employee.employeeId, employee] as const)
      ).values())
    : [];
  return {
    collectionScope,
    owner,
    employees,
    sourceEmployee: source.data?.self,
    ready: !enabled || Boolean(ready && directory && !error),
    mutationsReady: !enabled || Boolean(ready && directory && !source.error && !(manager && managerDirectory.error)),
    // The failure that keeps mutationsReady false, so actions can report it instead of "loading".
    mutationsError: enabled ? (source.error || (manager ? managerDirectory.error : null) || null) : null,
    tasksReady: !enabled || ready,
    sourceScope: scope,
    error,
    refetch: async () => {
      await source.refetch();
      if (manager) await managerDirectory.refetch();
    },
  };
}
