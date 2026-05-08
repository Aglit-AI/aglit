import { create } from 'zustand';

export const useMobileActiveSessionsStore = create(set => ({
  activeSessions: new Map(),
  setActiveSessions: value =>
    set(state => ({
      activeSessions: typeof value === 'function' ? value(state.activeSessions) : value,
    })),
}));
