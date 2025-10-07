import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface ToolVisibilityState {
  hiddenCompanies: Set<string>;
  hiddenTools: Set<string>;
  // actions
  hideCompany: (providerId: string) => void;
  showCompany: (providerId: string) => void;
  toggleCompany: (providerId: string) => void;
  isCompanyHidden: (providerId: string) => boolean;
  hideTool: (toolName: string) => void;
  showTool: (toolName: string) => void;
  toggleTool: (toolName: string) => void;
  isToolHidden: (toolName: string) => boolean;
  clearAll: () => void;
}

export const useToolVisibilityStore = create<ToolVisibilityState>()(
  persist(
    (set, get) => ({
      hiddenCompanies: new Set<string>(),
      hiddenTools: new Set<string>(),

      hideCompany: (providerId: string) =>
        set(state => ({ hiddenCompanies: new Set(state.hiddenCompanies).add(providerId) })),
      showCompany: (providerId: string) =>
        set(state => {
          const s = new Set(state.hiddenCompanies);
          s.delete(providerId);
          return { hiddenCompanies: s };
        }),
      toggleCompany: (providerId: string) =>
        set(state => {
          const s = new Set(state.hiddenCompanies);
          if (s.has(providerId)) s.delete(providerId);
          else s.add(providerId);
          return { hiddenCompanies: s };
        }),
      isCompanyHidden: (providerId: string) => get().hiddenCompanies.has(providerId),

      hideTool: (toolName: string) =>
        set(state => ({ hiddenTools: new Set(state.hiddenTools).add(toolName) })),
      showTool: (toolName: string) =>
        set(state => {
          const s = new Set(state.hiddenTools);
          s.delete(toolName);
          return { hiddenTools: s };
        }),
      toggleTool: (toolName: string) =>
        set(state => {
          const s = new Set(state.hiddenTools);
          if (s.has(toolName)) s.delete(toolName);
          else s.add(toolName);
          return { hiddenTools: s };
        }),
      isToolHidden: (toolName: string) => get().hiddenTools.has(toolName),

      clearAll: () => set({ hiddenCompanies: new Set(), hiddenTools: new Set() }),
    }),
    {
      name: 'tool-visibility',
      partialize: state =>
        ({
          hiddenCompanies: Array.from(state.hiddenCompanies),
          hiddenTools: Array.from(state.hiddenTools),
        }) as any,
      // Convert arrays back to Sets on rehydrate
      onRehydrateStorage: () => state => {
        if (!state) return;
        const anyState = state as any;
        if (Array.isArray(anyState.hiddenCompanies))
          anyState.hiddenCompanies = new Set(anyState.hiddenCompanies);
        if (Array.isArray(anyState.hiddenTools))
          anyState.hiddenTools = new Set(anyState.hiddenTools);
      },
    }
  )
);
