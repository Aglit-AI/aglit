import { create } from 'zustand';

const DEFAULT_WARNING_MESSAGE =
  'You have unsaved changes. Navigating away will discard them. Continue?';

type GuardId = string;

interface UnsavedChangesGuard {
  id: GuardId;
  hasUnsavedChanges: boolean;
  message?: string;
}

interface UnsavedChangesState {
  guards: Record<GuardId, UnsavedChangesGuard>;
  registerGuard: (
    id: GuardId,
    guard?: Partial<Omit<UnsavedChangesGuard, 'id'>>
  ) => void;
  unregisterGuard: (id: GuardId) => void;
  updateGuard: (
    id: GuardId,
    updates: Partial<Omit<UnsavedChangesGuard, 'id'>>
  ) => void;
  hasUnsavedChanges: () => boolean;
  getWarningMessage: () => string;
  confirmNavigationIfNeeded: () => boolean;
}

export const useUnsavedChangesStore = create<UnsavedChangesState>((set, get) => ({
  guards: {},
  registerGuard: (id, guard) =>
    set(state => ({
      guards: {
        ...state.guards,
        [id]: {
          id,
          hasUnsavedChanges: guard?.hasUnsavedChanges ?? false,
          message: guard?.message,
        },
      },
    })),
  unregisterGuard: id =>
    set(state => {
      if (!state.guards[id]) {
        return state;
      }

      const nextGuards = { ...state.guards };
      delete nextGuards[id];
      return { guards: nextGuards };
    }),
  updateGuard: (id, updates) =>
    set(state => {
      const existing = state.guards[id];
      if (!existing) {
        return state;
      }

      return {
        guards: {
          ...state.guards,
          [id]: {
            ...existing,
            ...updates,
            id,
          },
        },
      };
    }),
  hasUnsavedChanges: () =>
    Object.values(get().guards).some(guard => guard.hasUnsavedChanges),
  getWarningMessage: () => {
    const guardWithMessage = Object.values(get().guards).find(
      guard => guard.hasUnsavedChanges && guard.message
    );

    return guardWithMessage?.message ?? DEFAULT_WARNING_MESSAGE;
  },
  confirmNavigationIfNeeded: () => {
    if (!get().hasUnsavedChanges()) {
      return true;
    }

    const message = get().getWarningMessage();
    return window.confirm(message);
  },
}));
