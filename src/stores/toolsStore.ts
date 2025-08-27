import { create } from 'zustand';

interface ToolsStore {
  enabledTools: Set<string>;
  toggleTool: (toolName: string) => void;
  setEnabledTools: (tools: string[]) => void;
  clearEnabledTools: () => void;
}



export const useToolsStore = create<ToolsStore>((set) => ({
  enabledTools: new Set(['Google Calendar', 'Google Directory']), // Default for Executive Assistant
  
  toggleTool: (toolName: string) => 
    set((state) => {
      const newSet = new Set(state.enabledTools);
      if (newSet.has(toolName)) {
        newSet.delete(toolName);
      } else {
        newSet.add(toolName);
      }
      return { enabledTools: newSet };
    }),
  
  setEnabledTools: (tools: string[]) => 
    set({ enabledTools: new Set(tools) }),
  
  clearEnabledTools: () => 
    set({ enabledTools: new Set() }),


}));
