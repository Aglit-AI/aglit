import { create } from 'zustand';

import { areShallowEqual } from './page-state-store-utils';

export const useMobileDashboardPageStore = create(set => ({
  pageState: null,
  setPageState: value =>
    set(state => (areShallowEqual(state.pageState, value) ? state : { pageState: value })),
}));
