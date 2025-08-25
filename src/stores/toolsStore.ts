import { create } from 'zustand';

interface ToolsStore {
  enabledTools: Set<string>;
  toggleTool: (toolName: string) => void;
  setEnabledTools: (tools: string[]) => void;
  clearEnabledTools: () => void;
  setDefaultToolsForAgent: (agent: string) => void;
}

// Default tools for each agent
const getDefaultToolsForAgent = (agent: string): string[] => {
  switch (agent) {
    case 'Executive Assistant':
      return ['Google Calendar', 'Google Directory'];
    case 'Data Analyst':
      return ['Redash', 'Snowflake', 'Coding'];
    case 'Support Engineer':
      return ['Datadog', 'PagerDuty', 'Slack'];
    default:
      return ['Google Calendar', 'Google Directory'];
  }
};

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

  setDefaultToolsForAgent: (agent: string) => 
    set({ enabledTools: new Set(getDefaultToolsForAgent(agent)) }),
}));
