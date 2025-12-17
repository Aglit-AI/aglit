import { create } from 'zustand';

export type View =
  | 'home'
  | 'agents'
  | 'tasks'
  | 'tools-builtin'
  | 'tools-custom'
  | 'tools-mcp'
  | 'security-sessions'
  | 'apps'
  | 'browser'
  | 'container'
  | 'chat'
  | 'memories'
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
}

export const usePageStore = create<PageState>(set => ({
  currentView: 'home',
  setCurrentView: (view: View) => set({ currentView: view }),
  pendingAgentImport: null,
  setPendingAgentImport: (data: PendingAgentImport | null) => set({ pendingAgentImport: data }),
}));
