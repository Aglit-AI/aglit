import type { PushNotificationPayload } from '@aglit-ai/types';

export function buildFcmData(payload: PushNotificationPayload): Record<string, string> {
  const data: Record<string, string> = {
    title: payload.title,
    message: payload.body,
    type: payload.type,
  };

  if (payload.actionable !== undefined) {
    data.actionable = payload.actionable ? 'true' : 'false';
  }
  if (payload.category) {
    data.categoryId = payload.category;
  }
  if (payload.autoDismiss !== undefined) {
    data.autoDismiss = payload.autoDismiss ? 'true' : 'false';
  }
  if (payload.imageUrl) {
    data.imageUrl = payload.imageUrl;
  }

  const extraData = payload.data ?? {};
  for (const [key, value] of Object.entries(extraData)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (key === 'encryptedPayload' && typeof value === 'object') {
      data.encryptedPayload = JSON.stringify(value);
      continue;
    }
    data[key] = typeof value === 'string' ? value : JSON.stringify(value);
  }

  // Android decrypts this top-level envelope, then builds its Expo body locally.
  // Repeating the ciphertext in body doubles its size and exceeds FCM's 4 KiB limit.
  if (data.encryptedPayload) return data;

  const bodyPayload: Record<string, unknown> = {
    ...extraData,
    type: payload.type,
    title: payload.title,
    body: payload.body,
    message: payload.body,
    imageUrl: payload.imageUrl,
    categoryId: payload.category,
    actionable: payload.actionable,
    autoDismiss: payload.autoDismiss,
  };
  data.body = JSON.stringify(bodyPayload);

  return data;
}
