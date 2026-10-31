import { create } from 'zustand';

const STORAGE_KEY = 'aglit-selected-workspace';
const STORAGE_MODE_KEY = 'aglit-selected-workspace-mode';
const STORAGE_SOURCE_MODE_KEY = 'aglit-selected-workspace-source-mode';
export const DEFAULT_WORKSPACE_ID = 'default';

type SelectionMode = 'auto' | 'manual';
export type WorkspaceSourceMode = 'live' | 'dev';

interface SelectedWorkspaceState {
  selectedWorkspaceId: string;
  hasPersistedSelectedWorkspaceId: boolean;
  selectionMode: SelectionMode;
  sourceMode: WorkspaceSourceMode;
  setSelectedWorkspaceId: (
    workspaceId: string,
    options?: { selectionMode?: SelectionMode }
  ) => void;
  setSourceMode: (sourceMode: WorkspaceSourceMode) => void;
  clearSelectedWorkspaceState: () => void;
}

const readInitialSelectedWorkspaceState = (): {
  selectedWorkspaceId: string;
  hasPersistedSelectedWorkspaceId: boolean;
  selectionMode: SelectionMode;
  sourceMode: WorkspaceSourceMode;
} => {
  if (typeof window === 'undefined') {
    return {
      selectedWorkspaceId: DEFAULT_WORKSPACE_ID,
      hasPersistedSelectedWorkspaceId: false,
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
        selectedWorkspaceId: DEFAULT_WORKSPACE_ID,
        hasPersistedSelectedWorkspaceId: false,
        selectionMode: 'auto',
        sourceMode: rawSourceMode === 'dev' ? 'dev' : 'live',
      };
    }
    const normalized = raw.trim();
    const normalizedId = normalized.length > 0 ? normalized : DEFAULT_WORKSPACE_ID;
    const selectionMode: SelectionMode =
      rawMode === 'manual' || rawMode === 'auto'
        ? rawMode
        : normalizedId === DEFAULT_WORKSPACE_ID
          ? 'auto'
          : 'manual';
    return {
      selectedWorkspaceId: normalizedId,
      hasPersistedSelectedWorkspaceId: normalized.length > 0,
      selectionMode,
      sourceMode: rawSourceMode === 'dev' ? 'dev' : 'live',
    };
  } catch {
    return {
      selectedWorkspaceId: DEFAULT_WORKSPACE_ID,
      hasPersistedSelectedWorkspaceId: false,
      selectionMode: 'auto',
      sourceMode: 'live',
    };
  }
};

const persistSelectedWorkspaceState = (
  workspaceId: string,
  selectionMode: SelectionMode,
  sourceMode: WorkspaceSourceMode
) => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, workspaceId);
    window.localStorage.setItem(STORAGE_MODE_KEY, selectionMode);
    window.localStorage.setItem(STORAGE_SOURCE_MODE_KEY, sourceMode);
  } catch {
    // Ignore storage failures.
  }
};

const clearPersistedSelectedWorkspaceState = () => {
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

export const useSelectedWorkspaceStore = create<SelectedWorkspaceState>(set => ({
  ...readInitialSelectedWorkspaceState(),
  setSelectedWorkspaceId: (workspaceId, options) =>
    set(state => {
      const normalized = workspaceId.trim() || DEFAULT_WORKSPACE_ID;
      const selectionMode = options?.selectionMode ?? 'manual';
      if (
        state.selectedWorkspaceId === normalized &&
        state.selectionMode === selectionMode &&
        state.hasPersistedSelectedWorkspaceId
      ) {
        return state;
      }
      persistSelectedWorkspaceState(normalized, selectionMode, state.sourceMode);
      return {
        selectedWorkspaceId: normalized,
        hasPersistedSelectedWorkspaceId: true,
        selectionMode,
      };
    }),
  setSourceMode: sourceMode =>
    set(state => {
      if (state.sourceMode === sourceMode) {
        return state;
      }
      persistSelectedWorkspaceState(state.selectedWorkspaceId, state.selectionMode, sourceMode);
      return { sourceMode };
    }),
  clearSelectedWorkspaceState: () =>
    set(() => {
      clearPersistedSelectedWorkspaceState();
      return {
        selectedWorkspaceId: DEFAULT_WORKSPACE_ID,
        hasPersistedSelectedWorkspaceId: false,
        selectionMode: 'auto',
        sourceMode: 'live',
      };
    }),
}));
