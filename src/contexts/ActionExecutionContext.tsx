import React, { ReactNode, createContext, useCallback, useContext, useState } from 'react';

import { ActionExecutionData } from '../components/chat/ActionExecution';
import { useOAuth, useToolExecution } from '../hooks/useTools';
import { useChatStateStore } from '../stores/chatStateStore';
import { useMessageStore } from '../stores/messageStore';

interface ActionExecutionContextType {
  executeAction: (
    action: ActionExecutionData,
    chatId: string,
    userId?: string,
    agentId?: string
  ) => Promise<any>;
  approveAction: (actionId: string, chatId: string) => void;
  rejectAction: (actionId: string, chatId: string, reason?: string) => void;
  getActionStatus: (
    actionId: string,
    chatId: string
  ) => 'pending' | 'approved' | 'rejected' | 'executing' | 'completed' | 'failed';
  getActionResult: (actionId: string, chatId: string) => any;
  getActionError: (actionId: string, chatId: string) => string | undefined;
  isExecuting: boolean;
}

const ActionExecutionContext = createContext<ActionExecutionContextType | undefined>(undefined);

interface ActionExecutionProviderProps {
  children: ReactNode;
}

export function ActionExecutionProvider({ children }: ActionExecutionProviderProps) {
  const { executeTool } = useToolExecution();
  const { startAuth, waitForAuth } = useOAuth();
  const { sendMessage } = useMessageStore();

  // Helper function to find and update an action in messages
  const updateActionInMessages = useCallback(
    (chatId: string, actionId: string, updates: Partial<ActionExecutionData>) => {
      const chatState = useChatStateStore.getState();
      const chat = chatState.chats.find(c => c.id === chatId);
      if (!chat) return;

      const updatedMessages = chat.messages.map(message => {
        if (message.proposedActions) {
          const updatedActions = message.proposedActions.map(action =>
            action.id === actionId ? { ...action, ...updates } : action
          );
          return { ...message, proposedActions: updatedActions };
        }
        return message;
      });

      chatState.updateChat(chatId, {
        messages: updatedMessages,
        updatedAt: new Date(),
      });
    },
    []
  );

  // Helper function to find an action in messages
  const findActionInMessages = useCallback(
    (chatId: string, actionId: string): ActionExecutionData | null => {
      const chatState = useChatStateStore.getState();
      const chat = chatState.chats.find(c => c.id === chatId);
      if (!chat) return null;

      for (const message of chat.messages) {
        if (message.proposedActions) {
          const action = message.proposedActions.find(a => a.id === actionId);
          if (action) return action;
        }
      }
      return null;
    },
    []
  );

  const executeAction = useCallback(
    async (
      action: ActionExecutionData,
      chatId: string,
      userId: string = 'default-user',
      agentId?: string
    ) => {
      const executionId = `${action.id}-${Date.now()}`;
      console.log(
        `🔐 [OAUTH-DEBUG] ═══ STARTING EXECUTION ${executionId} for action ${action.id} ═══`
      );
      const actionId = action.id;

      // Check if this action is already executing
      const currentStatus = getActionStatus(actionId, chatId);
      if (currentStatus === 'executing') {
        console.log(
          `🔐 [OAUTH-DEBUG] ⚠️ Action ${actionId} is already executing, skipping duplicate execution`
        );
        return;
      }

      if (currentStatus === 'completed') {
        console.log(
          `🔐 [OAUTH-DEBUG] ⚠️ Action ${actionId} is already completed, skipping duplicate execution`
        );
        return;
      }

      console.log(
        `🔐 [OAUTH-DEBUG] Action ${actionId} current status: ${currentStatus} - proceeding with execution`
      );

      // Mark as approved and executing in the message
      updateActionInMessages(chatId, actionId, {
        approvalStatus: 'approved',
        executionStatus: 'executing',
      });

      const startTime = new Date();

      // Create initial tool execution data
      const toolExecution: ActionExecutionData = {
        id: actionId,
        name: action.tool,
        arguments: action.arguments,
        status: 'executing',
        startTime,
      };

      // Add tool execution to the message
      addToolExecutionToMessage(chatId, toolExecution);

      try {
        console.log(`🔧 Executing action ${actionId}:`, action);

        // Execute the tool using the hook-based approach
        console.log(`🔐 [OAUTH-DEBUG] About to execute tool ${action.tool} for action ${actionId}`);
        const result = await executeTool(
          action.tool,
          action.arguments,
          userId,
          agentId,
          getProviderForTool(action.tool)
        );
        console.log(
          `🔐 [OAUTH-DEBUG] Tool ${action.tool} completed successfully WITHOUT OAuth for action ${actionId}`
        );

        console.log(`✅ Action ${actionId} completed successfully:`, result);

        // Update tool execution with result
        const completedExecution: ActionExecutionData = {
          ...toolExecution,
          status: 'completed',
          result,
          endTime: new Date(),
        };
        updateToolExecutionInMessage(chatId, completedExecution);

        // Mark as completed in the message
        updateActionInMessages(chatId, actionId, {
          executionStatus: 'completed',
          executionResult: result,
        });

        // Show notification if this is a prompt_user tool requiring user input
        if (result && typeof result === 'object' && result.userPrompt === true) {
          try {
            if (window.electronAPI && 'showNotification' in window.electronAPI) {
              await (window.electronAPI as any).showNotification({
                title: 'Enterprise Desktop',
                body: result.question || 'User input required',
                silent: false,
              });
              console.log('🔔 Notification shown for user input request');
            }
          } catch (error) {
            console.error('Failed to show notification for user input:', error);
          }

          // Force show green bubble even for current chat when user input is required
          const { markChatWithNewMessage, updateChat } = useChatStateStore.getState();
          markChatWithNewMessage(chatId, true); // forceShow = true

          // Mark chat as needing user input for exclamation mark icon
          updateChat(chatId, { needsUserInput: true });
          console.log('🟢 Forced green bubble for prompt_user in chat:', chatId);
          console.log('❗ Marked chat as needing user input:', chatId);
        }

        // Check if this tool indicates the conversation should be complete
        const isConversationComplete =
          result && typeof result === 'object' && result.conversationComplete === true;

        console.log(`🔐 [CONVERSATION-DEBUG] Checking completion status for ${action.tool}:`);
        console.log(`🔐 [CONVERSATION-DEBUG] - Result type: ${typeof result}`);
        console.log(`🔐 [CONVERSATION-DEBUG] - Result is object: ${typeof result === 'object'}`);
        console.log(
          `🔐 [CONVERSATION-DEBUG] - Has conversationComplete: ${result && typeof result === 'object' && 'conversationComplete' in result}`
        );
        console.log(
          `🔐 [CONVERSATION-DEBUG] - conversationComplete value: ${result && typeof result === 'object' && result.conversationComplete}`
        );
        console.log(
          `🔐 [CONVERSATION-DEBUG] - Final isConversationComplete: ${isConversationComplete}`
        );

        if (isConversationComplete) {
          console.log(
            `🎯 [CONVERSATION-DEBUG] ✅ CONVERSATION COMPLETE! ${action.tool} marked conversation as finished`
          );
          console.log(
            `🎯 [CONVERSATION-DEBUG] ✅ NOT sending result to AI - conversation should stop here`
          );
          console.log(`✅ Final action ${actionId} completed - conversation finished`);

          // DO NOT send result to AI when conversation is complete
          return result;
        } else {
          // Send tool result to AI to continue conversation (hidden from user)
          console.log(
            `🔐 [OAUTH-DEBUG] NORMAL SUCCESS - About to send result to AI for action ${actionId}`
          );
          const toolResultMessage = formatToolResultForAI(action.tool, action.arguments, result);
          await sendMessage(toolResultMessage, chatId, undefined, true);
          console.log(`🔐 [OAUTH-DEBUG] NORMAL SUCCESS - Result sent to AI for action ${actionId}`);
        }

        return result;
      } catch (error: any) {
        console.log(
          `🔐 [OAUTH-DEBUG] Tool execution failed for action ${actionId}:`,
          error.message
        );
        console.error(`❌ Action ${actionId} failed:`, error);
        console.error('Error details:', {
          message: error.message,
          hasScopeError: !!error.scopeError,
          scopeError: error.scopeError,
          errorType: typeof error,
          errorKeys: Object.keys(error),
          errorStringified: JSON.stringify(error, null, 2),
        });

        // Check if this is an OAuth/scope error
        if (error.message === 'SCOPE_REQUIRED' && error.scopeError) {
          const { requiredScope, providerId, message } = error.scopeError;

          console.log(`🔐 [OAUTH-DEBUG] OAuth error detected for action ${actionId}`);
          console.log(`🔐 [OAUTH-DEBUG] Provider: ${providerId}, Message: ${message}`);

          // Mark as pending (not failed) for OAuth
          updateActionInMessages(chatId, actionId, {
            executionStatus: 'pending',
            executionError: message,
          });

          console.log(`🔐 [OAUTH-DEBUG] Action ${actionId} marked as pending for OAuth`);

          try {
            // Notify user about OAuth (this won't trigger AI continuation)
            await sendMessage(
              `🔐 ${message} Please complete authentication in your browser...`,
              chatId,
              undefined
            );
            console.log(`🔐 [OAUTH-DEBUG] User notification sent for action ${actionId}`);

            // Trigger OAuth flow
            console.log(`🔐 [OAUTH-DEBUG] Starting OAuth flow for ${providerId}`);
            const authUrl = await startAuth(providerId, userId);
            console.log(`🔐 [OAUTH-DEBUG] OAuth URL opened: ${authUrl}`);

            // Wait for OAuth to complete
            console.log(`🔐 [OAUTH-DEBUG] Waiting for OAuth completion...`);
            await waitForAuth(providerId, userId);
            console.log(
              `✅ [OAUTH-DEBUG] OAuth completed for ${providerId}, retrying original action`
            );

            // Now retry the original action with the new auth
            try {
              console.log(`🔐 [OAUTH-DEBUG] Retrying tool execution for action ${actionId}`);
              const result = await executeTool(
                action.tool,
                action.arguments,
                userId,
                'executive-assistant-default'
              );
              console.log(
                `✅ [OAUTH-DEBUG] Action ${actionId} completed successfully after OAuth:`,
                result
              );

              // Update tool execution with result
              const completedExecution: ActionExecutionData = {
                ...toolExecution,
                status: 'completed',
                result: result,
                endTime: new Date(),
              };
              updateToolExecutionInMessage(chatId, completedExecution);

              // Mark as completed
              updateActionInMessages(chatId, actionId, {
                executionStatus: 'completed',
                executionResult: result,
              });

              console.log(
                `🔐 [OAUTH-DEBUG] Action ${actionId} marked as completed, checking if conversation should continue`
              );

              // Check if this tool indicates the conversation should be complete (after OAuth retry)
              const isConversationCompleteAfterOAuth =
                result && typeof result === 'object' && result.conversationComplete === true;

              if (isConversationCompleteAfterOAuth) {
                console.log(
                  `🎯 [CONVERSATION-DEBUG] ✅ CONVERSATION COMPLETE after OAuth! ${action.tool} marked conversation as finished`
                );
                console.log(
                  `🎯 [CONVERSATION-DEBUG] ✅ NOT sending result to AI - conversation should stop here`
                );
                return result;
              } else {
                // Send tool result to AI to continue conversation (hidden from user)
                const toolResultMessage = formatToolResultForAI(
                  action.tool,
                  action.arguments,
                  result
                );
                await sendMessage(toolResultMessage, chatId, undefined, true);
                console.log(
                  `🔐 [OAUTH-DEBUG] Result sent to AI for action ${actionId} - AI can now continue`
                );
              }

              return result;
            } catch (retryError) {
              console.error(`❌ Action ${actionId} failed even after OAuth:`, retryError);

              // Update as failed
              const failedExecution: ActionExecutionData = {
                ...toolExecution,
                status: 'failed',
                error: `Failed after authentication: ${retryError.message}`,
                endTime: new Date(),
              };
              updateToolExecutionInMessage(chatId, failedExecution);

              updateActionInMessages(chatId, actionId, {
                executionStatus: 'failed',
                executionError: `Failed after authentication: ${retryError.message}`,
              });

              throw retryError;
            }
          } catch (authError) {
            console.error(`Failed to complete OAuth flow:`, authError);
            await sendMessage(
              `Failed to complete authentication: ${authError.message}`,
              chatId,
              undefined
            );
            throw authError;
          }
        } else {
          // Handle 404 errors for contact searches as "no results" rather than failure
          if (
            action.tool === 'google_find_contact' &&
            (error.message?.includes('404') || error.message?.includes('Not Found'))
          ) {
            console.log(
              `🔍 Contact search returned 404, treating as "no results" for ${action.tool}`
            );

            // Update tool execution as completed with no results
            const completedExecution: ActionExecutionData = {
              ...toolExecution,
              status: 'completed',
              result: {
                count: 0,
                results: [],
                query: action.arguments.query,
                message: 'No contacts found',
              },
              endTime: new Date(),
            };
            updateToolExecutionInMessage(chatId, completedExecution);

            // Mark as completed, not failed
            updateActionInMessages(chatId, actionId, {
              executionStatus: 'completed',
              executionResult: completedExecution.result,
            });

            // Send "no results" message to AI (hidden from user)
            const noResultsMessage = formatToolResultForAI(
              action.tool,
              action.arguments,
              completedExecution.result
            );
            await sendMessage(noResultsMessage, chatId, undefined, true);

            return; // Don't throw error
          }

          // Don't send error to AI or mark as failed if this is an OAuth error that will be handled
          if (error.message === 'SCOPE_REQUIRED' && error.scopeError) {
            // OAuth error will be handled above - don't send error message to AI yet
            throw error;
          }

          // Update tool execution with error (for non-OAuth errors)
          const failedExecution: ActionExecutionData = {
            ...toolExecution,
            status: 'failed',
            error: error.message,
            endTime: new Date(),
          };
          updateToolExecutionInMessage(chatId, failedExecution);

          // Mark as failed
          updateActionInMessages(chatId, actionId, {
            executionStatus: 'failed',
            executionError: error.message,
          });

          // Send tool error result to AI to continue conversation even when failed (hidden from user)
          const errorResultMessage = formatToolErrorForAI(
            action.tool,
            action.arguments,
            error.message
          );
          await sendMessage(errorResultMessage, chatId, undefined, true);

          throw error;
        }
      }
    },
    [executeTool, sendMessage, updateActionInMessages, startAuth]
  );

  // Helper function to add tool execution to the latest message
  const addToolExecutionToMessage = useCallback(
    (chatId: string, execution: ActionExecutionData) => {
      const chatState = useChatStateStore.getState();
      const chat = chatState.chats.find(c => c.id === chatId);
      if (!chat || chat.messages.length === 0) return;

      const lastMessage = chat.messages[chat.messages.length - 1];
      if (lastMessage.role !== 'assistant') return;

      const updatedMessages = [...chat.messages];
      const updatedMessage = {
        ...lastMessage,
        toolExecutions: [...(lastMessage.toolExecutions || []), execution],
      };
      updatedMessages[updatedMessages.length - 1] = updatedMessage;

      chatState.updateChat(chatId, {
        messages: updatedMessages,
        updatedAt: new Date(),
      });
    },
    []
  );

  // Helper function to update tool execution in the latest message
  const updateToolExecutionInMessage = useCallback(
    (chatId: string, execution: ActionExecutionData) => {
      const chatState = useChatStateStore.getState();
      const chat = chatState.chats.find(c => c.id === chatId);
      if (!chat || chat.messages.length === 0) return;

      const lastMessage = chat.messages[chat.messages.length - 1];
      if (lastMessage.role !== 'assistant' || !lastMessage.toolExecutions) return;

      const updatedMessages = [...chat.messages];
      const updatedExecutions = lastMessage.toolExecutions.map(exec =>
        exec.id === execution.id ? execution : exec
      );
      const updatedMessage = {
        ...lastMessage,
        toolExecutions: updatedExecutions,
      };
      updatedMessages[updatedMessages.length - 1] = updatedMessage;

      chatState.updateChat(chatId, {
        messages: updatedMessages,
        updatedAt: new Date(),
      });
    },
    []
  );

  const approveAction = useCallback(
    (actionId: string, chatId: string) => {
      updateActionInMessages(chatId, actionId, {
        approvalStatus: 'approved',
      });
    },
    [updateActionInMessages]
  );

  const rejectAction = useCallback(
    (actionId: string, chatId: string, reason?: string) => {
      updateActionInMessages(chatId, actionId, {
        approvalStatus: 'rejected',
        rejectionReason: reason,
      });
    },
    [updateActionInMessages]
  );

  const getActionStatus = useCallback(
    (actionId: string, chatId: string) => {
      const action = findActionInMessages(chatId, actionId);
      if (!action) return 'pending';

      if (action.executionStatus === 'executing') return 'executing';
      if (action.executionStatus === 'completed') return 'completed';
      if (action.executionStatus === 'failed') return 'failed';
      if (action.approvalStatus === 'approved') return 'approved';
      if (action.approvalStatus === 'rejected') return 'rejected';
      return 'pending';
    },
    [findActionInMessages]
  );

  const getActionResult = useCallback(
    (actionId: string, chatId: string) => {
      const action = findActionInMessages(chatId, actionId);
      return action?.executionResult;
    },
    [findActionInMessages]
  );

  const getActionError = useCallback(
    (actionId: string, chatId: string) => {
      const action = findActionInMessages(chatId, actionId);
      return action?.executionError;
    },
    [findActionInMessages]
  );

  // Check if any actions are currently executing across all chats
  const isExecuting = useChatStateStore(state =>
    state.chats.some(chat =>
      chat.messages.some(message =>
        message.proposedActions?.some(action => action.executionStatus === 'executing')
      )
    )
  );

  const contextValue: ActionExecutionContextType = {
    executeAction,
    approveAction,
    rejectAction,
    getActionStatus,
    getActionResult,
    getActionError,
    isExecuting,
  };

  return (
    <ActionExecutionContext.Provider value={contextValue}>
      {children}
    </ActionExecutionContext.Provider>
  );
}

export function useActionExecutionContext() {
  const context = useContext(ActionExecutionContext);
  if (!context) {
    throw new Error('useActionExecutionContext must be used within an ActionExecutionProvider');
  }
  return context;
}

// Helper function to determine provider for a tool
function getProviderForTool(toolName: string): string {
  const tool = toolName.toLowerCase();
  if (tool.startsWith('google_') || tool.includes('gmail') || tool.includes('google')) {
    return 'google';
  }
  if (tool.startsWith('microsoft_') || tool.includes('outlook') || tool.includes('microsoft')) {
    return 'microsoft';
  }
  return 'unknown';
}

// Helper function to format success messages
function formatToolErrorForAI(
  toolName: string,
  args: Record<string, any>,
  errorMessage: string
): string {
  // Handle OAuth/authentication errors specially
  if (errorMessage === 'SCOPE_REQUIRED' || errorMessage.includes('SCOPE_REQUIRED')) {
    return `Authentication required for ${toolName}:\n\nThe user needs to authenticate with their account to use this tool. An authentication window should have been opened automatically.\n\nPlease let the user know that they need to complete authentication in the browser window that just opened, then try their request again. If no window opened, there may be a popup blocker preventing it.`;
  }

  switch (toolName) {
    case 'google_find_contact':
      // Handle 404 as "no results found" rather than error
      if (errorMessage.includes('404') || errorMessage.includes('Not Found')) {
        return `Tool execution result for google_find_contact (query: "${args.query}"):\n\nNo contacts found matching "${args.query}". The search completed successfully but returned no results.\n\nPlease let the user know that no contacts were found and ask if they'd like to try a different search term or approach.`;
      }
      return `Tool execution result for google_find_contact (query: "${args.query}"):\n\nThe contact search failed with error: ${errorMessage}\n\nPlease let the user know that the contact search encountered an issue and suggest they try again later or use a different search approach.`;

    case 'google_gmail_send':
    case 'microsoft_mail_send':
      return `Tool execution result for ${toolName}:\n\nThe email sending failed with error: ${errorMessage}\n\nPlease inform the user that the email could not be sent and suggest they check their connection or try again.`;

    default:
      return `Tool execution result for ${toolName}:\n\nThe action failed with error: ${errorMessage}\n\nPlease let the user know about this issue and suggest next steps or alternatives.`;
  }
}

function formatToolResultForAI(toolName: string, args: Record<string, any>, result: any): string {
  switch (toolName) {
    case 'google_find_contact':
      if (result && result.results && result.results.length > 0) {
        const contacts = result.results
          .map((contact: any) => {
            const emails = contact.emails?.join(', ') || 'No email';
            const phones = contact.phones?.join(', ') || 'No phone';
            return `- ${contact.name}: ${emails}${phones !== 'No phone' ? ` | ${phones}` : ''}`;
          })
          .join('\n');
        return `Tool execution result for google_find_contact (query: "${args.query}"):\n\nFound ${result.results.length} contact(s):\n${contacts}\n\nPlease continue with the user's request using this information.`;
      } else {
        return `Tool execution result for google_find_contact (query: "${args.query}"):\n\nNo contacts found matching "${args.query}". Please let the user know that no contacts were found and ask if they'd like to try a different search term or approach.`;
      }

    case 'google_gmail_send':
    case 'microsoft_mail_send':
      return `Tool execution result for ${toolName}:\n\nEmail sent successfully. Please confirm to the user that their email has been sent.`;

    case 'google_calendar_list':
    case 'microsoft_calendar_list':
      if (result && Array.isArray(result)) {
        const events = result
          .slice(0, 5)
          .map((event: any) => {
            return `- ${event.summary || 'Untitled'}: ${event.start || 'No date'}`;
          })
          .join('\n');
        const moreText = result.length > 5 ? `\n... and ${result.length - 5} more events` : '';
        return `Tool execution result for ${toolName}:\n\nFound ${result.length} calendar event(s):\n${events}${moreText}\n\nPlease present this information to the user in a helpful way.`;
      }
      return `Tool execution result for ${toolName}:\n\nNo calendar events found. Please let the user know.`;

    default:
      return `Tool execution result for ${toolName}:\n\n${JSON.stringify(result, null, 2)}\n\nPlease continue with the user's request using this information.`;
  }
}

function formatSuccessMessage(toolName: string, result: any): string {
  switch (toolName) {
    case 'google_find_contact':
      if (result && result.results) {
        const count = result.results.length;
        return `✅ Found ${count} contact${count === 1 ? '' : 's'} matching "${result.query}"`;
      }
      return '✅ Contact search completed';

    case 'google_gmail_send':
    case 'microsoft_mail_send':
      return `✅ Email sent successfully`;

    case 'google_calendar_list':
    case 'microsoft_calendar_list':
      if (result && Array.isArray(result)) {
        return `✅ Retrieved ${result.length} calendar event${result.length === 1 ? '' : 's'}`;
      }
      return '✅ Calendar events retrieved';

    case 'google_drive_list':
    case 'microsoft_drive_list':
      if (result && Array.isArray(result)) {
        return `✅ Found ${result.length} file${result.length === 1 ? '' : 's'}`;
      }
      return '✅ File search completed';

    case 'google_gmail_list':
    case 'microsoft_mail_list':
      if (result && Array.isArray(result)) {
        return `✅ Retrieved ${result.length} email${result.length === 1 ? '' : 's'}`;
      }
      return '✅ Emails retrieved';

    default:
      return `✅ ${toolName} completed successfully`;
  }
}
