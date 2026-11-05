import { create } from 'zustand';

export type View =
  | 'new-chat'
  | 'home'
  | 'aglits'
  | 'agents'
  | 'tasks'
  | 'tools-builtin'
  | 'tools-custom'
  | 'tools-mcp'
  | 'skills'
  | 'local-employee-setup'
  | 'security-sessions'
  | 'apps'
  | 'browser'
  | 'container'
  | 'computer'
  | 'terminal'
  | 'file-editor'
  | 'chat'
  | 'settings';

// Keep old view IDs readable for saved navigation and incoming deep links.
const RETIRED_PAGE_VIEWS = new Set<View>([
  'aglits', 'skills', 'agents', 'tools-builtin', 'tools-custom', 'tools-mcp',
  'security-sessions', 'apps', 'browser', 'container',
]);
export const resolveActiveView = (view: View): View =>
  RETIRED_PAGE_VIEWS.has(view) ? 'new-chat' : view;

export interface PendingTaskNavigation {
  taskId: string;
  createdAt: number;
}

interface PageState {
  currentView: View;
  setCurrentView: (view: View) => void;
  /** Pending task deep-link navigation request */
  pendingTaskNavigation: PendingTaskNavigation | null;
  requestTaskNavigation: (taskId: string) => void;
  consumeTaskNavigation: () => PendingTaskNavigation | null;
}

export const usePageStore = create<PageState>((set, get) => ({
  currentView: 'new-chat',
  setCurrentView: (view: View) =>
    set(current => {
      const nextView = resolveActiveView(view);
      return current.currentView === nextView ? current : { currentView: nextView };
    }),
  pendingTaskNavigation: null,
  requestTaskNavigation: taskId =>
    set({
      pendingTaskNavigation: {
        taskId,
        createdAt: Date.now(),
      },
    }),
  consumeTaskNavigation: () => {
    const current = get().pendingTaskNavigation;
    if (current) {
      set({ pendingTaskNavigation: null });
    }
    return current;
  },
}));
