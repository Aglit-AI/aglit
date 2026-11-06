import { isMobileNativeRuntimeView, mobileNativeRuntimeDeviceId, privateNativeRuntimeConfiguredAgent } from '../api/private-native-runtime';
import { useQuery } from '@tanstack/react-query';
import type {
  P1EmployeeListOutput,
  TaskEmployeeDirectoryEntry,
} from '@aglit-ai/types/generated/tool-schemas';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { getRemoteRuntime, hasRemoteWorkspaceContext } from '../config/remote-runtime';
import { executeTool } from './useToolsAPI';
import { useTaskQueryIdentity } from './useTaskQueryIdentity';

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

async function loadDirectory(scope: TaskCollectionScope) {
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
    x_aglit_ai_tool_reason: 'Load task employees',
    x_aglit_ai_risk_score: 0,
  });
  if (!result.success || !result.data || result.data.action !== 'list') {
    throw new Error(result.error || 'Could not load task employees');
  }
  return taskDirectoryFromResponse(result.data);
}

/** Directory reads resolve ownership; only the resolved manager lists tasks. */
export function useTaskEmployeeDirectory(scope: TaskCollectionScope, enabled: boolean) {
  const identity = useTaskQueryIdentity();
  const remoteAuthReady = useRemoteScopeStore(state => state.authReady);
  const runtime = getRemoteRuntime();
  const authReady = isMobileNativeRuntimeView() || !hasRemoteWorkspaceContext(runtime) || remoteAuthReady || runtime.authReady;
  const ready = enabled && identity.ready && authReady && Boolean(scope.deviceId && scope.employeeId);
  const directoryKey = (target: TaskCollectionScope) => [
    'task-employees',
    identity.key,
    target.deviceId,
    target.employeeId,
  ];
  const source = useQuery({
    queryKey: directoryKey(scope),
    queryFn: () => loadDirectory(scope),
    enabled: ready,
    staleTime: 60_000,
    retry: false,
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
    queryFn: () => loadDirectory(collectionScope),
    enabled: ready && Boolean(manager),
    staleTime: 60_000,
    retry: false,
  });
  const directory = manager ? managerDirectory.data : source.data;
  const error = source.error || (manager ? managerDirectory.error : null);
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
    tasksReady: !enabled || ready,
    sourceScope: scope,
    error,
    refetch: async () => {
      await source.refetch();
      if (manager) await managerDirectory.refetch();
    },
  };
}
