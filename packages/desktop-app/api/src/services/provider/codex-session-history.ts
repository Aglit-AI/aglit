import { container } from 'tsyringe';
import { createNativeSessionHistoryRuntime, NativeHistoryAccessError } from '@aglit-ai/runtime-api/node/conversations/native-session-history';
import { PathManager } from '../../utils/path-manager';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../user/customer-guest-local-owner';
import { isSourceDevelopmentSdkRuntime, assertSourceDevelopmentSdkOwner } from '../../../source-development-sdk-operator';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { readComputerUseHistoryOwner } from './computer-use-history-owner';
import { readInstalledDesktopOwner } from './installed-desktop-owner';
import { acquireOwnedCodexHistoryLease, hasOwnedCodexHistoryOwner } from './codex-native-invocation';
import { resolveCodexNativeCommand } from './codex-native-command';
import { isReassignedSourceChat } from '../devices/task-reassignment-state';
export { NativeHistoryAccessError } from '@aglit-ai/runtime-api/node/conversations/native-session-history';
export type { NativeSessionHistoryScope } from '@aglit-ai/runtime-api/node/conversations/native-session-history';

/** Protected native enrollment and process composition; runtime owns history policy/state. */
const history = createNativeSessionHistoryRuntime({
  isReassignedSourceChat: (storage, taskId, scope) =>
    isReassignedSourceChat(storage.userDataPath, taskId, scope),
  getTaskTitle: async taskId => {
    const { TaskService } = await import('../task/task-service');
    return (await container.resolve(TaskService).getTask(taskId))?.name;
  },
  getUserDataPath: () => PathManager.getUserDataPath(),
  getBundledPythonHomePath: () => PathManager.getBundledPythonHomePath(),
  getHistoryConverterRoot: () => PathManager.getRuntimePath('dist-electron', 'desktop-app', 'scripts', 'history-import'),
  resolveNativeCommand: () => resolveCodexNativeCommand(PathManager.getNodeExecutablePath(), [PathManager.getCodexCliPath(), 'app-server'], process.env),
  isSourceRuntime: isSourceDevelopmentSdkRuntime,
  assertSourceOwner: assertSourceDevelopmentSdkOwner,
  getInstalledEmployeeScope: deviceId => container.resolve(EmployeeManagementService).getInstalledEmployeeScope(deviceId),
  readLocalInstallationOwner: async (storage, employeeId, profileRoot) => {
    const local = readCustomerGuestLocalOwner(profileRoot);
    if (!local) return null;
    const configured = await storage.get<any>('customer-local-guest-configuration-v1', 'agent');
    if (!matchesCustomerGuestLocalConfigurationReceipt(configured, local) || configured.employeeId !== employeeId)
      throw new NativeHistoryAccessError('Native history installation owner changed');
    return { namespace: `installation:${local.installationId}`, evidence: JSON.stringify(local) };
  },
  readComputerUseOwner: readComputerUseHistoryOwner,
  readInstalledOwner: (storage, deviceId, employeeId) => readInstalledDesktopOwner(storage as FileStorageManager, deviceId, employeeId),
  hasLiveHistoryOwner: hasOwnedCodexHistoryOwner,
  acquireLiveHistoryLease: acquireOwnedCodexHistoryLease,
  resolveTaskCreationActor: async input => {
    const [{ TaskService }, { AideControllerService }, { resolveHistoricalTaskCreationActor }, { FileStorageManager: Storage }] = await Promise.all([
      import('../task/task-service'), import('../task/aide-controller-service'), import('../chat/task-lifecycle-presentation'),
      import('../core/file-storage-manager'),
    ]);
    const storage = container.resolve(Storage);
    return resolveHistoricalTaskCreationActor(input, {
      task: id => container.resolve(TaskService).getTaskForExecution(id),
      creator: task => new AideControllerService(storage).creationSource(task),
      employeeName: async id => (await container.resolve(EmployeeManagementService).getAgent(id))?.name,
    });
  },
});
export const { prepareNativeHistoryExecutionHome, admitNativeSessionHistory, closeColdNativeHistoryReaders, nativeHistoryExecutable, withNativeSessionHistory, persistNativeSessionHistory, isNativeHistoryDeliveryTarget, resolveNativeSessionHistory, resolveNativeChatPresentationScope, prepareNativeSessionHistory, listNativeEmployeeConversations, hydrateNativeConversation } = history;
