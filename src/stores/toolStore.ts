import { create } from 'zustand';
import { ProposedAction, ApprovedAction } from '../components/ActionProposal';
import { useChatStateStore } from './chatStateStore';
import { mcpIntegrationService } from '../services/mcpIntegrationService';
import { useMessageStore } from './messageStore';

interface ToolState {
  // Action proposal state
  proposedActions: { [chatId: string]: ProposedAction[] };
  sessionApprovals: { [tool: string]: boolean }; // Tools approved for the entire session
  executingActions: { [chatId: string]: ApprovedAction[] };
  actionHistory: { [actionId: string]: 'approved' | 'rejected' | 'pending' | 'executing' | 'completed' | 'failed' }; // Track approval/rejection history
  
  // Actions
  proposeActions: (chatId: string, actions: ProposedAction[]) => void;
  approveAction: (chatId: string, actionId: string, approvalType: 'once' | 'session') => Promise<void>;
  rejectAction: (chatId: string, actionId: string, feedback?: string) => void;
  clearProposedActions: (chatId: string) => void;
  getActionStatus: (actionId: string) => 'approved' | 'rejected' | 'pending' | 'executing' | 'completed' | 'failed';
  setActionStatus: (actionId: string, status: 'approved' | 'rejected' | 'pending' | 'executing' | 'completed' | 'failed') => void;
}

// Helper function to get provider ID for a tool
const getProviderIdForTool = (toolName: string): string => {
  const t = toolName.toLowerCase();
  if (t.startsWith('outlook_') || t.includes('outlook') || t.startsWith('onedrive_') || t.includes('onedrive') || t.includes('microsoft')) {
    return 'microsoft';
  }
  if (t.startsWith('gmail_') || t.includes('gmail') || t.startsWith('calendar_') || (t.includes('calendar') && !t.includes('outlook')) || t.startsWith('drive_') || t.includes('drive') || t.includes('google') || t.startsWith('contacts_') || t === 'find_contact') {
    return 'google';
  }
  return 'unknown';
};

export const useToolStore = create<ToolState>((set, get) => ({
  // State
  proposedActions: {},
  sessionApprovals: {},
  executingActions: {},
  actionHistory: {},
  
  // Actions
  proposeActions: (chatId: string, actions: ProposedAction[]) => {
    console.log('🔍 Proposing actions for chat:', chatId, actions);
    set(state => ({
      proposedActions: {
        ...state.proposedActions,
        [chatId]: [...(state.proposedActions[chatId] || []), ...actions]
      }
    }));
  },

  approveAction: async (chatId: string, actionId: string, approvalType: 'once' | 'session') => {
    console.log('🔍 Approving action:', actionId, 'for chat:', chatId, 'type:', approvalType);
    
    const { proposedActions, executingActions } = get();
    const actions = proposedActions[chatId] || [];
    const action = actions.find(a => a.id === actionId);
    
    if (!action) {
      console.error('Action not found:', actionId);
      return;
    }

    // Set approval type
    if (approvalType === 'session') {
      set(state => ({
        sessionApprovals: {
          ...state.sessionApprovals,
          [action.tool]: true
        }
      }));
    }

    // Move to executing state
    const executingAction: ApprovedAction = {
      ...action,
      status: 'executing',
      startTime: new Date()
    };

    set(state => ({
      executingActions: {
        ...state.executingActions,
        [chatId]: [...(state.executingActions[chatId] || []), executingAction]
      },
      proposedActions: {
        ...state.proposedActions,
        [chatId]: state.proposedActions[chatId]?.filter(a => a.id !== actionId) || []
      },
      actionHistory: {
        ...state.actionHistory,
        [actionId]: 'approved'
      }
    }));

    // Execute the action
    try {
      set(state => ({
        actionHistory: {
          ...state.actionHistory,
          [actionId]: 'executing'
        }
      }));

      const result = await mcpIntegrationService.executeTool(action.tool, action.arguments, 'default-user');
      
      console.log('🔍 Tool execution result:', result);
      
      // Add result to chat
      const { sendMessage } = useMessageStore.getState();
      const resultMessage = `Tool ${action.tool} completed successfully. Result: ${JSON.stringify(result)}`;
      await sendMessage(resultMessage, chatId);

      // Mark as completed
      set(state => ({
        actionHistory: {
          ...state.actionHistory,
          [actionId]: 'completed'
        }
      }));

      // Clean up after a delay
      setTimeout(() => {
        set(state => ({
          executingActions: {
            ...state.executingActions,
            [chatId]: state.executingActions[chatId]?.filter(a => a.id !== actionId) || []
          }
        }));
      }, 3000);

    } catch (error: any) {
      console.error('🔍 Tool execution failed:', error);
      
      // Handle OAuth errors
      if (error.message?.includes('SCOPE_REQUIRED') || error.message?.includes('Authentication required')) {
        const provider = getProviderIdForTool(action.tool);
        if (provider !== 'unknown') {
          try {
            // Trigger OAuth flow
            await mcpIntegrationService.startAuth(provider, 'default-user');
          } catch (oauthError) {
            console.error('OAuth flow failed:', oauthError);
          }
        }
      }

      // Add error to chat
      const { sendMessage } = useMessageStore.getState();
      const errorMessage = `The ${action.tool} action failed: ${error.message}`;
      await sendMessage(errorMessage, chatId);

      // Mark as failed
      set(state => ({
        actionHistory: {
          ...state.actionHistory,
          [actionId]: 'failed'
        }
      }));

      // Clean up after a delay
      setTimeout(() => {
        set(state => ({
          executingActions: {
            ...state.executingActions,
            [chatId]: state.executingActions[chatId]?.filter(a => a.id !== actionId) || []
          }
        }));
      }, 3000);
    }
  },

  rejectAction: (chatId: string, actionId: string, feedback?: string) => {
    console.log('🔍 Rejecting action:', actionId, 'for chat:', chatId, 'feedback:', feedback);
    
    const { proposedActions } = get();
    const actions = proposedActions[chatId] || [];
    const action = actions.find(a => a.id === actionId);
    
    if (!action) {
      console.error('Action not found:', actionId);
      return;
    }

    // Remove from proposed actions
    set(state => ({
      proposedActions: {
        ...state.proposedActions,
        [chatId]: state.proposedActions[chatId]?.filter(a => a.id !== actionId) || []
      },
      actionHistory: {
        ...state.actionHistory,
        [actionId]: 'rejected'
      }
    }));

    // Add rejection feedback to chat if provided
    if (feedback) {
      const { sendMessage } = useMessageStore.getState();
      sendMessage(`Action rejected: ${feedback}`, chatId);
    }
  },

  clearProposedActions: (chatId: string) => {
    set(state => ({
      proposedActions: {
        ...state.proposedActions,
        [chatId]: []
      }
    }));
  },

  getActionStatus: (actionId: string) => {
    return get().actionHistory[actionId] || 'pending';
  },

  setActionStatus: (actionId: string, status: 'approved' | 'rejected' | 'pending' | 'executing' | 'completed' | 'failed') => {
    set(state => ({
      actionHistory: {
        ...state.actionHistory,
        [actionId]: status
      }
    }));
  }
}));
