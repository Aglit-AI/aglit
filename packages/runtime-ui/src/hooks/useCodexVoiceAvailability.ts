import { useEffect, useState } from 'react';
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { getRuntimeAPI } from '../api/runtime-api';
import { getRemoteRuntime } from '../config/remote-runtime';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useLocalSpeechAvailability } from './useLocalSpeechVoice';

/** Render the selected account's backend capability; provider identity is insufficient. */
export function useCodexVoiceAvailability(provider: string | null | undefined, nativeAvailable?: boolean) {
  const localSpeechAvailable = useLocalSpeechAvailability();
  const deviceId = useRemoteScopeStore(state => state.deviceId);
  const [capability, setCapability] = useState<{ deviceId: string | null; provider: string | null | undefined; available: boolean }>();
  useEffect(() => {
    setCapability(undefined);
    if (nativeAvailable !== undefined || provider !== 'codex') return;
    const controller = new AbortController();
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      try {
        const api = getRuntimeAPI();
        const snapshot = getRemoteRuntime().enabled
          ? await api.requestEndpoint(RuntimeApiEndpoint.LIST_MODEL_CONNECTIONS, { input: {}, signal: controller.signal })
          : (await api.requestEndpoint(RuntimeApiEndpoint.GET_LOCAL_MODEL_HOST_SETTINGS, { input: {}, signal: controller.signal })).snapshot;
        if (!controller.signal.aborted && current === revision) setCapability({ deviceId, provider, available: snapshot.selection.status === 'selected' &&
          snapshot.connections.some(connection => connection.id === snapshot.selection.connection_id &&
            connection.available && connection.native_voice === true) });
      } catch { if (!controller.signal.aborted && current === revision) setCapability({ deviceId, provider, available: false }); }
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => { controller.abort(); window.removeEventListener('focus', refresh); };
  }, [provider, nativeAvailable, deviceId]);
  const available = capability?.deviceId === deviceId && capability?.provider === provider && capability.available;
  return localSpeechAvailable || (provider === 'codex' && (nativeAvailable ?? Boolean(available)));
}
