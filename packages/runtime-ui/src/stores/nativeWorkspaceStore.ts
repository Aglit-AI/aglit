import { create } from 'zustand';
import type { ApiAgent } from '../types/api';
import { nativeWorkspaceResponse } from '../api/native-workspace-transport';
import { useRemoteScopeStore } from './remoteScopeStore';

export type NativeWorkspacePeer = { deviceId: string; agent: ApiAgent };
let lifetime = new AbortController();
export const useNativeWorkspaceStore = create<{
  selected: NativeWorkspacePeer | null;
  profileError: string | null;
  select(peer: NativeWorkspacePeer | null): void;
  loadProfile(): void;
}>((set, get) => ({
  selected: null,
  profileError: null,
  select(peer) {
    const selected = get().selected;
    if (selected?.deviceId === peer?.deviceId && selected?.agent.id === peer?.agent.id) return;
    lifetime.abort(); lifetime = new AbortController();
    useRemoteScopeStore.getState().bumpCacheEpoch();
    useRemoteScopeStore.getState().setRouteScope({ deviceId: peer?.deviceId ?? null });
    useRemoteScopeStore.getState().clearContext();
    if (peer) {
      useRemoteScopeStore.getState().applyContext({ deviceId: peer.deviceId,
        resolvedEmployeeId: peer.agent.id, resolvedAgentName: peer.agent.name });
      useRemoteScopeStore.getState().setAuthReady(true);
    }
    set({ selected: peer, profileError: null });
    if (peer) get().loadProfile();
  },
  async loadProfile() {
    const peer = get().selected;
    if (!peer) return;
    const selectionLifetime = lifetime.signal;
    const signal = AbortSignal.any([selectionLifetime, AbortSignal.timeout(20_000)]);
    set({ profileError: null });
    try {
      const path = `/agents/${encodeURIComponent(peer.agent.id)}`;
      const response = await nativeWorkspaceResponse(peer.deviceId, 'GET', path, undefined, { signal });
      if (!response.ok) throw new Error('Employee profile unavailable');
      const { agent } = await response.json() as { agent?: ApiAgent };
      if (agent?.id !== peer.agent.id || typeof agent.name !== 'string') {
        throw new Error('Selected employee profile changed');
      }
      signal.throwIfAborted();
      if (get().selected === peer) set({ selected: { ...peer, agent } });
    } catch {
      if (get().selected === peer && !selectionLifetime.aborted) {
        set({ profileError: 'Could not load this employee’s profile.' });
      }
    }
  },
}));
export function nativeWorkspaceRequestScope(signal?: AbortSignal) {
  const peer = useNativeWorkspaceStore.getState().selected;
  return peer ? { peer, signal: signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal } : null;
}
