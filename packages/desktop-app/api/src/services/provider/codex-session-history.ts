import { container } from 'tsyringe';
import { nativeCodexProfileRoots } from './codex-native-profile-roots';
import { createNativeSessionHistoryRuntime, NativeHistoryAccessError } from '@aglit-ai/runtime-api/node/conversations/native-session-history';
import { PathManager } from '../../utils/path-manager';
import { findPython311 } from '../../utils/python-env';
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
  getNativeHistoryProfileRoots: nativeCodexProfileRoots,
  isReassignedSourceChat: (storage, taskId, scope) =>
    isReassignedSourceChat(storage.userDataPath, taskId, scope),
  getTaskPresentation: async taskId => {
    const { TaskService } = await import('../task/task-service');
    // A catalogue label needs only the admitted definition. Detail hydration also
    // scans the task catalogue and latest run for every returned chat.
    const task = await container.resolve(TaskService).getTaskForExecution(taskId);
    return task ? { title: task.name, ticketId: task.ticketId } : undefined;
  },
  findTaskByTicketId: async ticketId => {
    const { TaskService } = await import('../task/task-service');
    const task = await container.resolve(TaskService).resolveTaskByTicketId(ticketId);
    return task ? { taskId: task.id, ticketId: task.ticketId } : undefined;
  },
  getUserDataPath: () => PathManager.getUserDataPath(),
  getBundledPythonHomePath: () => PathManager.getBundledPythonHomePath(),
  getHistoryPythonExecutable: findPython311,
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
});
export const { prepareNativeHistoryExecutionHome, admitNativeSessionHistory, closeColdNativeHistoryReaders, nativeHistoryExecutable, withNativeSessionHistory, persistNativeSessionHistory, isNativeHistoryDeliveryTarget, resolveNativeSessionHistory, resolveNativeChatPresentationScope, prepareNativeSessionHistory, listNativeEmployeeConversations, hydrateNativeConversation } = history;
