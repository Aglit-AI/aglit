import type { FileStorageManager } from '../core/file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../core/oauth-storage-schema';
import type { ChatHistoryService } from '../chat/chat-history-service';
import type { TaskService } from '../task/task-service';
import { readCustomerHostOwner } from './customer-host-owner';
import { readSessionTerminalReason } from '../chat/session-lifecycle-state-service';
import { wasSessionUserCancelled } from '../chat/chat-orchestrator-service';
import { LocalHostTargetError } from '../../standalone/local-host-shell-target';

/** SDK-authenticated enrolled-guest transport only. IDs locate records; they grant no authority. */
export async function authorizeCustomerGuestSession(deps: {
  storage: FileStorageManager;
  chats: ChatHistoryService;
  tasks: TaskService;
}, sessionId: string) {
  const denied = () => new LocalHostTargetError(403, 'active_customer_owner_session_required');
  if (process.env.AGLIT_LOCAL_GUEST !== '1') throw denied();
  const store = await deps.storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
  const owners = Object.values(store?.userSessions ?? {}).filter(session => session.session.isActive);
  // Ambiguous or absent owner never falls back to a claimed email or another login.
  if (owners.length !== 1) throw denied();
  const current = owners[0];
  const principal = Object.freeze({ ownerId: current.user.id,
    ownerEmail: current.user.email?.toLowerCase(), oauthSessionId: current.sessionId });
  await readCustomerHostOwner(deps.storage, principal);
  const conversation = await deps.chats.getConversationById(sessionId, null, {
    includeMessages: false, includeToolExecutions: false, includeFullToolData: false,
  });
  if (!conversation || conversation.id !== sessionId || !conversation.agentId) throw denied();
  const taskId = conversation.taskId || (conversation.sessionContext as { taskId?: string })?.taskId;
  const task = taskId ? await deps.tasks.getTask(taskId) : null;
  if (!task || task.id !== taskId || task.status !== 'active' ||
      task.requestedByEmail?.toLowerCase() !== principal.ownerEmail ||
      wasSessionUserCancelled(sessionId) || readSessionTerminalReason(sessionId, conversation.agentId) !== null)
    throw denied();
  await readCustomerHostOwner(deps.storage, principal);
  return { ownerId: principal.ownerId, sessionId };
}
