import { type PendingAttachmentState, useAttachmentStore } from '../stores/attachmentStore';
import {
  type PendingRemoteNewChatLaunch,
  useRemoteNewChatLaunchStore,
} from '../stores/remoteNewChatLaunchStore';

export const dispatchRemoteNewChatLaunch = async (
  launch: PendingRemoteNewChatLaunch,
  send: () => Promise<{ success: boolean }>
): Promise<void> => {
  const store = useRemoteNewChatLaunchStore.getState();
  store.setPendingLaunch(launch);
  try {
    const result = await send();
    if (!result?.success) throw new Error('Failed to persist the new chat message');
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
