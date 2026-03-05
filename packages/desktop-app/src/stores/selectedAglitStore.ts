import { create } from 'zustand';

const STORAGE_KEY = 'aglit-selected-workspace';
export const DEFAULT_AGLIT_WORKSPACE_ID = 'default';

interface SelectedAglitState {
  selectedAglitId: string;
  setSelectedAglitId: (aglitId: string) => void;
}

const readInitialSelectedAglitId = (): string => {
  if (typeof window === 'undefined') {
    return DEFAULT_AGLIT_WORKSPACE_ID;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (typeof raw !== 'string') {
      return DEFAULT_AGLIT_WORKSPACE_ID;
    }
    const normalized = raw.trim();
    return normalized.length > 0 ? normalized : DEFAULT_AGLIT_WORKSPACE_ID;
  } catch {
    return DEFAULT_AGLIT_WORKSPACE_ID;
  }
};

const persistSelectedAglitId = (aglitId: string) => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, aglitId);
  } catch {
    // Ignore storage failures.
  }
};

export const useSelectedAglitStore = create<SelectedAglitState>(set => ({
  selectedAglitId: readInitialSelectedAglitId(),
  setSelectedAglitId: aglitId =>
    set(() => {
      const normalized = aglitId.trim() || DEFAULT_AGLIT_WORKSPACE_ID;
      persistSelectedAglitId(normalized);
      return { selectedAglitId: normalized };
    }),
}));
