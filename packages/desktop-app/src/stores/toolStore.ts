import { create } from 'zustand';


import { useChatStateStore } from './chatStateStore';
// DEPRECATED: This store is deprecated. Use ActionExecutionProvider context instead.
// Tool execution functionality has been moved to hooks in components.

export interface ProposedAction {
  id: string;
  tool: string;
  arguments?: Record<string, unknown>;
  description?: string;
  status?: 'pending' | 'approved' | 'rejected' | 'executing' | 'completed' | 'failed';
}

// Define ApprovedAction interface locally since it's only used in this deprecated store
export interface ApprovedAction extends ProposedAction {
  status: 'executing' | 'completed' | 'failed';
  startTime: Date;
  endTime?: Date;
  result?: any;
  error?: string;
}

interface ToolState {
  // DEPRECATED: Use ActionExecutionProvider context instead
  // Action proposal state
  proposedActions: { [chatId: string]: ProposedAction[] };
  sessionApprovals: { [tool: string]: boolean }; // Tools approved for the entire session
  executingActions: { [chatId: string]: ApprovedAction[] };
  actionHistory: {
    [actionId: string]: 'approved' | 'rejected' | 'pending' | 'executing' | 'completed' | 'failed';
  }; // Track approval/rejection history

  // Actions
  proposeActions: (chatId: string, actions: ProposedAction[]) => void;
  approveAction: (
    chatId: string,
    actionId: string,
    approvalType: 'once' | 'session'
  ) => Promise<void>;
  rejectAction: (chatId: string, actionId: string, feedback?: string) => void;
  clearProposedActions: (chatId: string) => void;
  getActionStatus: (
    actionId: string
  ) => 'approved' | 'rejected' | 'pending' | 'executing' | 'completed' | 'failed';
  setActionStatus: (
    actionId: string,
    status: 'approved' | 'rejected' | 'pending' | 'executing' | 'completed' | 'failed'
  ) => void;
}

// Helper function to get provider ID for a tool
const getProviderIdForTool = (toolName: string): string => {
  const t = toolName.toLowerCase();
  if (
    t.startsWith('outlook_') ||
    t.includes('outlook') ||
    t.startsWith('onedrive_') ||
    t.includes('onedrive') ||
    t.includes('microsoft')
  ) {
    return 'microsoft';
  }
  if (
    t.startsWith('gmail_') ||
    t.includes('gmail') ||
    t.startsWith('calendar_') ||
    (t.includes('calendar') && !t.includes('outlook')) ||
    t.startsWith('drive_') ||
    t.includes('drive') ||
    t.includes('google') ||
    t.startsWith('contacts_') ||
    t === 'find_contact'
  ) {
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
        [chatId]: [...(state.proposedActions[chatId] || []), ...actions],
      },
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
          [action.tool]: true,
        },
      }));
    }

    // Move to executing state
    const executingAction: ApprovedAction = {
      ...action,
      status: 'executing',
      startTime: new Date(),
    };

    set(state => ({
      executingActions: {
        ...state.executingActions,
        [chatId]: [...(state.executingActions[chatId] || []), executingAction],
      },
      proposedActions: {
        ...state.proposedActions,
        [chatId]: state.proposedActions[chatId]?.filter(a => a.id !== actionId) || [],
      },
      actionHistory: {
        ...state.actionHistory,
        [actionId]: 'approved',
      },
    }));

    // Execute the action
    try {
      set(state => ({
        actionHistory: {
          ...state.actionHistory,
          [actionId]: 'executing',
        },
      }));

      // Tool execution has been moved to hooks in components - this store only tracks action states now
      console.warn(
        'Tool execution through toolStore.approveAction is deprecated. Use ActionExecutionProvider context instead.'
      );
      const result = {
        message:
          'This action was processed by the deprecated store. Please use the new hook-based system.',
      };

      console.log('🔍 Tool execution result:', result);

      // DISABLED: Don't send completion messages that interfere with OAuth flow
      // const { sendMessage } = useMessageStore.getState();
      // const resultMessage = `Tool ${action.tool} completed successfully. Result: ${JSON.stringify(result)}`;
      // await sendMessage(resultMessage, chatId, undefined);

      // Mark as completed
      set(state => ({
        actionHistory: {
          ...state.actionHistory,
          [actionId]: 'completed',
        },
      }));

      // Clean up execution state immediately after completion
      set(state => ({
        executingActions: {
          ...state.executingActions,
          [chatId]: state.executingActions[chatId]?.filter(a => a.id !== actionId) || [],
        },
      }));
    } catch (error: any) {
      console.error('🔍 Tool execution failed:', error);

      // Handle OAuth errors
      if (
        error.message?.includes('SCOPE_REQUIRED') ||
        error.message?.includes('Authentication required') ||
        error.message?.includes('Please connect your account first')
      ) {
        const provider = getProviderIdForTool(action.tool);
        if (provider !== 'unknown') {
          try {
            // Mark as pending auth
            set(state => ({
              actionHistory: {
                ...state.actionHistory,
                [actionId]: 'pending',
              },
            }));

            // DISABLED: Don't send OAuth messages that interfere with ActionExecutionProvider
            // const { sendMessage } = useMessageStore.getState();
            // await sendMessage(`🔐 Authentication required for ${provider}. Opening browser for authorization...`, chatId, undefined);

            // Trigger OAuth flow
            // OAuth flow has been moved to hooks in components
            console.warn(
              'OAuth flow through toolStore is deprecated. Use ActionExecutionProvider context instead.'
            );

            // Retry immediately after OAuth trigger (no artificial delay needed)
            (async () => {
              try {
                console.log('🔄 Retrying action after OAuth...');
                set(state => ({
                  actionHistory: {
                    ...state.actionHistory,
                    [actionId]: 'executing',
                  },
                }));

                // Tool execution has been moved to hooks in components
                console.warn(
                  'Tool retry execution through toolStore is deprecated. Use ActionExecutionProvider context instead.'
                );
                const retryResult = {
                  message:
                    'This retry was processed by the deprecated store. Please use the new hook-based system.',
                };

                // DISABLED: Don't send completion messages that interfere with OAuth flow
                // const { sendMessage } = useMessageStore.getState();
                // await sendMessage(`✅ ${action.tool} completed successfully: ${retryResult.message || 'Done'}`, chatId, undefined);

                // Mark as completed
                set(state => ({
                  actionHistory: {
                    ...state.actionHistory,
                    [actionId]: 'completed',
                  },
                }));
              } catch (retryError: any) {
                console.error('🔄 Retry after OAuth failed:', retryError);
                // DISABLED: Don't send error messages that interfere with ActionExecutionProvider
                // const { sendMessage } = useMessageStore.getState();
                // await sendMessage(`❌ The ${action.tool} action failed after authentication: ${retryError.message}`, chatId, undefined);
                set(state => ({
                  actionHistory: {
                    ...state.actionHistory,
                    [actionId]: 'failed',
                  },
                }));
              }
            })(); // Execute immediately

            return; // Don't continue with error handling
          } catch (oauthError) {
            console.error('OAuth flow failed:', oauthError);
          }
        }
      }

      // Add error to chat
      // DISABLED: Don't send error messages that interfere with ActionExecutionProvider
      // const { sendMessage } = useMessageStore.getState();
      // const errorMessage = `The ${action.tool} action failed: ${error.message}`;
      // await sendMessage(errorMessage, chatId, undefined);

      // Mark as failed
      set(state => ({
        actionHistory: {
          ...state.actionHistory,
          [actionId]: 'failed',
        },
      }));

      // Clean up execution state immediately after completion
      set(state => ({
        executingActions: {
          ...state.executingActions,
          [chatId]: state.executingActions[chatId]?.filter(a => a.id !== actionId) || [],
        },
      }));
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
        [chatId]: state.proposedActions[chatId]?.filter(a => a.id !== actionId) || [],
      },
      actionHistory: {
        ...state.actionHistory,
        [actionId]: 'rejected',
      },
    }));

    // Add rejection feedback to chat if provided
    if (feedback) {
      // DISABLED: Don't send rejection messages that interfere with ActionExecutionProvider
      // const { sendMessage } = useMessageStore.getState();
      // sendMessage(`Action rejected: ${feedback}`, chatId, undefined);
    }
  },

  clearProposedActions: (chatId: string) => {
    set(state => ({
      proposedActions: {
        ...state.proposedActions,
        [chatId]: [],
      },
    }));
  },

  getActionStatus: (actionId: string) => {
    return get().actionHistory[actionId] || 'pending';
  },

  setActionStatus: (
    actionId: string,
    status: 'approved' | 'rejected' | 'pending' | 'executing' | 'completed' | 'failed'
  ) => {
    set(state => ({
      actionHistory: {
        ...state.actionHistory,
        [actionId]: status,
      },
    }));
  },
}));
