import { create } from 'zustand';

const STORAGE_KEY = 'aglit-selected-workspace';
const STORAGE_MODE_KEY = 'aglit-selected-workspace-mode';
const STORAGE_SOURCE_MODE_KEY = 'aglit-selected-workspace-source-mode';
export const DEFAULT_AGLIT_WORKSPACE_ID = 'default';

type SelectionMode = 'auto' | 'manual';
export type AglitSourceMode = 'live' | 'dev';

interface SelectedAglitState {
  selectedAglitId: string;
  hasPersistedSelectedAglitId: boolean;
  selectionMode: SelectionMode;
  sourceMode: AglitSourceMode;
  setSelectedAglitId: (aglitId: string, options?: { selectionMode?: SelectionMode }) => void;
  setSourceMode: (sourceMode: AglitSourceMode) => void;
  clearSelectedAglitState: () => void;
}

const readInitialSelectedAglitState = (): {
  selectedAglitId: string;
  hasPersistedSelectedAglitId: boolean;
  selectionMode: SelectionMode;
  sourceMode: AglitSourceMode;
} => {
  if (typeof window === 'undefined') {
    return {
      selectedAglitId: DEFAULT_AGLIT_WORKSPACE_ID,
      hasPersistedSelectedAglitId: false,
      selectionMode: 'auto',
      sourceMode: 'live',
    };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const rawMode = window.localStorage.getItem(STORAGE_MODE_KEY);
    const rawSourceMode = window.localStorage.getItem(STORAGE_SOURCE_MODE_KEY);
    if (typeof raw !== 'string') {
      return {
        selectedAglitId: DEFAULT_AGLIT_WORKSPACE_ID,
        hasPersistedSelectedAglitId: false,
        selectionMode: 'auto',
        sourceMode: rawSourceMode === 'dev' ? 'dev' : 'live',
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
      sourceMode: rawSourceMode === 'dev' ? 'dev' : 'live',
    };
  } catch {
    return {
      selectedAglitId: DEFAULT_AGLIT_WORKSPACE_ID,
      hasPersistedSelectedAglitId: false,
      selectionMode: 'auto',
      sourceMode: 'live',
    };
  }
};

const persistSelectedAglitState = (
  aglitId: string,
  selectionMode: SelectionMode,
  sourceMode: AglitSourceMode
) => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, aglitId);
    window.localStorage.setItem(STORAGE_MODE_KEY, selectionMode);
    window.localStorage.setItem(STORAGE_SOURCE_MODE_KEY, sourceMode);
  } catch {
    // Ignore storage failures.
  }
};

const clearPersistedSelectedAglitState = () => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(STORAGE_MODE_KEY);
    window.localStorage.removeItem(STORAGE_SOURCE_MODE_KEY);
  } catch {
    // Ignore storage failures.
  }
};

export const useSelectedAglitStore = create<SelectedAglitState>(set => ({
  ...readInitialSelectedAglitState(),
  setSelectedAglitId: (aglitId, options) =>
    set(state => {
      const normalized = aglitId.trim() || DEFAULT_AGLIT_WORKSPACE_ID;
      const selectionMode = options?.selectionMode ?? 'manual';
      persistSelectedAglitState(normalized, selectionMode, state.sourceMode);
      return {
        selectedAglitId: normalized,
        hasPersistedSelectedAglitId: true,
        selectionMode,
      };
    }),
  setSourceMode: sourceMode =>
    set(state => {
      persistSelectedAglitState(state.selectedAglitId, state.selectionMode, sourceMode);
      return { sourceMode };
    }),
  clearSelectedAglitState: () =>
    set(() => {
      clearPersistedSelectedAglitState();
      return {
        selectedAglitId: DEFAULT_AGLIT_WORKSPACE_ID,
        hasPersistedSelectedAglitId: false,
        selectionMode: 'auto',
        sourceMode: 'live',
      };
    }),
}));
