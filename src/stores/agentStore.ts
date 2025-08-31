import { create } from 'zustand';
import { persist } from 'zustand/middleware';
// Note: toolsInvocationService is deprecated, use hooks in components instead

export interface Agent {
  id: string;
  name: string;
  toolNames: string[];
  contextsByTool?: Record<string, string>;
  systemPrompt?: string;
}

interface AgentState {
  agents: Agent[];
  currentAgentId: string | null;
  createAgent: (name?: string) => Agent;
  deleteAgent: (id: string) => void;
  renameAgent: (id: string, name: string) => void;
  setCurrentAgent: (id: string | null) => void;
  setAgentTools: (id: string, toolNames: string[]) => void;
  setAgentContexts: (id: string, contexts: Record<string, string>) => void;
  setAgentSystemPrompt: (id: string, systemPrompt: string) => void;
}

// Define Google tools for Executive Assistant
const GOOGLE_EXECUTIVE_TOOLS = [
  'gmail_list_messages',
  'gmail_get_message',
  'gmail_send_message',
  'calendar_list_events',
  'calendar_create_event',
  'drive_list_files',
  'drive_get_file',
  'contacts_find_person',
  'contacts_list'
];

// Create the default Executive Assistant agent
const createExecutiveAssistantAgent = (): Agent => {
  const id = 'executive-assistant-default';
  return {
    id,
    name: 'Executive Assistant',
    toolNames: GOOGLE_EXECUTIVE_TOOLS,
    systemPrompt: 'You are a professional executive assistant with access to Google Workspace tools. Help users manage their email, calendar, contacts, and documents efficiently. Always be polite, professional, and proactive in offering solutions.',
    contextsByTool: {
      'gmail_send_message': 'Help with professional email composition and management',
      'calendar_create_event': 'Schedule meetings and manage calendar events',
      'contacts_find_person': 'Find and manage professional contacts',
      'drive_list_files': 'Organize and locate important documents'
    }
  };
};

// Sync Executive Assistant with MCP server
const syncExecutiveAssistantWithMCP = async (agent: Agent) => {
  try {
    // Note: toolsInvocationService is deprecated, use hooks in components instead
    console.log('Executive Assistant sync is deprecated in this store, use hooks in components instead');
  } catch (error) {
    console.error('Failed to sync Executive Assistant with MCP server:', error);
  }
};

export const useAgentStore = create<AgentState>()(
  persist(
    (set, get) => ({
      agents: [], // Will be initialized by the onRehydrateStorage callback
      currentAgentId: null, // Will be set by the onRehydrateStorage callback
      createAgent: (name?: string) => {
        const id = (typeof crypto !== 'undefined' && (crypto as any).randomUUID) ? (crypto as any).randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const agent: Agent = { id, name: name || 'New Agent', toolNames: [], contextsByTool: {} };
        set(state => ({ agents: [agent, ...state.agents], currentAgentId: id }));
        return agent;
      },
      deleteAgent: (id: string) => {
        set(state => ({ agents: state.agents.filter(a => a.id !== id), currentAgentId: state.currentAgentId === id ? null : state.currentAgentId }));
      },
      renameAgent: (id: string, name: string) => {
        set(state => ({ agents: state.agents.map(a => a.id === id ? { ...a, name } : a) }));
      },
      setCurrentAgent: (id: string | null) => set({ currentAgentId: id }),
      setAgentTools: (id: string, toolNames: string[]) => {
        set(state => ({ agents: state.agents.map(a => a.id === id ? { ...a, toolNames } : a) }));
      },
      setAgentContexts: (id: string, contexts: Record<string, string>) => {
        set(state => ({ agents: state.agents.map(a => a.id === id ? { ...a, contextsByTool: { ...(a.contextsByTool || {}), ...contexts } } : a) }));
      },
      setAgentSystemPrompt: (id: string, systemPrompt: string) => {
        set(state => ({ agents: state.agents.map(a => a.id === id ? { ...a, systemPrompt } : a) }));
      }
    }),
    {
      name: 'agents-store',
      onRehydrateStorage: () => (state) => {
        if (state) {
          let executiveAgent: Agent | undefined;
          
          if (state.agents.length === 0) {
            // If no agents exist, add the default Executive Assistant
            executiveAgent = createExecutiveAssistantAgent();
            state.agents = [executiveAgent];
            state.currentAgentId = executiveAgent.id;
          } else if (!state.agents.find(a => a.id === 'executive-assistant-default')) {
            // If Executive Assistant doesn't exist, add it
            executiveAgent = createExecutiveAssistantAgent();
            state.agents = [executiveAgent, ...state.agents];
            // Set as current if no current agent is selected
            if (!state.currentAgentId) {
              state.currentAgentId = executiveAgent.id;
            }
          }
          
          // Sync Executive Assistant with MCP server if it was created/updated
          if (executiveAgent) {
            // Delay to ensure MCP server is ready
            setTimeout(() => syncExecutiveAssistantWithMCP(executiveAgent!), 1000);
          }
        }
      }
    }
  )
);
