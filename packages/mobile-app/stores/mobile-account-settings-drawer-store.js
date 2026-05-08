import { create } from 'zustand';

export const useMobileAccountSettingsDrawerStore = create(set => ({
  drawerState: {},
  setDrawerState: value =>
    set(state => ({
      drawerState: {
        ...state.drawerState,
        ...value,
      },
    })),
}));
