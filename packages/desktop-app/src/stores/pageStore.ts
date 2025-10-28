import { create } from 'zustand';

export type View =
  | 'home'
  | 'agents'
  | 'tasks'
  | 'tools-browser'
  | 'tools-shell'
  | 'tools-app'
  | 'tools-mcps'
  | 'security-computer'
  | 'browser'
  | 'container'
  | 'virtual-machine'
  | 'chat'
  | 'settings'
  | 'desktop-sessions';

interface PageState {
  currentView: View;
  setCurrentView: (view: View) => void;
}

export const usePageStore = create<PageState>(set => ({
  currentView: 'home',
  setCurrentView: (view: View) => set({ currentView: view }),
}));
