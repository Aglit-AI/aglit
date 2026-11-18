import { create } from 'zustand';
import type { ApiAgent } from '../types/api';
import { useRemoteScopeStore } from './remoteScopeStore';

export type NativeWorkspacePeer = { deviceId: string; agent: ApiAgent };
let lifetime = new AbortController();
export const useNativeWorkspaceStore = create<{ selected: NativeWorkspacePeer | null; select(peer: NativeWorkspacePeer | null): void }>(set => ({
  selected: null,
  select(peer) {
    lifetime.abort(); lifetime = new AbortController();
    useRemoteScopeStore.getState().bumpCacheEpoch();
    useRemoteScopeStore.getState().setRouteScope({ deviceId: peer?.deviceId ?? null });
    useRemoteScopeStore.getState().clearContext();
    if (peer) {
      useRemoteScopeStore.getState().applyContext({ deviceId: peer.deviceId,
        resolvedEmployeeId: peer.agent.id, resolvedAgentName: peer.agent.name });
      useRemoteScopeStore.getState().setAuthReady(true);
    }
    set({ selected: peer });
  },
}));
export function nativeWorkspaceRequestScope(signal?: AbortSignal) {
  const peer = useNativeWorkspaceStore.getState().selected;
  return peer ? { peer, signal: signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal } : null;
}
