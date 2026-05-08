import { create } from 'zustand';

export const useMobileInfoWebDialogStore = create(set => ({
  infoModal: null,
  setInfoModal: value => set({ infoModal: value }),
}));
