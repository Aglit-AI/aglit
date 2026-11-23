import type { PublicApiDeviceListResponse } from '@aglit-ai/public-api-client';
import { createStore } from 'zustand/vanilla';

export type DeviceInventoryLoader =
  () => Promise<PublicApiDeviceListResponse | null>;
export const DEVICE_INVENTORY_MAX_AGE_MS = 30_000;
export class DeviceInventorySupersededError extends Error {
  constructor() {
    super('Device inventory authorization or revision changed');
  }
}
type DeviceInventoryState = {
  scopeKey: string | null;
  response: PublicApiDeviceListResponse | null;
  fetchedAt: number | null;
  loading: boolean;
  load: (
    loader: DeviceInventoryLoader,
    options?: { force?: boolean }
  ) => Promise<PublicApiDeviceListResponse>;
  peek: () => PublicApiDeviceListResponse | null;
  invalidate: () => void;
};

/** One memory-only roster shared by bootstrap, names and recent chats. */
export const createRemoteDeviceInventoryStore = ({
  getScopeKey,
  now = Date.now,
  maxAgeMs = () => DEVICE_INVENTORY_MAX_AGE_MS,
}: {
  getScopeKey: () => string;
  now?: () => number;
  /** Maximum snapshot age for active reads, including non-fetching peek calls. */
  maxAgeMs?: () => number;
}) => {
  let revision = 0;
  let pending: Promise<PublicApiDeviceListResponse> | null = null;
  return createStore<DeviceInventoryState>((set, get) => {
    const invalidate = () => {
      revision++;
      pending = null;
      set({ scopeKey: null, response: null, fetchedAt: null, loading: false });
    };
    const ensureScope = () => {
      const scopeKey = getScopeKey();
      if (get().scopeKey !== scopeKey) {
        invalidate();
        set({ scopeKey });
      }
      return scopeKey;
    };
    return {
      scopeKey: null,
      response: null,
      fetchedAt: null,
      loading: false,
      invalidate,
      peek: () => {
        ensureScope();
        const state = get();
        return state.response && state.fetchedAt !== null &&
          now() - state.fetchedAt < maxAgeMs()
          ? state.response
          : null;
      },
      load: (loader, options = {}) => {
        const scopeKey = ensureScope();
        const state = get();
        // An explicit refresh joins work already running for this revision.
        if (pending) return pending;
        if (
          !options.force &&
          state.response &&
          state.fetchedAt !== null &&
          now() - state.fetchedAt < maxAgeMs()
        ) {
          return Promise.resolve(state.response);
        }
        const requestRevision = revision;
        const request = Promise.resolve()
          .then(loader)
          .then((response) => {
            if (getScopeKey() !== scopeKey) {
              ensureScope();
              throw new DeviceInventorySupersededError();
            }
            if (requestRevision !== revision)
              throw new DeviceInventorySupersededError();
            if (!response?.success || !Array.isArray(response.devices)) {
              throw new Error('Accessible devices could not be loaded');
            }
            // Empty authorized inventories are successful, cacheable snapshots.
            set({ response, fetchedAt: now() });
            return response;
          })
          .catch((error) => {
            const status =
              error && typeof error === 'object' && 'status' in error
                ? error.status
                : null;
            if (
              requestRevision === revision &&
              (status === 401 || status === 403)
            )
              invalidate();
            throw error;
          })
          .finally(() => {
            if (pending === request) {
              pending = null;
              set({ loading: false });
            }
          });
        pending = request;
        set({ loading: true });
        return request;
      },
    };
  });
};
