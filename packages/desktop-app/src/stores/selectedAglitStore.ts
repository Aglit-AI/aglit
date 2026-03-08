import { create } from 'zustand';

const STORAGE_KEY = 'aglit-selected-workspace';
const STORAGE_MODE_KEY = 'aglit-selected-workspace-mode';
export const DEFAULT_AGLIT_WORKSPACE_ID = 'default';

type SelectionMode = 'auto' | 'manual';

interface SelectedAglitState {
  selectedAglitId: string;
  hasPersistedSelectedAglitId: boolean;
  selectionMode: SelectionMode;
  setSelectedAglitId: (aglitId: string, options?: { selectionMode?: SelectionMode }) => void;
}

const readInitialSelectedAglitState = (): {
  selectedAglitId: string;
  hasPersistedSelectedAglitId: boolean;
  selectionMode: SelectionMode;
} => {
  if (typeof window === 'undefined') {
    return {
      selectedAglitId: DEFAULT_AGLIT_WORKSPACE_ID,
      hasPersistedSelectedAglitId: false,
      selectionMode: 'auto',
    };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const rawMode = window.localStorage.getItem(STORAGE_MODE_KEY);
    if (typeof raw !== 'string') {
      return {
        selectedAglitId: DEFAULT_AGLIT_WORKSPACE_ID,
        hasPersistedSelectedAglitId: false,
        selectionMode: 'auto',
      };
    }
    const normalized = raw.trim();
    const normalizedId = normalized.length > 0 ? normalized : DEFAULT_AGLIT_WORKSPACE_ID;
    const selectionMode: SelectionMode =
      rawMode === 'manual' || rawMode === 'auto'
        ? rawMode
        : normalizedId === DEFAULT_AGLIT_WORKSPACE_ID
          ? 'auto'
          : 'manual';
    return {
      selectedAglitId: normalizedId,
      hasPersistedSelectedAglitId: normalized.length > 0,
      selectionMode,
    };
  } catch {
    return {
      selectedAglitId: DEFAULT_AGLIT_WORKSPACE_ID,
      hasPersistedSelectedAglitId: false,
      selectionMode: 'auto',
    };
  }
};

const persistSelectedAglitId = (aglitId: string, selectionMode: SelectionMode) => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, aglitId);
    window.localStorage.setItem(STORAGE_MODE_KEY, selectionMode);
  } catch {
    // Ignore storage failures.
  }
};

export const useSelectedAglitStore = create<SelectedAglitState>(set => ({
  ...readInitialSelectedAglitState(),
  setSelectedAglitId: (aglitId, options) =>
    set(() => {
      const normalized = aglitId.trim() || DEFAULT_AGLIT_WORKSPACE_ID;
      const selectionMode = options?.selectionMode ?? 'manual';
      persistSelectedAglitId(normalized, selectionMode);
      return {
        selectedAglitId: normalized,
        hasPersistedSelectedAglitId: true,
        selectionMode,
      };
    }),
}));
