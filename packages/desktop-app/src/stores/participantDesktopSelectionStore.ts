import { create } from 'zustand';

/** View preference only. A selection is usable only while present in authorized inventory. */
export const useParticipantDesktopSelectionStore = create<{
  selections: Record<string, string>;
  select: (scopeKey: string, deviceId: string) => void;
}>((set) => ({
  selections: {},
  select: (scopeKey, deviceId) => set(state => ({
    selections: Object.fromEntries([
      ...Object.entries(state.selections).filter(([key]) => key !== scopeKey).slice(-199),
      [scopeKey, deviceId],
    ]),
  })),
}));
