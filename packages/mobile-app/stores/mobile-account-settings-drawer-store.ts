import { create } from 'zustand';

export type AccountSettingsDrawerViewState = {
  [key: string]: unknown;
};

type MobileAccountSettingsDrawerStoreState = {
  drawerState: AccountSettingsDrawerViewState;
  setDrawerState: (value: Partial<AccountSettingsDrawerViewState>) => void;
};

export const useMobileAccountSettingsDrawerStore = create<MobileAccountSettingsDrawerStoreState>(
  set => ({
    drawerState: {},
    setDrawerState: value =>
      set(state => ({
        drawerState: {
          ...state.drawerState,
          ...value,
        },
      })),
  })
);
