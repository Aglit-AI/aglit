import { isMobileNativeRuntimeView, mobileNativeRuntimeDeviceId } from '../api/private-native-runtime';
import { getRemoteRuntime, hasRemoteWorkspaceContext } from '../config/remote-runtime';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';

/** Cache partition only; the runtime still authorizes every task/directory request. */
export function useTaskQueryIdentity() {
  const email = useRemoteScopeStore(state => state.activeContext?.authenticatedEmail);
  const epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const authReady = useRemoteScopeStore(state => state.authReady);
  const runtime = getRemoteRuntime();
  const mobile = isMobileNativeRuntimeView();
  const remote = !mobile && hasRemoteWorkspaceContext(runtime);
  const principal = email?.trim().toLowerCase() || null;
  return {
    key: JSON.stringify([remote ? principal : mobile ? mobileNativeRuntimeDeviceId() : 'local-device', epoch ?? 0]),
    principal,
    remote,
    ready: !remote || Boolean(principal && (authReady || runtime.authReady)),
  };
}
