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

interface PageState {
  currentView: View;
  setCurrentView: (view: View) => void;
  /** Pending agent import from deep link */
  pendingAgentImport: PendingAgentImport | null;
  setPendingAgentImport: (data: PendingAgentImport | null) => void;
  /** Tool to open on tools page */
  toolPageToolId: string | null;
  setToolPageToolId: (toolId: string | null) => void;
}

export const usePageStore = create<PageState>(set => ({
  currentView: 'home',
  setCurrentView: (view: View) => set({ currentView: view }),
  pendingAgentImport: null,
  setPendingAgentImport: (data: PendingAgentImport | null) => set({ pendingAgentImport: data }),
  toolPageToolId: null,
  setToolPageToolId: (toolId: string | null) => set({ toolPageToolId: toolId }),
}));
