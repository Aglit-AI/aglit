import React from 'react';

import jsonic from 'jsonic';
import { CheckCircle, Clock, Loader2, XCircle } from 'lucide-react';

import { ExtendedJSONSchema, JSONRPCResponse } from '../../../shared/types/api';
import { AgentId, Message } from '../../../shared/types/message-types';
import { useGetAgent } from '../../hooks/useAgents';
import { useOAuth, useToolExecution } from '../../hooks/useTools';
import { useVariableSubstitution } from '../../hooks/useVariableSubstitution';
import { useChatStateStore } from '../../stores/chatStateStore';
import { useExecutionStore } from '../../stores/executionStore';
import { useMessageStore } from '../../stores/messageStore';
import { StreamUtils } from '../../stores/utils/streamUtils';
import { getFriendlyName, getToolIcon } from '../../utils/toolsDisplay';
import { ToolCard } from '../tools/ui';
import { ProposedTool } from './ToolProposal';
import { getActionConfig } from './types/actionTypes';
import { createGoogleReauthHandler } from './utils/authUtils';
import { renderSpecializedResult } from './utils/resultRenderers';

// Function to process tool results before storing them
const processToolResultForStorage = (
  response: any,
  chatId: string,
  outputSchema?: ExtendedJSONSchema
) => {
  if (!response || typeof response !== 'object') return response;

  // Process structuredContent if it exists
  if (response.structuredContent) {
    const { replaceWithVariableValue } = useMessageStore.getState();
    const optimizedStructuredContent = replaceWithVariableValue(
      response.structuredContent,
      chatId,
      outputSchema
    );

    return {
      ...response,
      structuredContent: optimizedStructuredContent,
    };
  }

  return response;
};

export interface ToolExecutionData {
  id: string;
  tool?: string;
  description?: string;
  arguments: Record<string, unknown>;
  reasoning?: string;
  timestamp?: number;
  executionResult?: unknown;
  executionError?: string;
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string;
  name?: string; // alias for tool
  status?: 'pending' | 'executing' | 'completed' | 'failed' | 'requires_auth'; // alias for status
  result?: unknown; // alias for executionResult
  error?: string; // alias for executionError
  startTime?: Date | string;
  endTime?: Date | string;
  provider?: string; // Provider for the tool (e.g., 'google', 'microsoft')
}

interface ToolExecutionProps {
  tool?: ToolExecutionData; // Optional now since we might parse from message
  className?: string;
  chatId?: string;
  showAsProposal?: boolean; // If true, show approval UI regardless of status
  isInlineLayout?: boolean; // If true, use flexible width for inline display
  message?: Message; // Message containing the tool call for parsing
}

export const ToolExecution = React.memo(function ToolExecution({
  tool,
  className = '',
  chatId,
  showAsProposal = false,
  isInlineLayout = false,
  message,
}: ToolExecutionProps) {
  const [rejectionFeedback, setRejectionFeedback] = React.useState('');
  const [showFeedback, setShowFeedback] = React.useState(false);
  const [isExpanded, setIsExpanded] = React.useState(true);
  const [isAuthenticating, setIsAuthenticating] = React.useState(false);
  const [hasTriggeredFix, setHasTriggeredFix] = React.useState(false);
  const [streamingStatus, setStreamingStatus] = React.useState<string>('');
  const [streamingProgress, setStreamingProgress] = React.useState<
    Array<{ type: string; data: any; timestamp: number }>
  >([]);
  const executionStarted = React.useRef(false);
  
  // Global execution tracking to prevent duplicate executions of the same tool ID
  const { isToolExecuting, addExecutingTool, removeExecutingTool } = useExecutionStore();

  // Get agent ID from chat state
  const { chats } = useChatStateStore();
  const chat = chats.find(c => c.id === chatId);
  const agentId = chat?.agentId;

  // ToolExecutionContext only handles auto-approval tracking now
  const { startAuth, waitForAuth } = useOAuth();
  const { executeToolStreaming } = useToolExecution();
  const { data: agentConfig } = useGetAgent(agentId || '');
  const { substituteVariables, hasVariables, contextVariables } = useVariableSubstitution(chat);

  // Function to substitute variables in arguments object
  const substituteArgumentsVariables = React.useCallback(
    (args: Record<string, unknown>): Record<string, unknown> => {
      // Temporary debug logging
      if (
        args &&
        Object.values(args).some(
          v =>
            (typeof v === 'string' && v.includes('${VAR_')) ||
            (Array.isArray(v) &&
              v.some(item => typeof item === 'string' && item.includes('${VAR_')))
        )
      ) {
        console.log('🔍 [ToolExecution] Variable substitution debug:', {
          args,
          hasChat: !!chat,
          hasContextVariables: !!chat?.contextVariables,
          contextVariables: chat?.contextVariables,
          chatId,
        });
      }

      const substituted = { ...args };
      for (const [key, value] of Object.entries(substituted)) {
        if (typeof value === 'string' && hasVariables(value)) {
          const result = substituteVariables(value);
          console.log(`🔧 [ToolExecution] String substitution: ${value} -> ${result}`);
          substituted[key] = result;
        } else if (Array.isArray(value)) {
          // Handle arrays that might contain variables
          substituted[key] = value.map(item => {
            if (typeof item === 'string' && hasVariables(item)) {
              const result = substituteVariables(item);
              console.log(`🔧 [ToolExecution] Array item substitution: ${item} -> ${result}`);
              return result;
            }
            return item;
          });
        }
      }
      return substituted;
    },
    [substituteVariables, hasVariables, chat, chatId]
  );

  // Function to substitute variables in any data structure
  const substituteDataVariables = React.useCallback(
    (data: any): any => {
      if (typeof data === 'string' && hasVariables(data)) {
        return substituteVariables(data);
      }
      if (Array.isArray(data)) {
        return data.map(item => substituteDataVariables(item));
      }
      if (data && typeof data === 'object') {
        const substituted = { ...data };
        for (const [key, value] of Object.entries(substituted)) {
          substituted[key] = substituteDataVariables(value);
        }
        return substituted;
      }
      return data;
    },
    [substituteVariables, hasVariables]
  );

  // Parse tool from message if not provided directly
  const parsedTool = React.useMemo(() => {
    if (tool) return tool;
    if (!message) return null;

    // If this is a tool message (already executed), parse the result and show as completed
    if (message.type === 'tool') {
      try {
        const toolResult = jsonic(message.content);

        // Get tool name from meta field or result structure
        let toolName = toolResult._meta?.toolName || 'unknown';
        
        // For tool result messages (ending with _result), extract original tool ID
        let toolId = message.id || `tool_${Date.now()}`;
        if (message.id && message.id.endsWith('_result')) {
          toolId = message.id.replace('_result', '');
        }

        // Handle different response formats (JSONRPC vs direct result)
        let executionResult = toolResult;
        if (toolResult.result) {
          // This is a JSONRPC response - use the result field
          executionResult = toolResult.result;
          // Try to get tool name from result meta
          if (toolResult.result._meta?.toolName) {
            toolName = toolResult.result._meta.toolName;
          }
        }

        console.log(`🔍 [ToolExecution] Parsing tool result message: toolName=${toolName}, toolId=${toolId}`);

        // Create a completed tool data structure from the result
        return {
          id: toolId,
          tool: toolName,
          status: 'completed' as const,
          executionResult: executionResult,
          result: executionResult,
          arguments: {},
          description: 'Tool execution completed',
        } as ToolExecutionData;
      } catch (error) {
        console.warn('Failed to parse tool result from message:', error);
        return null;
      }
    }

    // For non-tool messages, parse tool calls from content (existing behavior)
    const messageContent = message.rawContent || message.content || '';
    const substitutedContent = hasVariables(messageContent)
      ? substituteVariables(messageContent)
      : messageContent;

    const toolCalls = StreamUtils.parseToolCallsFromText(substitutedContent);
    if (toolCalls.length > 0) {
      const actionProposals = StreamUtils.createActionProposals(toolCalls);
      return actionProposals[0] || null;
    }
    return null;
  }, [tool, message, hasVariables, substituteVariables]);

  // Use the parsed or provided tool
  const currentTool: ProposedTool | ToolExecutionData | null = parsedTool || tool;

  // Track tool result with useState to avoid infinite recursion
  const [toolResult, setToolResult] = React.useState(null);

  // Determine if we should show as proposal based on agent config
  const shouldShowAsProposalComputed = React.useMemo(() => {
    if (!currentTool) return false;
    if (showAsProposal !== undefined) return showAsProposal;
    if (!agentConfig) return true; // Default to showing proposal if no agent config
    const toolName = currentTool.tool || currentTool.id || '';
    return agentConfig.autoExecuteTools?.[toolName] !== true;
  }, [showAsProposal, agentConfig, currentTool]);

  // Handle stream updates
  const handleStreamUpdate = React.useCallback((type: string, data: any) => {
    const timestamp = Date.now();

    console.log(`🌊 [STREAM UPDATE] ${type}:`, data);

    // Update streaming progress
    setStreamingProgress(prev => [...prev, { type, data, timestamp }]);

    // Update streaming status for certain event types
    switch (type) {
      case 'start':
        setStreamingStatus(data.status || 'Starting execution...');
        break;
      case 'progress':
        setStreamingStatus(data.message || 'Processing...');
        break;
      case 'file_done':
        setStreamingStatus(data.message || 'File completed');
        break;
      case 'result':
        setStreamingStatus('Completed');
        break;
      case 'error':
        setStreamingStatus(`Error: ${data.error || 'Unknown error'}`);
        break;
      case 'complete':
        setStreamingStatus('Finished');
        break;
    }
  }, []);

  // Handle tool approval
  const handleApproveAction = React.useCallback(
    async (actionId: string, approvalType: 'once'): Promise<JSONRPCResponse> => {
      const targetChatId = chatId || 'default';

      try {
        // Mark as executing
        executionStarted.current = true;
        setToolResult(null);
        setStreamingProgress([]);
        setStreamingStatus('Starting...');

        // Always use streaming execution for consistent context handling
        const toolName = currentTool?.tool || currentTool?.id || '';

        const response: JSONRPCResponse = await executeToolStreaming(
          toolName,
          currentTool?.arguments || {},
          'default-user',
          'executive-assistant-default',
          currentTool?.provider || 'unknown',
          targetChatId,
          handleStreamUpdate
        );

        // Store the result directly in state
        setToolResult(response);

        // Check if the response includes updated context variables from streaming execution
        console.log('🔍 [ToolExecution] Tool result structure:', {
          hasResponse: !!response,
          hasUpdatedChatContext: !!(response as any)?.updatedChatContext,
          responseKeys: response ? Object.keys(response) : [],
          chatId: targetChatId,
          currentChatContextVariables: chat?.contextVariables,
        });

        // If the streaming tool result includes updated chat context, update the frontend chat state
        if (response && typeof response === 'object' && (response as any).updatedChatContext) {
          const updatedChatContext = (response as any).updatedChatContext;
          if (updatedChatContext.chat && updatedChatContext.chat.contextVariables) {
            console.log(
              '🔄 [ToolExecution] Applying updated context variables from streaming response:',
              {
                chatId: updatedChatContext.chatId,
                variableCount: Object.keys(updatedChatContext.chat.contextVariables).length,
                variables: updatedChatContext.chat.contextVariables,
              }
            );

            // Update the chat state with the new context variables
            useChatStateStore
              .getState()
              .updateContext(
                updatedChatContext.chatId,
                updatedChatContext.chat.contextVariables,
                updatedChatContext.chat.contextVectorSets
              );
          }
        }

        // Clean up execution tracking
        removeExecutingTool(actionId);
        return response;
      } catch (error: unknown) {
        console.error('Tool execution error:', error);
        const errorResponse = {
          jsonrpc: '2.0' as const,
          id: currentTool?.id || actionId,
          error: {
            code: -32000,
            message: error instanceof Error ? error.message : 'Failed to execute tool',
          },
        };
        setToolResult(errorResponse);
        setStreamingStatus(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
        // Clean up execution tracking on error too
        removeExecutingTool(actionId);
        return errorResponse;
      }
    },
    [chatId, executeToolStreaming, currentTool, handleStreamUpdate, removeExecutingTool]
  );

  // Handle tool rejection
  const handleRejectAction = React.useCallback((actionId: string, feedback?: string) => {
    console.log('Tool rejected:', actionId, feedback);
    if (feedback) {
      console.log('Tool rejected with feedback:', actionId, feedback);
      // In a full implementation, you might send this feedback to the AI
    }
  }, []);

  // Enhanced status determination
  const currentStatus = React.useMemo(() => {
    if (!currentTool) return 'pending';

    // If execution has started but no result yet, show executing
    if (executionStarted.current && !toolResult) {
      return 'executing';
    }

    // If we have a result, determine success/failure
    if (toolResult) {
      // Check if result indicates failure (MCP format or legacy format)
      if (
        (typeof toolResult === 'object' && toolResult !== null && 'error' in toolResult && toolResult.error) ||
        (typeof toolResult === 'object' && toolResult !== null && toolResult.success === false)
      ) {
        return 'failed';
      }
      return 'completed';
    }

    // Check legacy status properties
    const status = currentTool.status || (currentTool as any).executionStatus || 'pending';
    return status;
  }, [currentTool, toolResult]);

  // Handle fix tool function
  const handleFixTool = React.useCallback(async () => {
    if (!currentTool) return;
    const fixToolData = (currentTool as any).executionResult?.fixTool;
    if (!fixToolData) return;

    try {
      switch (fixToolData.type) {
        case 'restart_auth':
          console.log(`🔐 Starting authentication for ${fixToolData.providerId}`);
          setIsAuthenticating(true);

          await startAuth(fixToolData.providerId, 'default-user');
          console.log(`🔐 Waiting for authentication to complete...`);
          await waitForAuth(fixToolData.providerId, 'default-user');
          console.log(`✅ Authentication completed successfully`);

          setIsAuthenticating(false);
          break;
        case 'api_key':
          console.log('API key prompt not implemented yet');
          break;
        default:
          console.warn('Unknown fix tool type:', fixToolData.type);
      }
    } catch (error) {
      console.error('Failed to execute fix tool:', error);
      setIsAuthenticating(false);
    }
  }, [currentTool, startAuth, waitForAuth, setIsAuthenticating]);

  // Automatically trigger fix tool when detected (once)
  React.useEffect(() => {
    if (!currentTool) return;
    const hasFailedResult =
      toolResult &&
      ((typeof toolResult === 'object' && toolResult !== null && toolResult.success === false) ||
        (typeof toolResult === 'object' && toolResult !== null && 'error' in toolResult && toolResult.error));
    const fixToolData = hasFailedResult && typeof toolResult === 'object' && toolResult !== null && 'fixTool' in toolResult ? toolResult.fixTool : null;

    if (fixToolData && !hasTriggeredFix && !isAuthenticating) {
      setHasTriggeredFix(true);
      handleFixTool();
    }
  }, [toolResult, hasTriggeredFix, isAuthenticating, handleFixTool, currentTool]);

  // Auto-execution for this single tool
  React.useEffect(() => {
    // Reduced logging for better performance
    if (!chatId || !agentConfig || !currentTool) {
      return;
    }

    const toolName = currentTool.tool || currentTool.id || '';
    const isAutoExecute = agentConfig.autoExecuteTools?.[toolName] === true;
    
    // Only log significant events
    if (isAutoExecute && currentTool.status === 'pending') {
      console.log(`🚀 [ToolExecution] Auto-executing: ${toolName}`);
    }

    // Special handling for tools that are already completed (from result messages)
    if (currentTool.status === 'completed') {
      console.log(`🔄 [ToolExecution] Tool ${toolName} already completed - triggering continuation`);
      const shouldAutoExecute = agentConfig.autoExecuteTools?.[toolName] === true;
      
      if (shouldAutoExecute && !executionStarted.current && !isToolExecuting(currentTool.id)) {
        console.log(`🔄 [COMPLETED-AUTO-EXEC] Triggering continuation for completed auto-execute tool: ${toolName} (ID: ${currentTool.id})`);
        executionStarted.current = true;
        addExecutingTool(currentTool.id);
        
        // Send continuation message immediately for completed tools
        setTimeout(async () => {
          try {
            console.log(`🔄 [COMPLETED-AUTO-EXEC] Sending continuation message for ${toolName}`);
            await useMessageStore.getState().sendMessage({
              content: `Tool ${toolName} execution completed successfully. Continue with the next step.`,
              chatId: chatId,
              type: 'system',
              from: { id: 'system', name: 'System' },
              to: { id: (agentId || 'executive-assistant-default') as AgentId, name: 'Assistant' },
              isHiddenFromUser: true,
            });
            console.log(`✅ [COMPLETED-AUTO-EXEC] Continuation message sent for ${toolName}`);
          } catch (error) {
            console.error(`❌ [COMPLETED-AUTO-EXEC] Failed to send continuation for ${toolName}:`, error);
          }
        }, 100);
      }
      return;
    }

    // Check if this specific execution ID was already processed
    const executedMessage = chat?.messages.find(
      message =>
        message.isHiddenFromUser &&
        (message.id === currentTool.id || message.id === `${currentTool.id}_result`)
    );

    if (executedMessage) {
      // Load the result from chat history
      try {
        const result = JSON.parse(executedMessage.content);
        setToolResult(result);

        // DELEGATION VISIBILITY FIX: Check cached result for delegation and refresh chat list
        if (result && typeof result === 'object' && result.delegatedChatId) {
          console.log(`🔄 [DELEGATION] Refreshing chat list for delegation: ${result.delegatedChatId}`);
          setTimeout(() => {
            useChatStateStore.getState().listChats();
          }, 2000);
        }
        
        // IMPORTANT: For auto-execute tools, we still need to trigger continuation after loading cached result
        const shouldAutoExecute = agentConfig.autoExecuteTools?.[toolName] === true;
        if (shouldAutoExecute && !executionStarted.current && !isToolExecuting(currentTool.id)) {
          console.log(`🔄 [CACHED-AUTO-EXEC] Triggering continuation for cached auto-execute tool: ${toolName} (ID: ${currentTool.id})`);
          executionStarted.current = true;
          addExecutingTool(currentTool.id);
          
          // Trigger continuation by sending the cached result as a tool message
          setTimeout(async () => {
            try {
              await useMessageStore.getState().sendMessage({
                content: executedMessage.content, // Use the cached content
                chatId: chatId,
                type: 'tool',
                from: { id: 'system' as const, name: 'System' },
                to: { id: (agentId || 'executive-assistant-default') as AgentId, name: 'Assistant' },
                isHiddenFromUser: true,
                id: `${currentTool.id}_continuation`,
              });
              console.log(`🔄 [CACHED-AUTO-EXEC] Continuation message sent for tool ${toolName}`);
            } catch (error) {
              console.error(`🚨 [CACHED-AUTO-EXEC] Error sending continuation:`, error);
            }
          }, 100); // Small delay to ensure UI updates
        }
        
      } catch (error) {
        console.error('Failed to parse execution result from chat history:', error);
        
        // Try to extract and clean the JSON more aggressively
        let cleanedContent = executedMessage.content.trim();
        
        // Find the first { and last } to extract JSON
        const firstBrace = cleanedContent.indexOf('{');
        const lastBrace = cleanedContent.lastIndexOf('}');
        
        if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
          try {
            // Extract just the JSON portion
            const jsonContent = cleanedContent.substring(firstBrace, lastBrace + 1);
            
            // Additional cleaning - remove any trailing non-JSON content
            const lines = jsonContent.split('\n');
            let jsonLines = [];
            let braceCount = 0;
            let foundStart = false;
            
            for (const line of lines) {
              if (!foundStart && line.trim().startsWith('{')) {
                foundStart = true;
              }
              
              if (foundStart) {
                // Count braces to know when JSON ends
                for (const char of line) {
                  if (char === '{') braceCount++;
                  if (char === '}') braceCount--;
                }
                
                jsonLines.push(line);
                
                // If braces are balanced, we've found the complete JSON
                if (braceCount === 0) {
                  break;
                }
              }
            }
            
            const cleanJson = jsonLines.join('\n');
            const result = JSON.parse(cleanJson);
            setToolResult(result);
            console.log(`✅ [ToolExecution] Successfully parsed cleaned JSON for tool ${currentTool.id}`);

            // DELEGATION VISIBILITY FIX: Check cleaned result for delegation and refresh chat list
            if (result && typeof result === 'object' && result.delegatedChatId) {
              console.log(`🔄 [DELEGATION] Detected delegation in cleaned result with chatId: ${result.delegatedChatId}`);
              setTimeout(() => {
                useChatStateStore.getState().listChats();
              }, 2000);
            }
            
            // Also trigger continuation for the cleaned result
            const shouldAutoExecute = agentConfig.autoExecuteTools?.[toolName] === true;
            if (shouldAutoExecute && !executionStarted.current && !isToolExecuting(currentTool.id)) {
              console.log(`🔄 [CLEANED-AUTO-EXEC] Triggering continuation for cleaned auto-execute tool: ${toolName} (ID: ${currentTool.id})`);
              executionStarted.current = true;
              addExecutingTool(currentTool.id);
              
              setTimeout(async () => {
                try {
                  await useMessageStore.getState().sendMessage({
                    content: cleanJson,
                    chatId: chatId,
                    type: 'tool',
                    from: { id: 'system' as const, name: 'System' },
                    to: { id: (agentId || 'executive-assistant-default') as AgentId, name: 'Assistant' },
                    isHiddenFromUser: true,
                    id: `${currentTool.id}_continuation_cleaned`,
                  });
                  console.log(`🔄 [CLEANED-AUTO-EXEC] Continuation message sent for cleaned tool ${toolName}`);
                } catch (error) {
                  console.error(`🚨 [CLEANED-AUTO-EXEC] Error sending continuation:`, error);
                }
              }, 100);
            }
            
            return;
          } catch (cleanError) {
            console.error('Failed to parse even after aggressive cleaning:', cleanError);
            console.error('Raw content (first 500 chars):', executedMessage.content.substring(0, 500));
          }
        }
        
        // As a last resort, just skip this cached result and let tool execute fresh
        console.warn(`🔧 [ToolExecution] Skipping corrupted cache for tool ${currentTool.id}, will execute fresh`);
      }
      return;
    }

    const shouldAutoExecute = agentConfig.autoExecuteTools?.[toolName] === true;

    if (shouldAutoExecute && !executionStarted.current && !isToolExecuting(currentTool.id)) {
      console.log(`🚀 [TOOL-EXECUTION] Auto-executing tool: ${toolName} (ID: ${currentTool.id})`);
      
      // Mark this tool ID as being executed globally
      addExecutingTool(currentTool.id);

      // Execute the tool directly
      handleApproveAction(currentTool.id, 'once').then(async response => {
        console.log(`🔄 [AUTO-EXEC] Tool ${toolName} completed, response:`, response ? 'exists' : 'null');
        // Store the execution result in chat history for UI updates
        if (response && chatId) {
          // Process the tool result and create variables immediately
          const processedResponse = processToolResultForStorage(response, chatId);
          console.log(`🔄 [AUTO-EXEC] Sending tool result message to trigger continuation`);

          // DELEGATION VISIBILITY FIX: Check if this is a delegation result and refresh chat list
          if (processedResponse && typeof processedResponse === 'object' && processedResponse.delegatedChatId) {
            console.log(`🔄 [DELEGATION] Detected delegation result with chatId: ${processedResponse.delegatedChatId}`);
            // Refresh chat list after short delay to ensure backend has completed the chat creation
            setTimeout(() => {
              console.log(`🔄 [DELEGATION] Refreshing chat list to show delegated chat: ${processedResponse.delegatedChatId}`);
              useChatStateStore.getState().listChats();
            }, 2000);
          }

          // Safely serialize the response to prevent JSON parsing issues later
          let serializedContent: string;
          try {
            serializedContent = JSON.stringify(processedResponse, null, 2);
            // Validate that we can parse it back
            JSON.parse(serializedContent);
            console.log(`🔧 [AUTO-EXEC] Successfully serialized response, length: ${serializedContent.length}`);
          } catch (serializationError) {
            console.error(`🚨 [AUTO-EXEC] Failed to serialize tool response:`, serializationError);
            serializedContent = JSON.stringify({
              error: 'Failed to serialize tool response',
              originalError: serializationError instanceof Error ? serializationError.message : 'Unknown error'
            }, null, 2);
          }

          await useMessageStore.getState().sendMessage({
            content: serializedContent,
            chatId: chatId,
            type: 'tool',
            from: { id: 'system' as const, name: 'System' },
            to: { id: (agentId || 'executive-assistant-default') as AgentId, name: 'Assistant' },
            isHiddenFromUser: true,
            id: `${currentTool.id}_result`,
          });
          console.log(`🔄 [AUTO-EXEC] Tool result message sent successfully`);

          // CRITICAL FIX: Send continuation message to trigger next step (like cached/completed paths)
          setTimeout(async () => {
            try {
              console.log(`🔄 [AUTO-EXEC] Sending continuation message for fresh execution: ${toolName}`);
              await useMessageStore.getState().sendMessage({
                content: `Tool ${toolName} execution completed successfully. Continue with the next step.`,
                chatId: chatId,
                type: 'system',
                from: { id: 'system', name: 'System' },
                to: { id: (agentId || 'executive-assistant-default') as AgentId, name: 'Assistant' },
                isHiddenFromUser: true,
                id: `${currentTool.id}_continuation`,
              });
              console.log(`✅ [AUTO-EXEC] Continuation message sent for fresh execution: ${toolName}`);
            } catch (error) {
              console.error(`❌ [AUTO-EXEC] Failed to send continuation for fresh execution ${toolName}:`, error);
            }
          }, 100);
        } else {
          console.log(`🔄 [AUTO-EXEC] No response or chatId, skipping sendMessage`);
        }
      }).catch(error => {
        console.error(`🔄 [AUTO-EXEC] Error in tool execution:`, error);
      });
    }
  }, [chatId, agentConfig, currentTool, chat?.messages, handleApproveAction, agentId]);

  // Early return after all hooks
  if (!currentTool) return null;

  // Get tool name with legacy compatibility
  const toolName = currentTool.tool || currentTool.id || '';

  const actionConfig = getActionConfig(toolName);
  const result = toolResult;
  const error = toolResult && typeof toolResult === 'object' && toolResult !== null && 'error' in toolResult ? toolResult.error.message : undefined;

  const getStatusIcon = () => {
    const hasFailedResult =
      currentTool.executionResult &&
      typeof currentTool.executionResult === 'object' &&
      currentTool.executionResult.success === false;

    switch (currentStatus) {
      case 'pending':
        return shouldShowAsProposalComputed ? null : (
          <Clock className="text-warm-500 dark:text-dark-surface-500" size={12} />
        );
      case 'executing':
        return (
          <Loader2 className="animate-spin text-warm-500 dark:text-dark-surface-500" size={12} />
        );
      case 'completed':
        if (hasFailedResult) {
          return <XCircle className="text-red-600 dark:text-red-400" size={12} />;
        }
        return <CheckCircle className="text-green-600 dark:text-green-400" size={12} />;
      case 'failed':
        return <XCircle className="text-red-600 dark:text-red-400" size={12} />;
      default:
        return null;
    }
  };

  const getStatusText = () => {
    const hasFailedResult =
      currentTool.executionResult &&
      typeof currentTool.executionResult === 'object' &&
      currentTool.executionResult.success === false;

    switch (currentStatus) {
      case 'pending':
        return shouldShowAsProposalComputed
          ? 'Awaiting approval'
          : streamingStatus || 'Executing...';
      case 'executing':
        return streamingStatus || 'Executing...';
      case 'completed':
        if (hasFailedResult) {
          return 'Failed';
        }
        return 'Completed';
      case 'failed':
        return 'Failed';
      default:
        return '';
    }
  };

  const getDuration = () => {
    // Only ToolExecutionData has startTime/endTime
    const toolData = currentTool as ToolExecutionData;
    if (!toolData.startTime) return null;

    try {
      const start =
        toolData.startTime instanceof Date ? toolData.startTime : new Date(toolData.startTime);
      const end = toolData.endTime
        ? toolData.endTime instanceof Date
          ? toolData.endTime
          : new Date(toolData.endTime)
        : new Date();

      const duration = end.getTime() - start.getTime();
      return duration < 1000 ? `${duration}ms` : `${(duration / 1000).toFixed(1)}s`;
    } catch (error) {
      console.error('Error calculating duration:', error);
      return null;
    }
  };

  const handleReject = () => {
    handleRejectAction(currentTool.id, rejectionFeedback);
    setRejectionFeedback('');
    setShowFeedback(false);
  };

  // Handle Google OAuth re-authentication
  const handleGoogleReauth = createGoogleReauthHandler({
    startAuth,
    waitForAuth,
    setIsAuthenticating,
  });

  // Show approval UI only if status is pending and we should show as proposal
  const shouldShowApprovalUI = currentStatus === 'pending' && shouldShowAsProposalComputed;
  const shouldShowExecutionDetails = !shouldShowApprovalUI;

  const hasFailedResult = result && typeof result === 'object' && result.success === false;
  const hasAuthError = hasFailedResult && result.errorType === 'auth';

  // For all other tools, render as cards
  const hasDetails =
    Object.keys(currentTool.arguments).length > 0 || result || error || shouldShowApprovalUI;

  return (
    <ToolCard className={`mb-3 ${className} w-full`} flexGrow={isInlineLayout}>
      <div className="px-3 py-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-1.5">
            {(() => {
              const Icon = getToolIcon(toolName);
              return (
                <Icon size={12} className="text-warm-400 dark:text-dark-surface-400 opacity-60" />
              );
            })()}
            <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
              {getFriendlyName(toolName)}
            </span>
            {(currentStatus === 'executing' ||
              (currentStatus === 'pending' && !shouldShowApprovalUI)) && (
              <div className="flex space-x-0.5 ml-1">
                <div className="w-1 h-1 bg-warm-400 dark:bg-dark-surface-400 rounded-full opacity-70 animate-pulse"></div>
                <div
                  className="w-1 h-1 bg-warm-400 dark:bg-dark-surface-400 rounded-full opacity-70 animate-pulse"
                  style={{ animationDelay: '0.15s' }}
                ></div>
                <div
                  className="w-1 h-1 bg-warm-400 dark:bg-dark-surface-400 rounded-full opacity-70 animate-pulse"
                  style={{ animationDelay: '0.3s' }}
                ></div>
              </div>
            )}
            <div className="flex items-center space-x-1 ml-auto">
              {getStatusIcon()}
              <span className="text-xs text-warm-500 dark:text-dark-surface-500">
                {getStatusText()}
              </span>
              {getDuration() && (
                <span className="text-xs text-warm-400 dark:text-dark-surface-400">
                  ({getDuration()})
                </span>
              )}
            </div>
          </div>
          {hasDetails && (
            <button
              onClick={() => setIsExpanded(!isExpanded)}
              className={`text-warm-500 dark:text-dark-surface-500 hover:text-warm-700 dark:hover:text-dark-surface-700 transform transition-transform duration-200 ${
                isExpanded ? 'rotate-90' : ''
              }`}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 12 12"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="M4.5 2.5L8 6L4.5 9.5"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
        </div>

        {isExpanded && hasDetails && (
          <div className="mt-2 pt-2 border-t border-warm-200 dark:border-dark-surface-300">
            {/* Action Preview Component - Show during approval */}
            {shouldShowApprovalUI && (
              <>
                <actionConfig.previewComponent
                  arguments={substituteArgumentsVariables(currentTool.arguments)}
                  chat={chat}
                />
                <br />
              </>
            )}

            {/* Always show parameters for completed/failed tools (but not during approval to avoid duplication) */}
            {!shouldShowApprovalUI && Object.keys(currentTool.arguments).length > 0 && (
              <>
                <actionConfig.previewComponent
                  arguments={substituteArgumentsVariables(currentTool.arguments)}
                  chat={chat}
                />
                <br />
              </>
            )}

            {/* Approval UI */}
            {shouldShowApprovalUI && (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <button
                    onClick={async () => {
                      if (chatId) {
                        const response = await handleApproveAction(currentTool.id, 'once');

                        // Add the execution result to chat history
                        if (response) {
                          const resultMessage = {
                            id: currentTool.id,
                            content: JSON.stringify(response, null, 2),
                            from: { id: 'system' as const, name: 'System' },
                            to: { id: 'user' as const, name: 'User' },
                            timestamp: Date.now().toString(),
                            isHiddenFromUser: true,
                            chatId: chatId,
                          };

                          await useChatStateStore
                            .getState()
                            .addMessageToChat(chatId, resultMessage);
                        }
                      }
                    }}
                    className="flex items-center gap-1 px-3 py-1.5 bg-neutral-700 hover:bg-neutral-600 text-white text-xs rounded-md font-medium transition-colors"
                  >
                    <CheckCircle size={12} />
                    Approve
                  </button>

                  <button
                    onClick={() => setShowFeedback(!showFeedback)}
                    className="flex items-center gap-1 px-3 py-1.5 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 text-xs rounded-md font-medium transition-colors"
                  >
                    <XCircle size={12} />
                    Reject
                  </button>
                </div>

                {showFeedback && (
                  <div className="space-y-2">
                    <textarea
                      value={rejectionFeedback}
                      onChange={e => setRejectionFeedback(e.target.value)}
                      placeholder="Optional: Tell the AI what to do differently..."
                      className="w-full h-16 px-2 py-1 text-xs rounded border border-warm-300 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100 resize-none"
                    />
                    <div className="flex gap-2">
                      <button
                        onClick={handleReject}
                        className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs rounded-md font-medium transition-colors"
                      >
                        Submit Rejection
                      </button>
                      <button
                        onClick={() => setShowFeedback(false)}
                        className="px-3 py-1.5 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 text-xs rounded-md font-medium transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Streaming Progress Display */}
            {(currentStatus === 'executing' ||
              (currentStatus === 'pending' && !shouldShowApprovalUI)) &&
              streamingProgress.length > 0 && (
                <div className="mt-2 p-2 bg-blue-50 dark:bg-blue-900/20 rounded border border-blue-200 dark:border-blue-800">
                  <div className="text-xs font-medium text-blue-800 dark:text-blue-300 mb-2">
                    {streamingStatus}
                  </div>

                  {(() => {
                    // Check if we have progress info
                    const latestProgress = streamingProgress.find(
                      e => e.data?.total && e.data?.current
                    );
                    const completedFiles = streamingProgress.filter(e => e.type === 'file_done');

                    return (
                      <div className="space-y-2">
                        {/* Simple Progress Bar */}
                        {latestProgress && (
                          <div className="space-y-1">
                            <div className="flex justify-between text-xs text-blue-600 dark:text-blue-400">
                              <span>Processing files...</span>
                              <span>
                                {latestProgress.data.current}/{latestProgress.data.total}
                              </span>
                            </div>
                            <div className="w-full bg-blue-200 dark:bg-blue-800 rounded-full h-1.5">
                              <div
                                className="bg-blue-600 h-1.5 rounded-full transition-all duration-300"
                                style={{
                                  width: `${(latestProgress.data.current / latestProgress.data.total) * 100}%`,
                                }}
                              />
                            </div>
                          </div>
                        )}

                        {/* Completed Files */}
                        {completedFiles.length > 0 && (
                          <div className="text-xs text-green-600 dark:text-green-400">
                            ✓ {completedFiles.length} file{completedFiles.length === 1 ? '' : 's'}{' '}
                            completed
                            {completedFiles.length <= 3 && (
                              <div className="ml-2 space-y-0.5">
                                {completedFiles.slice(-3).map((event, index) => (
                                  <div key={`completed-${event.timestamp}`} className="truncate">
                                    • {event.data?.fileName || `File ${index + 1}`}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

            {/* Successful Result */}
            {shouldShowExecutionDetails &&
              currentStatus === 'completed' &&
              result &&
              !hasFailedResult &&
              (() => {
                // Extract structured data for display, handling MCP format
                const displayData =
                  result && typeof result === 'object' && result !== null && 'result' in result && result.result && result.result._meta?.toolResult
                    ? result.result._meta.toolResult // MCP format with structured data in _meta
                    : result && typeof result === 'object' && result !== null && 'result' in result && result.result
                      ? result.result.data?.forUI || result.result // Legacy MCP format
                      : result?.data?.forUI || result; // Legacy format

                const specializedResult = renderSpecializedResult(
                  displayData,
                  toolName,
                  handleGoogleReauth,
                  currentTool.arguments
                );
                if (specializedResult) {
                  // Check if the result contains an error - if so, don't wrap in green success styling
                  const hasError =
                    displayData && typeof displayData === 'object' && displayData.error;

                  if (hasError) {
                    // Return the specialized result without success styling for errors
                    return <div className="rounded p-2">{specializedResult}</div>;
                  } else {
                    // Normal success case - wrap in green styling
                    return specializedResult;
                  }
                } else {
                  const substitutedData = substituteDataVariables(displayData);
                  return (
                    <div className="p-2 bg-green-50 dark:bg-green-900/20 rounded border border-green-200 dark:border-green-800">
                      <div className="text-xs text-green-700 dark:text-green-400 font-mono max-h-96 overflow-y-auto whitespace-pre-wrap">
                        {typeof substitutedData === 'string'
                          ? substitutedData
                          : JSON.stringify(substitutedData, null, 2)}
                      </div>
                    </div>
                  );
                }
              })()}

            {/* Failed Result */}
            {shouldShowExecutionDetails &&
              ((currentStatus === 'completed' && hasFailedResult) || currentStatus === 'failed') &&
              (result || error) &&
              (() => {
                // Extract structured data for display, handling MCP format
                const displayData =
                  result && typeof result === 'object' && result !== null && 'result' in result && result.result && result.result._meta?.toolResult
                    ? result.result._meta.toolResult // MCP format with structured data in _meta
                    : result && typeof result === 'object' && result !== null && 'result' in result && result.result
                      ? result.result.data?.forUI || result.result // Legacy MCP format
                      : result?.data?.forUI || result; // Legacy format

                // Try to render with specialized result renderer first
                if (hasFailedResult) {
                  const specializedResult = renderSpecializedResult(
                    displayData,
                    toolName,
                    handleGoogleReauth,
                    currentTool.arguments
                  );
                  if (specializedResult) {
                    return specializedResult;
                  }
                }

                // Fallback to basic error display
                const substitutedErrorData = hasFailedResult
                  ? substituteDataVariables(displayData)
                  : error;
                return (
                  <div className="p-2 bg-red-50 dark:bg-red-900/20 rounded border border-red-200 dark:border-red-800">
                    <div className="text-xs font-medium text-red-800 dark:text-red-300 mb-1">
                      {hasFailedResult ? 'Result:' : 'Error:'}
                    </div>
                    <div className="text-xs text-red-700 dark:text-red-400 font-mono max-h-32 overflow-y-auto mb-2">
                      {hasFailedResult
                        ? typeof substitutedErrorData === 'string'
                          ? substitutedErrorData
                          : JSON.stringify(substitutedErrorData, null, 2)
                        : error}
                    </div>
                    {hasFailedResult && displayData?.fixTool && isAuthenticating && (
                      <div className="inline-flex items-center px-2 py-1 bg-blue-100 dark:bg-blue-800/20 text-blue-700 dark:text-blue-300 text-xs rounded border border-blue-300 dark:border-blue-700">
                        <Loader2 size={12} className="mr-1 animate-spin" />
                        Authenticating...
                      </div>
                    )}
                  </div>
                );
              })()}
          </div>
        )}
      </div>
    </ToolCard>
  );
});
