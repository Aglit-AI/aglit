import { create } from 'zustand';

interface ToolsStore {
  enabledTools: Set<string>;
  toggleTool: (toolName: string) => void;
  setEnabledTools: (tools: string[]) => void;
  clearEnabledTools: () => void;
  initializeFromConfig: () => Promise<void>;
}



export const useToolsStore = create<ToolsStore>((set, get) => ({
  enabledTools: new Set(['Google Calendar', 'Google Directory']), // Default fallback
  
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

  initializeFromConfig: async () => {
    try {
      const response = await fetch('http://localhost:8080/tools/available');
      if (response.ok) {
        const data = await response.json();
        // Use all available tools as default enabled tools
        const allToolNames = data.tools?.map((tool: any) => tool.name) || [];
        set({ enabledTools: new Set(allToolNames) });
      }
    } catch (error) {
      console.warn('Failed to load tools config, using defaults:', error);
      // Keep current default if fetch fails
    }
  }
}));
