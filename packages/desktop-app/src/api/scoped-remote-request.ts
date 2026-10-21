import { rememberWarmChatRead, warmChatReadInvalidation, clearWarmChatReads, revokeWarmChatRead } from '../utils/warmChatRead';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { getRemotePublicApiAuthHeaders, getRemoteUserEmail } from '../config/api-auth-storage';
import { createScopedRemoteTransport } from './scoped-remote-transport';

export const { requestScopedRemoteJson, requestScopedRemoteRaw } = createScopedRemoteTransport({
  getRemotePublicApiAuthHeaders, getRemoteUserEmail,
  getScopeEpoch: () => useRemoteScopeStore.getState().cacheEpoch,
  rememberWarmChatRead, warmChatReadInvalidation, clearWarmChatReads, revokeWarmChatRead,
});
