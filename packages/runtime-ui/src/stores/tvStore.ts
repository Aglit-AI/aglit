import { create } from 'zustand';

import { executeTool } from '../hooks/useToolsAPI';

export type TvDevice = {
  id: string;
  platform?: 'androidtv' | 'roku';
  status: string;
  adbEnabled?: boolean;
  remoteAvailable?: boolean;
  remotePaired?: boolean;
  remotePort?: number;
  pairingPort?: number;
  name?: string;
  ip?: string;
  port?: number;
  model?: string;
  product?: string;
  device?: string;
  mac?: string;
  appsInstalled?: string[];
  appsDetailed?: { id: string; name: string }[];
};

type LoadTvsOptions = {
  includePackages?: boolean;
  includeMdns?: boolean;
  mdnsTimeoutMs?: number;
};

type TvStoreState = {
  devices: TvDevice[];
  loading: boolean;
  error: string | null;
  lastFetchedAt: number | null;
  loadTvs: (options?: LoadTvsOptions) => Promise<TvDevice[]>;
};

export const useTvStore = create<TvStoreState>((set, get) => ({
  devices: [],
  loading: false,
  error: null,
  lastFetchedAt: null,
  loadTvs: async (options = {}) => {
    if (get().loading) {
      return get().devices;
    }

    set({ loading: true, error: null });
    try {
      const result = await executeTool({
        toolName: 'p1_device',
        args: {
          device: 'tv',
          action: 'list_tvs',
          args: {
            includeOffline: true,
            includePackages: Boolean(options.includePackages),
            includeMdns: options.includeMdns !== undefined ? Boolean(options.includeMdns) : false,
            mdnsTimeoutMs: options.mdnsTimeoutMs,
          },
        },
        x_aglit_ai_tool_reason: 'UI: List TV devices',
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Unable to load TV devices.');
      }

      const payload = result.data as { tvs?: TvDevice[] };
      const nextDevices = Array.isArray(payload.tvs) ? payload.tvs : [];
      set({ devices: nextDevices, loading: false, lastFetchedAt: Date.now() });
      return nextDevices;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({ loading: false, error: message });
      return get().devices;
    }
  },
}));
