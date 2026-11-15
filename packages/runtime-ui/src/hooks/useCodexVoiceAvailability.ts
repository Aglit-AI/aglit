import { useEffect, useState } from 'react';
import { modelProxyAction } from '../components/setup/model-proxy-action';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { selectedCatalogVoiceAvailable } from '../utils/selectedCatalogVoiceAvailable';

/** Only the selected employee account may advertise voice, never a global default. */
export function useCodexVoiceAvailability(provider: string | null | undefined, nativeAvailable: boolean | undefined,
  employeeId: string | null | undefined, connectionId?: string | null, targetDeviceId?: string | null) {
  // Existing chats keep their device even when the new-chat recipient changes.
  const deviceId = useRemoteScopeStore(state => targetDeviceId === undefined ? state.deviceId : targetDeviceId);
  const epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const scope = JSON.stringify([employeeId,deviceId,epoch,provider,connectionId]);
  const [capability, setCapability] = useState<{scope:string;available:boolean}>();
  useEffect(() => {
    setCapability(undefined);
    if (nativeAvailable !== undefined || !employeeId) return;
    let alive = true, pending = false, failures = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      if (!alive || pending) return;
      if (retry) { clearTimeout(retry); retry = undefined; }
      pending = true;
      try {
        const {catalog_result} = await modelProxyAction({model_action:'catalog',employee_id:employeeId,
          ...(connectionId ? {use_model_proxy:true,connection_id:connectionId} : {})},deviceId ?? undefined);
        const available = selectedCatalogVoiceAvailable(catalog_result,provider,connectionId);
        if (alive) { failures = 0; setCapability({scope,available}); }
      } catch {
        if (alive) {
          // A failed read says nothing about the last confirmed capability in this scope.
          // Retry read-only discovery after a transient update/auth transport error.
          // This is bounded, cancelled on scope change, and never replays a mutation.
          if (failures < 3) retry = setTimeout(refresh,[1000,3000,10000][failures++]);
        }
      } finally { pending = false; }
    };
    void refresh();
    window.addEventListener('focus',refresh);
    return () => { alive = false; if (retry) clearTimeout(retry); window.removeEventListener('focus',refresh); };
  }, [scope,nativeAvailable,employeeId,deviceId,provider,connectionId]);
  return nativeAvailable ?? Boolean(capability?.scope === scope && capability.available);
}
