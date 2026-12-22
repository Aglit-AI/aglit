import { type PendingAttachmentState, useAttachmentStore } from '../stores/attachmentStore';
import { confirmNewChatProjectUse } from '../components/chat/new-chat/newChatProjectPreference';
import type { getRuntimeAPI } from '../api/runtime-api';
import {
  type PendingRemoteNewChatLaunch,
  runRemoteNewChatLaunchSend,
  useRemoteNewChatLaunchStore,
} from '../stores/remoteNewChatLaunchStore';

export const dispatchRemoteNewChatLaunch = async (
  launch: PendingRemoteNewChatLaunch,
  send: (signal: AbortSignal) => Promise<{ success: boolean; sessionId?: string }>,
  runtime: Pick<ReturnType<typeof getRuntimeAPI>, 'getChat'>
): Promise<void> => {
  const store = useRemoteNewChatLaunchStore.getState();
  store.setPendingLaunch(launch);
  try {
    const result = await runRemoteNewChatLaunchSend(launch.sessionId, send);
    if (!result?.success) throw new Error('Failed to persist the new chat message');
    if (store.peekLaunch(launch.sessionId)) {
      void confirmNewChatProjectUse(launch, runtime, result.sessionId ?? launch.sessionId);
    }
    store.clearLaunch(launch.sessionId);
  } catch (error) {
    // A stop or expiry while in flight must not resurrect the launch.
    if (store.peekLaunch(launch.sessionId)) {
      store.setPendingLaunch({ ...launch, dispatchState: 'retryable' });
    }
    throw error;
  }
};

/** The launch's serializable payload owns retries before the reusable draft is consumed. */
export const handoffNewChatAttachments = (
  sessionId: string,
  draftStorageKey: string,
  submitted: PendingAttachmentState[]
): boolean => {
  if (!useRemoteNewChatLaunchStore.getState().peekLaunch(sessionId)) return false;
  useAttachmentStore.getState().consumePendingAttachments(draftStorageKey, submitted);
  return true;
};
