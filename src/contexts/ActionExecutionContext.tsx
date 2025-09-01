import React, { createContext, useContext, useState, useCallback, ReactNode } from 'react';
import { useToolExecution } from '../hooks/useTools';
import { useMessageStore } from '../stores/messageStore';
import { useChatStateStore } from '../stores/chatStateStore';
import { ProposedAction } from '../components/chat/ActionProposal';
import { ToolExecutionData } from '../components/chat/ToolExecution';

interface ActionExecutionState {
  executing: Set<string>;
  completed: Set<string>;
  failed: Set<string>;
  approved: Set<string>;
  rejected: Set<string>;
  results: Map<string, any>;
  errors: Map<string, string>;
}

interface ActionExecutionContextType {
  executeAction: (
    action: ProposedAction,
    chatId: string,
    userId?: string,
    agentId?: string
  ) => Promise<any>;
  approveAction: (actionId: string) => void;
  rejectAction: (actionId: string) => void;
  getActionStatus: (actionId: string) => 'pending' | 'approved' | 'rejected' | 'executing' | 'completed' | 'failed';
  getActionResult: (actionId: string) => any;
  getActionError: (actionId: string) => string | undefined;
  clearAction: (actionId: string) => void;
  isExecuting: boolean;
}

const ActionExecutionContext = createContext<ActionExecutionContextType | undefined>(undefined);

interface ActionExecutionProviderProps {
  children: ReactNode;
}

export function ActionExecutionProvider({ children }: ActionExecutionProviderProps) {
  const [state, setState] = useState<ActionExecutionState>({
    executing: new Set(),
    completed: new Set(),
    failed: new Set(),
    approved: new Set(),
    rejected: new Set(),
    results: new Map(),
    errors: new Map()
  });
  
  const { executeTool } = useToolExecution();
  const { sendMessage } = useMessageStore();

  const executeAction = useCallback(async (
    action: ProposedAction,
    chatId: string,
    userId: string = 'default-user',
    agentId?: string
  ) => {
    const actionId = action.id;
    
    // First mark as approved, then as executing
    setState(prev => ({
      ...prev,
      approved: new Set([...prev.approved, actionId]),
      executing: new Set([...prev.executing, actionId]),
      completed: new Set([...prev.completed].filter(id => id !== actionId)),
      failed: new Set([...prev.failed].filter(id => id !== actionId))
    }));

    const startTime = new Date();
    
    // Create initial tool execution data
    const toolExecution: ToolExecutionData = {
      id: actionId,
      name: action.tool,
      arguments: action.arguments,
      status: 'executing',
      startTime
    };

    // Add tool execution to the message
    addToolExecutionToMessage(chatId, toolExecution);

    try {
      console.log(`🔧 Executing action ${actionId}:`, action);
      
      // Execute the tool using the hook-based approach
      const result = await executeTool(
        action.tool,
        action.arguments,
        userId,
        agentId,
        getProviderForTool(action.tool)
      );

      console.log(`✅ Action ${actionId} completed successfully:`, result);

      // Update tool execution with result
      const completedExecution: ToolExecutionData = {
        ...toolExecution,
        status: 'completed',
        result,
        endTime: new Date()
      };
      updateToolExecutionInMessage(chatId, completedExecution);

      // Mark as completed and store result
      setState(prev => ({
        ...prev,
        executing: new Set([...prev.executing].filter(id => id !== actionId)),
        completed: new Set([...prev.completed, actionId]),
        results: new Map([...prev.results, [actionId, result]])
      }));

      // Send success message to chat
      const resultMessage = formatSuccessMessage(action.tool, result);
      await sendMessage(resultMessage, chatId, undefined);

      return result;
    } catch (error: any) {
      console.error(`❌ Action ${actionId} failed:`, error);

      // Check if this is an OAuth/scope error
      if (error.message === 'SCOPE_REQUIRED' && error.scopeError) {
        const { requiredScope, providerId, message } = error.scopeError;
        
        // Mark as pending (not failed) for OAuth
        setState(prev => ({
          ...prev,
          executing: new Set([...prev.executing].filter(id => id !== actionId)),
          // Don't mark as failed, keep it available for retry
          errors: new Map([...prev.errors, [actionId, message]])
        }));

        // Notify user about OAuth requirement
        await sendMessage(`🔐 ${message}`, chatId, undefined);
        
        // Here you could trigger OAuth flow or ask user to authenticate
        throw error; // Re-throw to let caller handle OAuth
      } else {
        // Update tool execution with error
        const failedExecution: ToolExecutionData = {
          ...toolExecution,
          status: 'failed',
          error: error.message,
          endTime: new Date()
        };
        updateToolExecutionInMessage(chatId, failedExecution);

        // Mark as failed
        setState(prev => ({
          ...prev,
          executing: new Set([...prev.executing].filter(id => id !== actionId)),
          failed: new Set([...prev.failed, actionId]),
          errors: new Map([...prev.errors, [actionId, error.message]])
        }));

        // Send error message to chat
        await sendMessage(`❌ The ${action.tool} action failed: ${error.message}`, chatId, undefined);
        throw error;
      }
    }
  }, [executeTool, sendMessage]);

  // Helper function to add tool execution to the latest message
  const addToolExecutionToMessage = useCallback((chatId: string, execution: ToolExecutionData) => {
    const chatState = useChatStateStore.getState();
    const chat = chatState.chats.find(c => c.id === chatId);
    if (!chat || chat.messages.length === 0) return;

    const lastMessage = chat.messages[chat.messages.length - 1];
    if (lastMessage.role !== 'assistant') return;

    const updatedMessages = [...chat.messages];
    const updatedMessage = {
      ...lastMessage,
      toolExecutions: [...(lastMessage.toolExecutions || []), execution]
    };
    updatedMessages[updatedMessages.length - 1] = updatedMessage;

    chatState.updateChat(chatId, {
      messages: updatedMessages,
      updatedAt: new Date()
    });
  }, []);

  // Helper function to update tool execution in the latest message
  const updateToolExecutionInMessage = useCallback((chatId: string, execution: ToolExecutionData) => {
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
      toolExecutions: updatedExecutions
    };
    updatedMessages[updatedMessages.length - 1] = updatedMessage;

    chatState.updateChat(chatId, {
      messages: updatedMessages,
      updatedAt: new Date()
    });
  }, []);

  const approveAction = useCallback((actionId: string) => {
    setState(prev => ({
      ...prev,
      approved: new Set([...prev.approved, actionId])
    }));
  }, []);

  const rejectAction = useCallback((actionId: string) => {
    setState(prev => ({
      ...prev,
      rejected: new Set([...prev.rejected, actionId])
    }));
  }, []);

  const getActionStatus = useCallback((actionId: string) => {
    if (state.executing.has(actionId)) return 'executing';
    if (state.completed.has(actionId)) return 'completed';
    if (state.failed.has(actionId)) return 'failed';
    if (state.approved.has(actionId)) return 'approved';
    if (state.rejected.has(actionId)) return 'rejected';
    return 'pending';
  }, [state]);

  const getActionResult = useCallback((actionId: string) => {
    return state.results.get(actionId);
  }, [state.results]);

  const getActionError = useCallback((actionId: string) => {
    return state.errors.get(actionId);
  }, [state.errors]);

  const clearAction = useCallback((actionId: string) => {
    setState(prev => ({
      ...prev,
      executing: new Set([...prev.executing].filter(id => id !== actionId)),
      completed: new Set([...prev.completed].filter(id => id !== actionId)),
      failed: new Set([...prev.failed].filter(id => id !== actionId)),
      approved: new Set([...prev.approved].filter(id => id !== actionId)),
      rejected: new Set([...prev.rejected].filter(id => id !== actionId)),
      results: new Map([...Array.from(prev.results.entries())].filter(([id]) => id !== actionId)),
      errors: new Map([...Array.from(prev.errors.entries())].filter(([id]) => id !== actionId))
    }));
  }, []);

  const contextValue: ActionExecutionContextType = {
    executeAction,
    approveAction,
    rejectAction,
    getActionStatus,
    getActionResult,
    getActionError,
    clearAction,
    isExecuting: state.executing.size > 0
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