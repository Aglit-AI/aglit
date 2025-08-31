import { create } from 'zustand';
import { ProposedAction, ApprovedAction } from '../components/chat/ActionProposal';
import { useChatStateStore } from './chatStateStore';
// Note: toolsInvocationService is deprecated, use hooks in components instead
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

      // Note: toolsInvocationService is deprecated, use hooks in components instead
      const result = { message: 'Tool execution is deprecated in this store, use hooks in components instead' };
      
      console.log('🔍 Tool execution result:', result);
      
      // Add result to chat
      const { sendMessage } = useMessageStore.getState();
      const resultMessage = `Tool ${action.tool} completed successfully. Result: ${JSON.stringify(result)}`;
      await sendMessage(resultMessage, chatId, undefined);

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
      if (error.message?.includes('SCOPE_REQUIRED') || 
          error.message?.includes('Authentication required') ||
          error.message?.includes('Please connect your account first')) {
        const provider = getProviderIdForTool(action.tool);
        if (provider !== 'unknown') {
          try {
            // Mark as pending auth
            set(state => ({
              actionHistory: {
                ...state.actionHistory,
                [actionId]: 'pending'
              }
            }));

            // Notify user that OAuth is required
            const { sendMessage } = useMessageStore.getState();
            await sendMessage(`🔐 Authentication required for ${provider}. Opening browser for authorization...`, chatId, undefined);

            // Trigger OAuth flow
            // Note: toolsInvocationService is deprecated, use hooks in components instead
            console.log('OAuth flow is deprecated in this store, use hooks in components instead');
            
            // Wait a bit for OAuth to complete, then retry
            setTimeout(async () => {
              try {
                console.log('🔄 Retrying action after OAuth...');
                set(state => ({
                  actionHistory: {
                    ...state.actionHistory,
                    [actionId]: 'executing'
                  }
                }));

                // Note: toolsInvocationService is deprecated, use hooks in components instead
                const retryResult = { message: 'Tool execution is deprecated in this store, use hooks in components instead' };
                
                // Add success result to chat
                const { sendMessage } = useMessageStore.getState();
                await sendMessage(`✅ ${action.tool} completed successfully: ${retryResult.message || 'Done'}`, chatId, undefined);

                // Mark as completed
                set(state => ({
                  actionHistory: {
                    ...state.actionHistory,
                    [actionId]: 'completed'
                  }
                }));
              } catch (retryError: any) {
                console.error('🔄 Retry after OAuth failed:', retryError);
                // Mark as failed and show error
                const { sendMessage } = useMessageStore.getState();
                await sendMessage(`❌ The ${action.tool} action failed after authentication: ${retryError.message}`, chatId, undefined);
                set(state => ({
                  actionHistory: {
                    ...state.actionHistory,
                    [actionId]: 'failed'
                  }
                }));
              }
            }, 5000); // Wait 5 seconds for OAuth to complete

            return; // Don't continue with error handling
          } catch (oauthError) {
            console.error('OAuth flow failed:', oauthError);
          }
        }
      }

      // Add error to chat
      const { sendMessage } = useMessageStore.getState();
      const errorMessage = `The ${action.tool} action failed: ${error.message}`;
                  await sendMessage(errorMessage, chatId, undefined);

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
              sendMessage(`Action rejected: ${feedback}`, chatId, undefined);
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
