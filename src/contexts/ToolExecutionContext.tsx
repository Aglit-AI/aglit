import React, { ReactNode, createContext, useCallback, useContext, useState } from 'react';

import { ToolExecutionData } from '../components/chat/ToolExecution';
import { useOAuth, useToolExecution } from '../hooks/useTools';
import { StreamUtils } from '../stores/utils/streamUtils';
import { useChatStateStore } from '../stores/chatStateStore';
import { useMessageStore } from '../stores/messageStore';

interface ToolExecutionContextType {
  updateToolInMessages: (chatId: string, toolId: string, updates: Partial<ToolExecutionData>) => void;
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

      const updatedMessages = chat.messages.map(message => {
        if (message.role === 'assistant') {
          // Parse actions from content dynamically and update them
          const rawContent = message.rawContent || message.content;
          const toolCalls = StreamUtils.parseToolCallsFromText(rawContent);
          const actions = StreamUtils.createActionProposals(toolCalls);
          const toolExists = actions.some(action => action.id === toolId);
          if (toolExists) {
            // For now, we'll store the updates in a separate field since we can't modify the parsed content
            console.log(`🔍 [TOOL-DEBUG] Storing updates for tool ${toolId} in message field _tool_${toolId}`);
            return { ...message, [`_tool_${toolId}`]: updates };
          }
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
                resultValue: finalTool.result
              }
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
    <ToolExecutionContext.Provider value={contextValue}>
      {children}
    </ToolExecutionContext.Provider>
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
