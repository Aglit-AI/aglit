import { container } from 'tsyringe';
import type { P1ChatInput } from '@aglit-ai/types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { assertCanonicalChatScope } from '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { validateGeneratedToolInput } from '../../../tool-input-schema-validation';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { PausedToolService } from '../../../../../runtime/desktop-approvals';
import { currentModelOwner } from '../../../../provider/user-model-connections';
import { canReceiveSessionAttention, resolveCurrentNotificationSessionScope } from '../../../../remote/notification-session-scope';

/** Read only. Decisions continue through the original native approval boundary. */
export async function listPendingRequests(args: Extract<P1ChatInput, { action: 'list_pending_requests' }>, context?: ToolExecutionContext) {
  if (!validateGeneratedToolInput('p1_chat', { ...args }).ok) throw Error('Invalid pending request scope');
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const owner = await currentModelOwner(storage);
  const caller = (context?.metadata?.remoteAuth as { userEmail?: unknown } | undefined)?.userEmail;
  const remote = context?.isRemoteSession === true || context?.publicApiAccessToken !== undefined;
  const actor = typeof caller === 'string' && caller.trim() ? caller.trim().toLowerCase()
    : !remote || context?.userId === owner.ownerId ? owner.email : null;
  if (!actor || (context?.userId && context.userId !== owner.ownerId && actor === owner.email))
    throw Error('Authenticated pending request principal required');
  const deviceId = getLocalSessionDeviceId();
  const targets = [...new Map(args.targets.map(target => [JSON.stringify([target.employee_id, target.session_id]),
    { employeeId: target.employee_id, sessionId: target.session_id }])).values()];
  const pending = await container.resolve(PausedToolService).readPendingRequests(targets);
  const conversations = [];
  for (const target of targets) {
    const approvals = pending.filter(row => row.employeeId === target.employeeId && row.sessionId === target.sessionId);
    if (!approvals.length) continue;
    // IDs are selectors, not grants. Reuse the consolidated remote-session predicate
    // before returning arguments, questions, or any original-chat metadata.
    try {
      assertCanonicalChatScope({ userDataPath: storage.userDataPath, sessionId: target.sessionId,
        authorizedEmployeeId: target.employeeId, requirePersistedScope: true });
      if (!await canReceiveSessionAttention(storage, { ...target, viewerEmail: actor,
        localOwnerEmail: owner.email, recipientEmails: [] })) continue;
    } catch { continue; }
    const audience = await resolveCurrentNotificationSessionScope(storage, target.employeeId, target.sessionId);
    if (audience.deviceId && audience.deviceId !== deviceId) continue;
    conversations.push({ id: target.sessionId, employeeId: target.employeeId,
      messages: [], toolExecutions: [], pendingApprovals: approvals,
      sessionContext: { deviceId, participantEmails: audience.allowedNotificationRecipientEmails ?? [] } });
  }
  const current = await currentModelOwner(storage);
  if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId || getLocalSessionDeviceId() !== deviceId)
    throw Error('Pending request account or device changed');
  return { action: 'list_pending_requests' as const, success: true, conversations };
}
