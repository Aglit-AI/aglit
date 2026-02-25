import { create } from 'zustand';

export type View =
  | 'home'
  | 'agents'
  | 'tasks'
  | 'tools-builtin'
  | 'tools-custom'
  | 'tools-mcp'
  | 'skills'
  | 'devices'
  | 'devices-smart-home'
  | 'devices-printers'
  | 'security-sessions'
  | 'apps'
  | 'browser'
  | 'container'
  | 'chat'
  | 'settings';

/** Pending agent import from deep link (aglit-ai://agents/{agentId}) */
export interface PendingAgentImport {
  agentId: string;
}

export interface PendingTaskNavigation {
  taskId: string;
  createdAt: number;
}

interface PageState {
  currentView: View;
  setCurrentView: (view: View) => void;
  /** Pending agent import from deep link */
  pendingAgentImport: PendingAgentImport | null;
  setPendingAgentImport: (data: PendingAgentImport | null) => void;
  /** Pending task deep-link navigation request */
  pendingTaskNavigation: PendingTaskNavigation | null;
  requestTaskNavigation: (taskId: string) => void;
  consumeTaskNavigation: () => PendingTaskNavigation | null;
  /** Tool to open on tools page */
  toolPageToolId: string | null;
  setToolPageToolId: (toolId: string | null) => void;
}

export const usePageStore = create<PageState>((set, get) => ({
  currentView: 'home',
  setCurrentView: (view: View) => set({ currentView: view }),
  pendingAgentImport: null,
  setPendingAgentImport: (data: PendingAgentImport | null) => set({ pendingAgentImport: data }),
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
  toolPageToolId: null,
  setToolPageToolId: (toolId: string | null) => set({ toolPageToolId: toolId }),
}));
