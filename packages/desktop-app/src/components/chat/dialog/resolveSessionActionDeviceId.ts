import type { SessionConversation } from '@aglit-ai/types';

const readContextDeviceId = (conversation: SessionConversation | null | undefined): string => {
  const context = conversation?.sessionContext as Record<string, unknown> | undefined;
  return typeof context?.deviceId === 'string' ? context.deviceId.trim() : '';
};

export const resolveSessionActionDeviceId = (
  persistedConversation: SessionConversation | null | undefined,
  currentConversation: SessionConversation | null | undefined,
  explicitDeviceId: string | null | undefined
): string | null => {
  const persistedDeviceId = readContextDeviceId(persistedConversation);
  const currentDeviceId = readContextDeviceId(currentConversation);
  return persistedDeviceId || currentDeviceId || explicitDeviceId?.trim() || null;
};

export const resolveChatDialogDeviceId = (
  explicitDeviceId: string | null | undefined,
  selectedDeviceId: string | null | undefined,
  hasExistingSession: boolean
): string | null =>
  explicitDeviceId?.trim() || (hasExistingSession ? null : selectedDeviceId?.trim() || null);