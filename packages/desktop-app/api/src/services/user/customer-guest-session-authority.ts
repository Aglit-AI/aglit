import type { FileStorageManager } from '../core/file-storage-manager';
import type { RuntimeApi } from '@aglit-ai/types';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../core/oauth-storage-schema';
import type { ChatHistoryService } from '../chat/chat-history-service';
import type { TaskService } from '../task/task-service';
import { readCustomerHostOwner } from './customer-host-owner';
import { readSessionTerminalReason } from '../../runtime/desktop-conversation-lifecycle';
import { isSessionActive, wasSessionUserCancelled } from '../chat/chat-orchestrator-service';
import { LocalHostTargetError } from '../../standalone/local-host-shell-target';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from './customer-guest-local-owner';

/** Read-only private SDK observation. A held session is not a completed job. */
export async function readCustomerGuestSessionJobState(
  deps: Parameters<typeof authorizeCustomerGuestSession>[0], sessionId: string
): Promise<RuntimeApi.CustomerGuestSessionJobStateResult> {
  const denied = () => new LocalHostTargetError(403, 'original_customer_session_scope_required');
  if (process.env.AGLIT_LOCAL_GUEST !== '1') throw denied();
  const local = readCustomerGuestLocalOwner();
  if (!local) throw denied();
  const receipt = await deps.storage.get<Record<string, unknown>>('customer-local-guest-configuration-v1', 'agent');
  if (!matchesCustomerGuestLocalConfigurationReceipt(receipt, local)) throw denied();
  const readConversation = () => deps.chats.getConversationById(sessionId, null, {
    includeMessages: false, includeToolExecutions: false, includeFullToolData: false,
  });
  const conversation = await readConversation();
  if (!conversation || conversation.id !== sessionId || conversation.employeeId !== receipt.employeeId) throw denied();
  const taskId = conversation.taskId || (conversation.sessionContext as { taskId?: string })?.taskId;
  const task = taskId ? await deps.tasks.getTask(taskId) : null;
  if (taskId && (!task || task.id !== taskId)) throw denied();
  // Async storage reads can race owner/configuration or canonical task rebinding.
  const currentConversation = await readConversation();
  const currentTaskId = currentConversation?.taskId || (currentConversation?.sessionContext as { taskId?: string })?.taskId;
  const currentReceipt = await deps.storage.get('customer-local-guest-configuration-v1', 'agent');
  if (!currentConversation || currentConversation.id !== sessionId || currentConversation.employeeId !== receipt.employeeId || currentTaskId !== taskId ||
      JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(local) ||
      JSON.stringify(currentReceipt) !== JSON.stringify(receipt)) throw denied();
  const terminal = readSessionTerminalReason(sessionId, currentConversation.employeeId);
  const state = wasSessionUserCancelled(sessionId) || terminal === 'cancelled' || terminal === 'stopped'
    ? 'cancelled' : terminal === 'completed' ? 'completed' : task && task.status !== 'active' ? 'held' : 'active';
  return { kind: 'customer-local-session-job-state-v1' as const,
    local_installation_id: local.installationId, sessionId, state };
}

/** SDK-authenticated enrolled-guest transport only. IDs locate records; they grant no authority. */
export async function authorizeCustomerGuestSession(deps: {
  storage: FileStorageManager;
  chats: ChatHistoryService;
  tasks: TaskService;
}, sessionId: string) {
  const denied = (reason: string) => {
    console.warn('[CustomerGuestSession] Session refused', { sessionId, reason, status: 403 });
    return new LocalHostTargetError(403, 'active_customer_owner_session_required');
  };
  // The agent's own to-do completion moves its task out of 'active' and can write the completion
  // marker while the same provider turn is still running; that turn must still get its final
  // reply. A user Stop or cancel ends it regardless of process liveness.
  const ended = (employeeId: string, task: { status: string } | null) => {
    if (wasSessionUserCancelled(sessionId)) return 'cancelled_by_user';
    const terminal = readSessionTerminalReason(sessionId, employeeId);
    if (terminal === 'stopped' || terminal === 'cancelled') return 'session_' + terminal;
    if (isSessionActive(sessionId)) return null;
    if (terminal !== null) return 'session_' + terminal;
    return task && task.status !== 'active' ? 'task_' + task.status : null;
  };
  if (process.env.AGLIT_LOCAL_GUEST !== '1') throw denied('not_a_local_guest');
  const local = readCustomerGuestLocalOwner();
  if (local) {
    // The private SDK credential and OS-owned enrollment are mandatory. A
    // session/agent ID merely locates the exact locally configured conversation.
    const receipt = await deps.storage.get<Record<string, unknown>>('customer-local-guest-configuration-v1', 'agent');
    if (!matchesCustomerGuestLocalConfigurationReceipt(receipt, local)) throw denied('configuration_mismatch');
    const conversation = await deps.chats.getConversationById(sessionId, null, {
      includeMessages: false, includeToolExecutions: false, includeFullToolData: false,
    });
    if (!conversation || conversation.id !== sessionId || conversation.employeeId !== receipt.employeeId)
      throw denied('conversation_not_found');
    const taskId = conversation.taskId || (conversation.sessionContext as { taskId?: string })?.taskId;
    const task = taskId ? await deps.tasks.getTask(taskId) : null;
    if (taskId && (!task || task.id !== taskId)) throw denied('task_not_found');
    const reason = ended(conversation.employeeId, task);
    if (reason) throw denied(reason);
    if (JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(local) ||
        JSON.stringify(await deps.storage.get('customer-local-guest-configuration-v1', 'agent')) !== JSON.stringify(receipt))
      throw denied('configuration_changed');
    return { local_installation_id: local.installationId, sessionId };
  }
  const store = await deps.storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
  const owners = Object.values(store?.userSessions ?? {}).filter(session => session.session.isActive);
  // Ambiguous or absent owner never falls back to a claimed email or another login.
  if (owners.length !== 1) throw denied('owner_sign_in_count_' + owners.length);
  const current = owners[0];
  const principal = Object.freeze({ ownerId: current.user.id,
    ownerEmail: current.user.email?.toLowerCase(), oauthSessionId: current.sessionId });
  await readCustomerHostOwner(deps.storage, principal);
  const conversation = await deps.chats.getConversationById(sessionId, null, {
    includeMessages: false, includeToolExecutions: false, includeFullToolData: false,
  });
  if (!conversation || conversation.id !== sessionId || !conversation.employeeId) throw denied('conversation_not_found');
  const taskId = conversation.taskId || (conversation.sessionContext as { taskId?: string })?.taskId;
  const task = taskId ? await deps.tasks.getTask(taskId) : null;
  if (!task || task.id !== taskId) throw denied('task_not_found');
  if (task.requestedByEmail?.toLowerCase() !== principal.ownerEmail) throw denied('task_not_requested_by_owner');
  const reason = ended(conversation.employeeId, task);
  if (reason) throw denied(reason);
  await readCustomerHostOwner(deps.storage, principal);
  return { ownerId: principal.ownerId, sessionId };
}
