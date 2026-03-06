import { create } from 'zustand';

const STORAGE_KEY = 'aglit-selected-workspace';
export const DEFAULT_AGLIT_WORKSPACE_ID = 'default';

interface SelectedAglitState {
  selectedAglitId: string;
  hasPersistedSelectedAglitId: boolean;
  setSelectedAglitId: (aglitId: string) => void;
}

const readInitialSelectedAglitState = (): {
  selectedAglitId: string;
  hasPersistedSelectedAglitId: boolean;
} => {
  if (typeof window === 'undefined') {
    return {
      selectedAglitId: DEFAULT_AGLIT_WORKSPACE_ID,
      hasPersistedSelectedAglitId: false,
    };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (typeof raw !== 'string') {
      return {
        selectedAglitId: DEFAULT_AGLIT_WORKSPACE_ID,
        hasPersistedSelectedAglitId: false,
      };
    }
    const normalized = raw.trim();
    return {
      selectedAglitId: normalized.length > 0 ? normalized : DEFAULT_AGLIT_WORKSPACE_ID,
      hasPersistedSelectedAglitId: normalized.length > 0,
    };
  } catch {
    return {
      selectedAglitId: DEFAULT_AGLIT_WORKSPACE_ID,
      hasPersistedSelectedAglitId: false,
    };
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
  ...readInitialSelectedAglitState(),
  setSelectedAglitId: aglitId =>
    set(() => {
      const normalized = aglitId.trim() || DEFAULT_AGLIT_WORKSPACE_ID;
      persistSelectedAglitId(normalized);
      return {
        selectedAglitId: normalized,
        hasPersistedSelectedAglitId: true,
      };
    }),
}));
