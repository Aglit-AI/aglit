import { create } from 'zustand';

import type { ActiveSessionSnapshot } from '@aglit-ai/types';

type ActiveSessionsUpdater =
  | Map<string, ActiveSessionSnapshot>
  | ((current: Map<string, ActiveSessionSnapshot>) => Map<string, ActiveSessionSnapshot>);

type MobileActiveSessionsStoreState = {
  activeSessions: Map<string, ActiveSessionSnapshot>;
  setActiveSessions: (value: ActiveSessionsUpdater) => void;
};

export const useMobileActiveSessionsStore = create<MobileActiveSessionsStoreState>(set => ({
  activeSessions: new Map(),
  setActiveSessions: value =>
    set(state => ({
      activeSessions:
        typeof value === 'function'
          ? (
              value as (
                current: Map<string, ActiveSessionSnapshot>
              ) => Map<string, ActiveSessionSnapshot>
            )(state.activeSessions)
          : value,
    })),
}));
