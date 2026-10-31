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
  | 'devices'
  | 'local-employee-setup'
  | 'devices-tv'
  | 'devices-smart-home'
  | 'devices-printers'
  | 'security-sessions'
  | 'apps'
  | 'browser'
  | 'container'
  | 'computer'
  | 'terminal'
  | 'file-editor'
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

export interface PendingAglitNavigation {
  workspaceId?: string;
  resourceType?: 'agent' | 'task' | 'skill' | 'custom_tool';
  resourceId?: string;
  sourceUrl?: string;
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
  /** Pending Aglit deep-link navigation request */
  pendingAglitNavigation: PendingAglitNavigation | null;
  requestAglitNavigation: (
    payload: Omit<PendingAglitNavigation, 'createdAt'> & { createdAt?: number }
  ) => void;
  consumeAglitNavigation: () => PendingAglitNavigation | null;
  /** Tool to open on tools page */
  toolPageToolId: string | null;
  setToolPageToolId: (toolId: string | null) => void;
}

export const usePageStore = create<PageState>((set, get) => ({
  currentView: 'new-chat',
  setCurrentView: (view: View) =>
    set(current => (current.currentView === view ? current : { currentView: view })),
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
  pendingAglitNavigation: null,
  requestAglitNavigation: payload =>
    set({
      pendingAglitNavigation: {
        ...payload,
        createdAt: payload.createdAt ?? Date.now(),
      },
    }),
  consumeAglitNavigation: () => {
    const current = get().pendingAglitNavigation;
    if (current) {
      set({ pendingAglitNavigation: null });
    }
    return current;
  },
  toolPageToolId: null,
  setToolPageToolId: (toolId: string | null) => set({ toolPageToolId: toolId }),
}));
