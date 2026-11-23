import type { NotificationResponse } from 'expo-notifications';

export const isNativeTaskNotification = (data: unknown): boolean =>
  Boolean(data && typeof data === 'object' && (data as Record<string, unknown>).aglitLocalTask === true);

export function createPendingPhoneNotificationResponses() {
  const pending = new Map<string, NotificationResponse>();
  return {
    remember(response: NotificationResponse) {
      const { identifier } = response.notification.request;
      const key = JSON.stringify([identifier, response.actionIdentifier]);
      pending.delete(key);
      pending.set(key, response);
      if (pending.size > 16) pending.delete(pending.keys().next().value!);
    },
    drain() {
      const responses = [...pending.values()];
      pending.clear();
      return responses;
    },
  };
}

export async function routeMobileNotificationResponse(
  response: NotificationResponse,
  runtime: {
    local?: (response: NotificationResponse) => Promise<boolean>;
    deferLocal: (response: NotificationResponse) => void;
    remote: (response: NotificationResponse) => Promise<void>;
    clearLocalResponse: () => Promise<void>;
  },
): Promise<void> {
  if (!isNativeTaskNotification(response.notification.request.content.data)) {
    await runtime.remote(response);
    return;
  }
  if (!runtime.local) {
    runtime.deferLocal(response);
    return;
  }
  if (await runtime.local(response)) await runtime.clearLocalResponse();
}
