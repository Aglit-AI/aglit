import { isMobileNativeRuntimeView, mobileNativeRuntimeDeviceId } from '../api/private-native-runtime';
import { getRemoteRuntime, hasRemoteWorkspaceContext } from '../config/remote-runtime';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';

/** Cache partition only; the runtime still authorizes every task/directory request. */
export function useTaskQueryIdentity(targetDeviceId?: string | null) {
  const email = useRemoteScopeStore(state => state.activeContext?.authenticatedEmail);
  const accountEmail = useRemoteBootstrapStore(state =>
    state.remoteAuthenticated ? state.remoteAccountLabel : null);
  const chatAccount = useWebChatDockStore(state => targetDeviceId ? state.accountScopeKey : null);
  const chatAccountEmail = chatAccount?.startsWith('email:') ? chatAccount.slice(6) : null;
  const epoch = useRemoteScopeStore(state => state.cacheEpoch);
  // An explicit target authenticates through its own scoped transport. The
  // selected page's readiness must not suspend another chat's settings.
  const authReady = useRemoteScopeStore(state => targetDeviceId ? true : state.authReady);
  const runtime = getRemoteRuntime();
  const mobile = isMobileNativeRuntimeView();
  const remote = !mobile && hasRemoteWorkspaceContext(runtime);
  // An unavailable selected employee clears its presentation label/context.
  // Explicit chat reads retain the dock's account partition; their own device
  // transport still authorizes every operation.
  const principal = chatAccountEmail?.trim().toLowerCase() || email?.trim().toLowerCase() || accountEmail?.trim().toLowerCase() || null;
  return {
    key: JSON.stringify([remote ? principal : mobile ? mobileNativeRuntimeDeviceId() : 'local-device', epoch ?? 0]),
    principal,
    remote,
    ready: !remote || Boolean(principal && (authReady || runtime.authReady)),
  };
}
