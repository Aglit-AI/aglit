import { create } from 'zustand';
import { persist } from 'zustand/middleware';
// DEPRECATED: toolsInvocationService is deprecated, use ActionExecutionProvider context instead

// Strongly typed tool names - add new tools here as they're registered
export type ToolName = 
  // Google Workspace tools
  | 'google_calendar_list'
  | 'google_drive_list' 
  | 'google_gmail_list'
  | 'google_gmail_send'
  | 'google_find_contact'
  // Microsoft 365 tools
  | 'microsoft_calendar_list'
  | 'microsoft_drive_list'
  | 'microsoft_mail_list';

// Default contexts for each tool
export const DEFAULT_TOOL_CONTEXTS: Record<ToolName, string> = {
  // Google Workspace tools
  'google_calendar_list': 'Schedule meetings and manage calendar events',
  'google_drive_list': 'Organize and locate important documents',
  'google_gmail_list': 'Help with professional email management and reading',
  'google_gmail_send': 'Send professional emails and manage communication',
  'google_find_contact': 'Find and manage contacts in Google Workspace',
  // Microsoft 365 tools
  'microsoft_calendar_list': 'Schedule meetings and manage calendar events in Microsoft 365',
  'microsoft_drive_list': 'Organize and locate important documents in OneDrive/SharePoint',
  'microsoft_mail_list': 'Help with professional email management and reading in Outlook'
};

// Helper function to get tool context with fallback to default
export const getToolContext = (toolName: ToolName, agentContexts?: Record<string, string>): string => {
  return agentContexts?.[toolName] || DEFAULT_TOOL_CONTEXTS[toolName] || `Use the ${toolName} tool`;
};

export interface Agent {
  id: string;
  name: string;
  toolNames: string[];
  contextsByTool?: Record<string, string>;
  systemPrompt?: string;
  model?: string; // Add model configuration for the agent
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
  setAgentModel: (id: string, model: string) => void;
}

// Create the default Executive Assistant agent
const createExecutiveAssistantAgent = (): Agent => {
  const id = 'executive-assistant-default';
  return {
    id,
    name: 'Executive Assistant',
    toolNames: [
      'google_calendar_list',
      'google_drive_list', 
      'google_gmail_list',
      'google_gmail_send',
      'google_find_contact'
    ],
    systemPrompt: `You are a professional executive assistant with Google Workspace access. Help users efficiently manage email, calendar, contacts, and documents.`,
    model: 'qwen3:latest', // Set default model for Executive Assistant
    contextsByTool: {} // Use defaults instead of hardcoded contexts
  };
};

// Sync Executive Assistant with MCP server
const syncExecutiveAssistantWithMCP = async (agent: Agent) => {
  try {
    // DEPRECATED: toolsInvocationService is deprecated, use ActionExecutionProvider context instead
    console.warn('Executive Assistant sync is deprecated in this store, use ActionExecutionProvider context instead');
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
      },
      setAgentModel: (id: string, model: string) => {
        set(state => ({ agents: state.agents.map(a => a.id === id ? { ...a, model } : a) }));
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
