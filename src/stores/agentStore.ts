import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { ToolName } from '../../shared/types/agent-types';

// Default contexts for each tool
export const DEFAULT_TOOL_CONTEXTS: Partial<Record<ToolName, string>> = {
  // Google Workspace tools
  google_calendar_list: 'Schedule meetings and manage calendar events',
  google_drive_list: 'Organize and locate important documents',
  google_gmail_list: 'Help with professional email management and reading',
  google_gmail_send: 'Send professional emails and manage communication',
  google_find_contact: 'Find and manage contacts in Google Workspace',
  // Microsoft 365 tools
  microsoft_calendar_list: 'Schedule meetings and manage calendar events in Microsoft 365',
  microsoft_drive_list: 'Organize and locate important documents in OneDrive/SharePoint',
  microsoft_mail_list: 'Help with professional email management and reading in Outlook',
};

// Helper function to get tool context with fallback to default
export const getToolContext = (
  toolName: ToolName,
  agentContexts?: Partial<Record<string, string>>
): string => {
  return agentContexts?.[toolName] || DEFAULT_TOOL_CONTEXTS[toolName] || `Use the ${toolName} tool`;
};

export interface Agent {
  id: string;
  name: string;
  description?: string;
  toolIds: ToolName[];
  contextsByTool?: Partial<Record<ToolName, string>>;
  systemPrompt?: string;
  model?: string; // Add model configuration for the agent
  autoExecuteTools?: Partial<Record<ToolName, boolean>>; // Track which tools can be auto-executed
}

interface AgentState {
  agents: Agent[];
  currentAgentId: string | null;
  createAgent: (name?: string) => Agent;
  deleteAgent: (id: string) => void;
  renameAgent: (id: string, name: string) => void;
  setCurrentAgent: (id: string | null) => void;
  setAgentTools: (id: string, toolIds: ToolName[]) => void;
  setAgentContexts: (id: string, contexts: Partial<Record<ToolName, string>>) => void;
  setAgentSystemPrompt: (id: string, systemPrompt: string) => void;
  setAgentDescription: (id: string, description: string) => void;
  setAgentModel: (id: string, model: string) => void;
  setAgentAutoExecuteTools: (
    id: string,
    autoExecuteTools: Partial<Record<ToolName, boolean>>
  ) => void;
}

// Create the default Executive Assistant agent (frontend-only, backend manages tools/contexts/auto-execute)
const createExecutiveAssistantAgent = (): Agent => {
  const id = 'executive-assistant-default';
  return {
    id,
    name: 'Executive Assistant',
    description:
      'A professional assistant that helps manage your email, calendar, contacts, and documents with Google Workspace integration.',
    toolIds: [], // Backend manages the actual tool list
    systemPrompt: `You are a professional executive assistant with Google Workspace access. Help users efficiently manage email, calendar, contacts, and documents. You are talented at writing and organizing documents.`,
    model: 'qwen3:latest',
    contextsByTool: {} as Partial<Record<ToolName, string>>, // Backend manages contexts
    autoExecuteTools: {} as Partial<Record<ToolName, boolean>>, // Backend manages auto-execute settings
  };
};

export const useAgentStore = create<AgentState>()(
  persist(
    (set, get) => ({
      agents: [], // Will be initialized by the onRehydrateStorage callback
      currentAgentId: null, // Will be set by the onRehydrateStorage callback
      createAgent: (name?: string) => {
        const id =
          typeof crypto !== 'undefined' && (crypto as any).randomUUID
            ? (crypto as any).randomUUID()
            : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const agent: Agent = {
          id,
          name: name || 'New Agent',
          toolIds: [],
          contextsByTool: {} as Partial<Record<ToolName, string>>,
          autoExecuteTools: {} as Partial<Record<ToolName, boolean>>,
        };
        set(state => ({ agents: [agent, ...state.agents], currentAgentId: id }));
        return agent;
      },
      deleteAgent: (id: string) => {
        set(state => ({
          agents: state.agents.filter(a => a.id !== id),
          currentAgentId: state.currentAgentId === id ? null : state.currentAgentId,
        }));
      },
      renameAgent: (id: string, name: string) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, name } : a)) }));
      },
      setCurrentAgent: (id: string | null) => set({ currentAgentId: id }),
      setAgentTools: (id: string, toolIds: ToolName[]) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, toolIds } : a)) }));
      },
      setAgentContexts: (id: string, contexts: Partial<Record<ToolName, string>>) => {
        set(state => ({
          agents: state.agents.map(a =>
            a.id === id ? { ...a, contextsByTool: { ...(a.contextsByTool || {}), ...contexts } } : a
          ),
        }));
      },
      setAgentSystemPrompt: (id: string, systemPrompt: string) => {
        set(state => ({
          agents: state.agents.map(a => (a.id === id ? { ...a, systemPrompt } : a)),
        }));
      },
      setAgentDescription: (id: string, description: string) => {
        set(state => ({
          agents: state.agents.map(a => (a.id === id ? { ...a, description } : a)),
        }));
      },
      setAgentModel: (id: string, model: string) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, model } : a)) }));
      },
      setAgentAutoExecuteTools: (
        id: string,
        autoExecuteTools: Partial<Record<ToolName, boolean>>
      ) => {
        set(state => ({
          agents: state.agents.map(a => (a.id === id ? { ...a, autoExecuteTools } : a)),
        }));
      },
    }),
    {
      name: 'agents-store',
      onRehydrateStorage: () => state => {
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
        }
      },
    }
  )
);
