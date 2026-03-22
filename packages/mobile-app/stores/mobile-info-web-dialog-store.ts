import { create } from 'zustand';

type MobileInfoWebDialogStoreState = {
  infoModal: { title: string; url: string } | null;
  setInfoModal: (value: { title: string; url: string } | null) => void;
};

export const useMobileInfoWebDialogStore = create<MobileInfoWebDialogStoreState>(set => ({
  infoModal: null,
  setInfoModal: value => set({ infoModal: value }),
}));
