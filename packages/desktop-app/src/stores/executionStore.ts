import { create } from 'zustand';

interface ExecutionStore {
  executingTools: Set<string>;
  addExecutingTool: (toolId: string) => void;
  removeExecutingTool: (toolId: string) => void;
  isToolExecuting: (toolId: string) => boolean;
  clearAll: () => void;
}

export const useExecutionStore = create<ExecutionStore>((set, get) => ({
  executingTools: new Set(),
  
  addExecutingTool: (toolId: string) => {
    const current = get().executingTools;
    const newSet = new Set(current);
    newSet.add(toolId);
    set({ executingTools: newSet });
  },
  
  removeExecutingTool: (toolId: string) => {
    const current = get().executingTools;
    const newSet = new Set(current);
    newSet.delete(toolId);
    set({ executingTools: newSet });
  },
  
  isToolExecuting: (toolId: string) => {
    return get().executingTools.has(toolId);
  },
  
  clearAll: () => {
    set({ executingTools: new Set() });
  },
}));