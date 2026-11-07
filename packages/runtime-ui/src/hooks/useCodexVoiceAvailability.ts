import { useEffect, useState } from 'react';
import { executeTool } from './useToolsAPI';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';

/** Render the selected account's backend capability; provider identity is insufficient. */
export function useCodexVoiceAvailability(provider: string | null | undefined, nativeAvailable: boolean | undefined, employeeId: string | null | undefined) {
  const deviceId = useRemoteScopeStore(state => state.deviceId);
  const [capability, setCapability] = useState<{ employeeId: string | null | undefined; deviceId: string | null; provider: string | null | undefined; available: boolean }>();
  useEffect(() => {
    setCapability(undefined);
    if (nativeAvailable !== undefined || !employeeId) return;
    const controller = new AbortController();
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      try {
        const result = await executeTool({
          toolName: 'p1_system',
          args: { action: 'model_proxy_read', model_action: 'list' },
          employeeId,
          deviceId: deviceId ?? undefined,
          userHidden: true,
          persistExecution: false,
          x_aglit_ai_tool_reason: 'Checking voice availability',
        });
        if (!result.success) throw Error(result.error ?? 'Voice capability unavailable');
        let data: unknown = result.data;
        if (!data || typeof data !== 'object' || !('snapshot' in data)) {
          for (const block of (result.raw as { content?: { type: string; text?: string }[] } | undefined)?.content ?? []) {
            if (block.type === 'text' && block.text) {
              try { const value = JSON.parse(block.text); if (value?.snapshot) data = value; } catch {}
            }
          }
        }
        const snapshot = (data as { snapshot?: {
          selection: { status: string; connection_id?: string };
          connections: { id: string; available: boolean; native_voice?: boolean }[];
        } } | undefined)?.snapshot;
        if (!snapshot?.selection || !Array.isArray(snapshot.connections)) throw Error('Invalid voice capability');
        if (!controller.signal.aborted && current === revision) setCapability({ employeeId, deviceId, provider, available: snapshot.selection.status === 'selected' &&
          snapshot.connections.some(connection => connection.id === snapshot.selection.connection_id &&
            connection.available && connection.native_voice === true) });
      } catch { if (!controller.signal.aborted && current === revision) setCapability({ employeeId, deviceId, provider, available: false }); }
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => { controller.abort(); window.removeEventListener('focus', refresh); };
  }, [provider, nativeAvailable, deviceId, employeeId]);
  const available = capability?.employeeId === employeeId && capability?.deviceId === deviceId && capability?.provider === provider && capability.available;
  // Account selection is authoritative. The legacy provider hint can be unset
  // for an inherited/default account; it must not hide an advertised capability.
  return nativeAvailable ?? Boolean(available);
}
