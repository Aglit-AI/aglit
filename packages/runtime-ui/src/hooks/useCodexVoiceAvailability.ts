import { useQuery } from '@tanstack/react-query';
import { modelProxyAction } from '../components/setup/model-proxy-action';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';
import { selectedCatalogVoiceAvailable } from '../utils/selectedCatalogVoiceAvailable';

const retryDelays = [1000, 3000, 10000];

/** Share only the availability flag. The device still authorizes each voice launch. */
export function useCodexVoiceAvailability(provider: string | null | undefined, nativeAvailable: boolean | undefined,
  employeeId: string | null | undefined, connectionId?: string | null, targetDeviceId?: string | null) {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const routeDevice = useRemoteScopeStore(state => state.deviceId);
  const apiBase = useRemoteScopeStore(state => state.apiBasePath);
  const identity = useRemoteScopeStore(state => state.activeContext?.authenticatedEmail);
  const deviceId = targetDeviceId === undefined ? routeDevice : targetDeviceId;
  const capability = useQuery({
    queryKey: ['voice-available', account, epoch, identity, apiBase, routeDevice, deviceId, employeeId, provider, connectionId],
    enabled: nativeAvailable === undefined && Boolean(employeeId),
    staleTime: 15_000,
    gcTime: 30_000,
    retry: retryDelays.length,
    retryDelay: attempt => retryDelays[attempt] ?? 10000,
    queryFn: async () => {
      if (!employeeId) return false;
      const { catalog_result } = await modelProxyAction({
        model_action: 'catalog', employee_id: employeeId,
        ...(connectionId ? { use_model_proxy: true, connection_id: connectionId } : {}),
      }, deviceId ?? undefined);
      return selectedCatalogVoiceAvailable(catalog_result, provider, connectionId);
    },
  });
  return nativeAvailable ?? (capability.data === true);
}
