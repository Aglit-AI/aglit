import { ReactNode, createContext, useCallback, useContext, useRef, useState } from 'react';

import { ToolExecutionData } from '../components/chat/ToolExecution';
import { useChatStateStore } from '../stores/chatStateStore';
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
  // New methods for tracking tool execution state across chat switches
  isToolAutoApproved: (toolId: string, chatId: string) => boolean;
  markToolAutoApproved: (toolId: string, chatId: string) => void;
  hasToolSentContinuation: (toolId: string, chatId: string) => boolean;
  markToolContinuationSent: (toolId: string, chatId: string) => void;
}

const ToolExecutionContext = createContext<ToolExecutionContextType | undefined>(undefined);

interface ToolExecutionProviderProps {
  children: ReactNode;
}

export function ToolExecutionProvider({ children }: ToolExecutionProviderProps) {
  // Persistent tracking sets that survive component re-renders and chat switches
  const autoApprovedTools = useRef<Set<string>>(new Set());
  const continuationSentTools = useRef<Set<string>>(new Set());
  
  // Helper function to create a unique key for chatId + toolId
  const getToolKey = useCallback((toolId: string, chatId: string) => `${chatId}:${toolId}`, []);

  // Helper function to find and update a tool in messages
  const updateToolInMessages = useCallback(
    (chatId: string, toolId: string, updates: Partial<ToolExecutionData>) => {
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
            const updatedMessage = { ...message, [`_tool_${toolId}`]: updates };

            // Note: Continuation logic moved to auto-execution useEffect for cleaner timing

            return updatedMessage;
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

  // New tracking methods for preventing duplicate executions across chat switches
  const isToolAutoApproved = useCallback(
    (toolId: string, chatId: string) => {
      const key = getToolKey(toolId, chatId);
      return autoApprovedTools.current.has(key);
    },
    [getToolKey]
  );

  const markToolAutoApproved = useCallback(
    (toolId: string, chatId: string) => {
      const key = getToolKey(toolId, chatId);
      autoApprovedTools.current.add(key);
    },
    [getToolKey]
  );

  const hasToolSentContinuation = useCallback(
    (toolId: string, chatId: string) => {
      const key = getToolKey(toolId, chatId);
      return continuationSentTools.current.has(key);
    },
    [getToolKey]
  );

  const markToolContinuationSent = useCallback(
    (toolId: string, chatId: string) => {
      const key = getToolKey(toolId, chatId);
      continuationSentTools.current.add(key);
    },
    [getToolKey]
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
    isToolAutoApproved,
    markToolAutoApproved,
    hasToolSentContinuation,
    markToolContinuationSent,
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
