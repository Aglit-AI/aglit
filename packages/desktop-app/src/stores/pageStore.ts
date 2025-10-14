import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type View =
  | 'home'
  | 'agents'
  | 'tasks'
  | 'tools'
  | 'browser'
  | 'container'
  | 'virtual-machine'
  | 'chat'
  | 'settings';

interface PageState {
  currentView: View;
  setCurrentView: (view: View) => void;
}

export const usePageStore = create<PageState>()(
  persist(
    set => ({
      currentView: 'home',
      setCurrentView: (view: View) => set({ currentView: view }),
    }),
    {
      name: 'aglit-current-view',
    }
  )
);
