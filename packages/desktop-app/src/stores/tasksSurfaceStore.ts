import { create } from 'zustand';

export type TasksSurfaceView = 'list' | 'board';

type TasksSurfaceState = {
  view: TasksSurfaceView;
  focusedTaskId: string | null;
  setView: (view: TasksSurfaceView) => void;
  setFocusedTaskId: (taskId: string | null | undefined) => void;
  clearFocusedTaskId: () => void;
  hydrateFromLocation: () => void;
};

const normalizeFocusedTaskId = (value: string | null | undefined): string | null => {
  const normalized = value?.trim() ?? '';
  return normalized.length > 0 ? normalized : null;
};

const readViewFromLocation = (): TasksSurfaceView => {
  if (typeof window === 'undefined') {
    return 'board';
  }
  return new URLSearchParams(window.location.search).get('view') === 'list' ? 'list' : 'board';
};

const readFocusedTaskIdFromLocation = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const params = new URLSearchParams(window.location.search);
  const queryTaskId = normalizeFocusedTaskId(params.get('taskId') ?? params.get('task'));
  if (queryTaskId) {
    return queryTaskId;
  }
  const match = /^\/tasks\/([^/?#]+)/.exec(window.location.pathname);
  if (!match?.[1]) {
    return null;
  }
  try {
    return normalizeFocusedTaskId(decodeURIComponent(match[1]));
  } catch {
    return normalizeFocusedTaskId(match[1]);
  }
};

export const useTasksSurfaceStore = create<TasksSurfaceState>(set => ({
  view: readViewFromLocation(),
  focusedTaskId: readFocusedTaskIdFromLocation(),
  setView: view => set({ view }),
  setFocusedTaskId: taskId => set({ focusedTaskId: normalizeFocusedTaskId(taskId) }),
  clearFocusedTaskId: () => set({ focusedTaskId: null }),
  hydrateFromLocation: () =>
    set({
      view: readViewFromLocation(),
      focusedTaskId: readFocusedTaskIdFromLocation(),
    }),
}));
