import type { SessionConversation } from '@aglit-ai/types';

import { streamProviderInvocation } from '../../../hooks/useProviderInvocationStream';
import { resolveSessionActionDeviceId } from './resolveSessionActionDeviceId';

export const streamSessionProviderInvocation = (
  invocation: Parameters<typeof streamProviderInvocation>[0],
  persistedConversation: SessionConversation | null | undefined,
  currentConversation: SessionConversation | null | undefined,
  isRemote: boolean
): ReturnType<typeof streamProviderInvocation> => {
  const ownerDeviceId = resolveSessionActionDeviceId(
    persistedConversation,
    currentConversation,
    invocation.deviceId
  );
  if (isRemote && !ownerDeviceId) {
    throw new Error('Unable to send message because the session device could not be resolved.');
  }
  return streamProviderInvocation({ ...invocation, deviceId: ownerDeviceId });
};
