import React, { ReactNode, createContext, useCallback, useContext, useState } from 'react';

import { ToolExecutionData } from '../components/chat/ToolExecution';
import { useOAuth, useToolExecution } from '../hooks/useTools';
import { useChatStateStore } from '../stores/chatStateStore';
import { useMessageStore } from '../stores/messageStore';
import { StreamUtils } from '../stores/utils/streamUtils';

interface ToolExecutionContextType {
  updateToolInMessages: (
    chatId: string,
    toolId: string,
    updates: Partial<ToolExecutionData>
  ) => void;
  approveTool: (toolId: string, chatId: string) => void;
  rejectTool: (toolId: string, chatId: string, reason?: string) => void;
  getToolStatus: (
    toolId: string,
    chatId: string
  ) => 'pending' | 'approved' | 'rejected' | 'executing' | 'completed' | 'failed';
  getToolResult: (toolId: string, chatId: string) => any;
  getToolError: (toolId: string, chatId: string) => string | undefined;
  isExecuting: boolean;
}

const ToolExecutionContext = createContext<ToolExecutionContextType | undefined>(undefined);

interface ToolExecutionProviderProps {
  children: ReactNode;
}

// Helper function to trigger conversation continuation after all tools complete
const triggerContinuation = async (chatId: string, completedTools: any[]) => {
  const { sendMessage } = useMessageStore.getState();

  console.log(
    `🔍 [CONTINUATION-DEBUG] triggerContinuation called with ${completedTools.length} tools:`,
    completedTools.map(t => ({ id: t.id, tool: t.tool, status: t.status }))
  );

  // Check if this is a terminal event (tools awaiting approval/rejection or completed)
  const hasNotApproved = completedTools.some(
    tool => tool.approvalStatus === 'pending' || !!tool.approvalStatus
  );

  // Check if the last completed tool is terminal (conversation complete or prompt user)
  const lastCompletedTool =
    completedTools.length > 0 ? completedTools[completedTools.length - 1] : null;
  const hasTerminalTool =
    lastCompletedTool &&
    (lastCompletedTool.tool === 'conversation_complete' ||
      lastCompletedTool.tool === 'prompt_user' ||
      (lastCompletedTool.result &&
        (lastCompletedTool.result.conversationComplete || lastCompletedTool.result.userPrompt)));

  console.log(
    `🔍 [CONTINUATION-DEBUG] Terminal check - hasNotApproved: ${hasNotApproved}, hasTerminalTool: ${hasTerminalTool}, lastCompletedTool:`,
    lastCompletedTool?.tool
  );

  // Only send message if not terminal and not awaiting approval
  if (!hasNotApproved && !hasTerminalTool) {
    // Create combined message with all tool results and continuation prompt
    const allToolResults = completedTools
      .map(tool => {
        return formatToolResultForAI(tool.tool, tool.arguments, tool.result);
      })
      .join('\n\n');

    const combinedMessage = `${allToolResults}\n\nPlease continue with your response based on the tool execution results above.`;

    try {
      await sendMessage(combinedMessage, chatId, undefined, true);
    } catch (error) {
      console.error(`🔐 [CONTINUATION-DEBUG] *** FAILED TO SEND CONTINUATION MESSAGE ***:`, error);
    }
  } else {
    console.log(`🔍 [CONTINUATION-DEBUG] Skipping message send - terminal event detected`);
  }
};

// Helper function to format tool results for AI (duplicated from ChatMessage for now)
const formatToolResultForAI = (
  toolName: string,
  args: Record<string, any>,
  result: any
): string => {
  switch (toolName) {
    case 'google_drive_list':
      if (result && Array.isArray(result)) {
        const files = result
          .slice(0, 5)
          .map((file: any) => {
            const fileType = file.mimeType?.split('.').pop() || 'unknown type';
            const owner =
              file.owners && file.owners.length > 0
                ? ` - Owner: ${file.owners[0].displayName} (${file.owners[0].emailAddress})`
                : '';
            const driveLink = file.driveUrl ? ` - Link: ${file.driveUrl}` : '';
            return `- ${file.name || 'Untitled'} (${fileType})${owner}${driveLink}`;
          })
          .join('\n');
        const moreText = result.length > 5 ? `\n... and ${result.length - 5} more files` : '';
        return `Tool execution result for ${toolName}:\n\nFound ${result.length} file(s):\n${files}${moreText}\n\nPlease present this information to the user in a helpful way. Include the Google Drive links so users can directly access the files.`;
      }
      return `Tool execution result for ${toolName}:\n\nNo files found. Please let the user know.`;
    default:
      return `Tool execution result for ${toolName}:\n\nResult: ${JSON.stringify(result)}\n\nPlease continue with your response.`;
  }
};

export function ToolExecutionProvider({ children }: ToolExecutionProviderProps) {
  const { executeTool } = useToolExecution();
  const { startAuth, waitForAuth } = useOAuth();
  const { sendMessage } = useMessageStore();

  // Helper function to find and update a tool in messages
  const updateToolInMessages = useCallback(
    (chatId: string, toolId: string, updates: Partial<ToolExecutionData>) => {
      console.log(`🔍 [TOOL-DEBUG] Updating tool ${toolId} in chat ${chatId} with:`, updates);
      const chatState = useChatStateStore.getState();
      const chat = chatState.chats.find(c => c.id === chatId);
      if (!chat) return;

      let messageWithCompletedTools: any = null;

      const updatedMessages = chat.messages.map(message => {
        if (message.role === 'assistant') {
          // Parse actions from content dynamically and update them
          const rawContent = message.rawContent || message.content;
          const toolCalls = StreamUtils.parseToolCallsFromText(rawContent);
          const actions = StreamUtils.createActionProposals(toolCalls);
          const toolExists = actions.some(action => action.id === toolId);
          if (toolExists) {
            // For now, we'll store the updates in a separate field since we can't modify the parsed content
            console.log(
              `🔍 [TOOL-DEBUG] Storing updates for tool ${toolId} in message field _tool_${toolId}`
            );
            const updatedMessage = { ...message, [`_tool_${toolId}`]: updates };

            // Check if this message now has all tools completed
            if (updates.status === 'completed' || updates.status === 'failed') {
              // Get all tools in this message and check if all are now complete
              const allToolsInMessage = actions.map(action => {
                const storedUpdates = updatedMessage[`_tool_${action.id}`];
                const toolWithUpdates = storedUpdates ? { ...action, ...storedUpdates } : action;
                // Default status to 'pending' if not set
                return { ...toolWithUpdates, status: toolWithUpdates.status || 'pending' };
              });

              console.log(
                `🔍 [CONTINUATION-DEBUG] All tools in message:`,
                allToolsInMessage.map(t => ({ id: t.id, tool: t.tool, status: t.status }))
              );

              const allComplete = allToolsInMessage.every(
                tool => tool.status === 'completed' || tool.status === 'failed'
              );

              console.log(`🔍 [CONTINUATION-DEBUG] All complete? ${allComplete}`);

              if (allComplete) {
                console.log(
                  `🔍 [CONTINUATION-DEBUG] All tools completed in message, preparing for continuation`
                );
                messageWithCompletedTools = {
                  message: updatedMessage,
                  tools: allToolsInMessage.filter(tool => tool.status === 'completed'),
                };
              }
            }

            return updatedMessage;
          }
        }
        return message;
      });

      chatState.updateChat(chatId, {
        messages: updatedMessages,
        updatedAt: new Date(),
      });

      // After state update, trigger continuation if all tools are complete
      if (messageWithCompletedTools) {
        console.log(
          `🔍 [CONTINUATION-DEBUG] Triggering continuation for ${messageWithCompletedTools.tools.length} completed tools`
        );
        console.log(
          `🔍 [CONTINUATION-DEBUG] Tools to continue with:`,
          messageWithCompletedTools.tools.map(t => ({ id: t.id, tool: t.tool, status: t.status }))
        );

        // Only show green bubble if user action is needed (tools pending approval)
        const { currentChatId } = useChatStateStore.getState();
        const shouldShowBubble = chatId !== currentChatId;

        // Check if any tools are awaiting user approval
        const hasToolsAwaitingApproval = messageWithCompletedTools.tools.some(tool => {
          // A tool needs user input if it's pending approval or if it has been marked as needing approval
          return (
            tool.approvalStatus === 'pending' ||
            (tool.status === 'pending' && !tool.approvalStatus && tool.tool)
          );
        });

        if (shouldShowBubble && hasToolsAwaitingApproval) {
          useChatStateStore.getState().markChatWithNewMessage(chatId, false, true);
          console.log(
            '🟢 Tools awaiting approval - marked inactive chat for new message indicator:',
            chatId
          );

          // Show desktop notification since user action is needed
          try {
            if (window.electronAPI && 'showNotification' in window.electronAPI) {
              const chat = useChatStateStore.getState().chats.find(c => c.id === chatId);
              const chatTitle = chat?.title || 'Chat';

              (window.electronAPI as any)
                .showNotification({
                  title: `⚠️ Action Required - ${chatTitle}`,
                  body: 'Tools are awaiting your approval',
                  silent: false,
                })
                .then(() => {
                  console.log('🔔 Desktop notification shown for tools awaiting approval:', chatId);
                })
                .catch((error: any) => {
                  console.error('Failed to show notification for tools awaiting approval:', error);
                });
            }
          } catch (error) {
            console.error('Failed to show notification for tools awaiting approval:', error);
          }
        } else if (shouldShowBubble) {
          console.log(
            '🟢 Tools completed without approval needed - skipping new message indicator:',
            chatId
          );
        } else {
          console.log(
            '🟢 Tools completed - skipping new message indicator for active chat:',
            chatId
          );
        }

        // Use setTimeout to ensure state update is complete
        setTimeout(() => {
          triggerContinuation(chatId, messageWithCompletedTools.tools);
        }, 100);
      } else {
        console.log(
          `🔍 [CONTINUATION-DEBUG] No continuation needed - messageWithCompletedTools is null`
        );
        if (updates.status === 'completed' || updates.status === 'failed') {
          console.log(
            `🔍 [CONTINUATION-DEBUG] Tool ${toolId} completed but not all tools are done yet`
          );
        }
      }
    },
    []
  );

  // Helper function to find a tool in messages by parsing content dynamically
  const findToolInMessages = useCallback(
    (chatId: string, toolId: string): ToolExecutionData | null => {
      const chatState = useChatStateStore.getState();
      const chat = chatState.chats.find(c => c.id === chatId);
      if (!chat) return null;

      for (const message of chat.messages) {
        if (message.role === 'assistant') {
          const rawContent = message.rawContent || message.content;
          const toolCalls = StreamUtils.parseToolCallsFromText(rawContent);
          const tools = StreamUtils.createActionProposals(toolCalls);
          const tool = tools.find(a => a.id === toolId);
          if (tool) {
            // Apply any stored updates from the _tool_${toolId} field
            const updates = (message as any)[`_tool_${toolId}`];
            const finalTool = updates ? { ...tool, ...updates } : tool;
            console.log(`🔍 [TOOL-DEBUG] Found tool ${toolId}:`, {
              hasUpdates: !!updates,
              updates,
              finalTool: {
                id: finalTool.id,
                approvalStatus: finalTool.approvalStatus,
                status: finalTool.status,
                hasResult: !!finalTool.result,
                resultType: typeof finalTool.result,
                resultValue: finalTool.result,
              },
            });
            return finalTool;
          }
        }
      }

      return null;
    },
    []
  );

  // Simple tool management methods (execution is now handled directly in ChatMessage)

  const approveTool = useCallback(
    (toolId: string, chatId: string) => {
      updateToolInMessages(chatId, toolId, {
        approvalStatus: 'approved',
      });
    },
    [updateToolInMessages]
  );

  const rejectTool = useCallback(
    (toolId: string, chatId: string, reason?: string) => {
      updateToolInMessages(chatId, toolId, {
        approvalStatus: 'rejected',
        rejectionReason: reason,
      });
    },
    [updateToolInMessages]
  );

  const getToolStatus = useCallback(
    (toolId: string, chatId: string) => {
      const tool = findToolInMessages(chatId, toolId);
      if (!tool) return 'pending';

      if (tool.status === 'executing') return 'executing';
      if (tool.status === 'completed') return 'completed';
      if (tool.status === 'failed') return 'failed';
      if (tool.approvalStatus === 'approved') return 'approved';
      if (tool.approvalStatus === 'rejected') return 'rejected';
      return 'pending';
    },
    [findToolInMessages]
  );

  const getToolResult = useCallback(
    (toolId: string, chatId: string) => {
      const tool = findToolInMessages(chatId, toolId);
      return tool?.result;
    },
    [findToolInMessages]
  );

  const getToolError = useCallback(
    (toolId: string, chatId: string) => {
      const tool = findToolInMessages(chatId, toolId);
      return tool?.error;
    },
    [findToolInMessages]
  );

  // Check if any tools are currently executing (simplified check)
  const isExecuting = false; // TODO: Implement proper execution tracking if needed

  const contextValue: ToolExecutionContextType = {
    updateToolInMessages,
    approveTool,
    rejectTool,
    getToolStatus,
    getToolResult,
    getToolError,
    isExecuting,
  };

  return (
    <ToolExecutionContext.Provider value={contextValue}>{children}</ToolExecutionContext.Provider>
  );
}

export function useToolExecutionContext() {
  const context = useContext(ToolExecutionContext);
  if (!context) {
    throw new Error('useToolExecutionContext must be used within an ToolExecutionProvider');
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

function formatSuccessMessage(toolName: string, result: any): string {
  switch (toolName) {
    case 'google_find_contact':
      if (result && result.results) {
        const count = result.results.length;
        return `✅ Found ${count} contact${count === 1 ? '' : 's'} matching "${result.query}"`;
      }
      return '✅ Contact search completed';

    case 'google_gmail_send':
      return `✅ Email sent successfully`;

    case 'google_calendar_list':
      if (result && Array.isArray(result)) {
        return `✅ Retrieved ${result.length} calendar event${result.length === 1 ? '' : 's'}`;
      }
      return '✅ Calendar events retrieved';

    case 'google_drive_list':
      if (result && Array.isArray(result)) {
        return `✅ Found ${result.length} file${result.length === 1 ? '' : 's'}`;
      }
      return '✅ File search completed';

    case 'google_gmail_list':
      if (result && Array.isArray(result)) {
        return `✅ Retrieved ${result.length} email${result.length === 1 ? '' : 's'}`;
      }
      return '✅ Emails retrieved';

    default:
      return `✅ ${toolName} completed successfully`;
  }
}
