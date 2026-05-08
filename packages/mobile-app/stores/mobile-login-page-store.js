import { create } from 'zustand';

import { areShallowEqual } from './page-state-store-utils';

export const useMobileLoginPageStore = create(set => ({
  pageState: null,
  setPageState: value =>
    set(state => (areShallowEqual(state.pageState, value) ? state : { pageState: value })),
}));
