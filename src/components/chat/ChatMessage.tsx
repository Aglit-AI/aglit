import React from 'react';
import ReactMarkdown from 'react-markdown';

import remarkGfm from 'remark-gfm';

import { useToolExecutionContext } from '../../contexts/ToolExecutionContext';
import { useOAuth, useToolExecution } from '../../hooks/useTools';
import { useChatStateStore } from '../../stores/chatStateStore';
import { useStreamingStore } from '../../stores/streamingStore';
import { StreamUtils } from '../../stores/utils/streamUtils';
import { Message } from '../types';
import { SystemNote } from './SystemNote';
import { ToolExecutionData, ToolExecutionList } from './ToolExecution';

// Loading animation component
function TypingIndicator() {
  return (
    <div className="flex items-center space-x-1 py-2">
      <div className="flex space-x-1">
        <div className="w-2 h-2 bg-warm-400 dark:bg-dark-surface-400 rounded-full animate-pulse"></div>
        <div
          className="w-2 h-2 bg-warm-400 dark:bg-dark-surface-400 rounded-full animate-pulse"
          style={{ animationDelay: '0.2s' }}
        ></div>
        <div
          className="w-2 h-2 bg-warm-400 dark:bg-dark-surface-400 rounded-full animate-pulse"
          style={{ animationDelay: '0.4s' }}
        ></div>
      </div>
      <span className="text-sm text-warm-500 dark:text-dark-surface-500 ml-2">thinking...</span>
    </div>
  );
}

// Expandable thought process component
function ThoughtProcess({
  content,
  isStreaming = false,
}: {
  content: string;
  isStreaming?: boolean;
}) {
  // Always start expanded, and stay expanded when streaming
  const [isExpanded, setIsExpanded] = React.useState(true);

  // When streaming ends and we have complete content, keep expanded by default
  React.useEffect(() => {
    if (!isStreaming && content.trim()) {
      // Content is complete, keep expanded
      setIsExpanded(true);
    }
  }, [isStreaming, content]);

  if (!content.trim() && !isStreaming) return null;

  // Show "Thoughts" when streaming is done and we have content
  const showThoughts = !isStreaming && content.trim();

  return (
    <div className="mb-3 bg-warm-50 dark:bg-dark-surface-100 border border-warm-200 dark:border-dark-surface-300 rounded-md shadow-sm">
      <div className="px-3 py-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-1.5">
            <svg
              width="12"
              height="12"
              viewBox="0 0 12 12"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              className="opacity-60"
            >
              <path
                d="M6 1C4.34 1 3 2.34 3 4C3 5.31 3.84 6.44 5 6.82V7.5C5 7.78 5.22 8 5.5 8H6.5C6.78 8 7 7.78 7 7.5V6.82C8.16 6.44 9 5.31 9 4C9 2.34 7.66 1 6 1ZM6 2C7.11 2 8 2.89 8 4C8 5.11 7.11 6 6 6C4.89 6 4 5.11 4 4C4 2.89 4.89 2 6 2ZM4.5 9C4.22 9 4 9.22 4 9.5C4 9.78 4.22 10 4.5 10H7.5C7.78 10 8 9.78 8 9.5C8 9.22 7.78 9 7.5 9H4.5ZM3.5 10.5C3.22 10.5 3 10.72 3 11C3 11.28 3.22 11.5 3.5 11.5H8.5C8.78 11.5 9 11.28 9 11C9 10.72 8.78 10.5 8.5 10.5H3.5Z"
                fill="currentColor"
                className="text-warm-400 dark:text-dark-surface-400"
              />
            </svg>
            <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
              {showThoughts ? 'Thoughts' : 'Thinking'}
            </span>
            {isStreaming && (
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
          </div>
          {showThoughts && (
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

        {(isExpanded || isStreaming) && (
          <div className="mt-2 pt-2 border-t border-warm-200 dark:border-dark-surface-300">
            <div className="text-xs text-warm-800 dark:text-dark-surface-700 whitespace-pre-wrap leading-relaxed">
              {content.trim() || (isStreaming ? '' : 'No thoughts to display')}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface ChatMessageProps {
  message: Message;
  className?: string;
  isBrowserActive?: boolean;
  onApproveAction?: (actionId: string, approvalType: 'once') => void;
  onRejectAction?: (actionId: string, feedback?: string) => void;
  chatId?: string;
}

// Helper function to check if tool results already exist for THIS SPECIFIC MESSAGE
function checkIfToolResultsExist(
  chatId: string,
  messageId: string,
  toolCalls: Array<{ name: string; arguments: Record<string, unknown> }>
): boolean {
  const { chats } = useChatStateStore.getState();
  const chat = chats.find(c => c.id === chatId);
  if (!chat) {
    console.log(`🔧 checkIfToolResultsExist: Chat ${chatId} not found`);
    return false;
  }

  console.log(`🔧 checkIfToolResultsExist: Chat has ${chat.messages.length} messages`);

  // Find this specific message in the chat
  const currentMessage = chat.messages.find(msg => msg.id === messageId);
  if (!currentMessage) {
    console.log(`🔧 checkIfToolResultsExist: Message ${messageId} not found in chat`);
    return false;
  }

  // Find the index of this message
  const messageIndex = chat.messages.indexOf(currentMessage);
  console.log(`🔧 checkIfToolResultsExist: Message found at index ${messageIndex}`);

  // Look for tool results that come AFTER this message (indicating these tools were already executed)
  const subsequentMessages = chat.messages.slice(messageIndex + 1);
  const toolResultsMessages = subsequentMessages.filter(
    msg => msg.role === 'user' && msg.isHiddenFromUser && msg.content.includes('[TOOL RESULTS]')
  );

  console.log(
    `🔧 checkIfToolResultsExist: Found ${toolResultsMessages.length} tool result messages after this message`
  );

  if (toolResultsMessages.length === 0) return false;

  // Check if all our specific tool calls have results in the chat history
  const toolNames = toolCalls.map(call => call.name);
  console.log(`🔧 checkIfToolResultsExist: Looking for tools: ${toolNames.join(', ')}`);

  const hasResults = toolNames.every(toolName => {
    const found = toolResultsMessages.some(msg => msg.content.includes(toolName));
    console.log(`🔧 checkIfToolResultsExist: Tool ${toolName} has results: ${found}`);
    return found;
  });

  console.log(`🔧 checkIfToolResultsExist: All tools have results: ${hasResults}`);
  return hasResults;
}

// Helper function to add tool execution results to conversation history as a separate message
async function addToolResultsToConversation(chatId: string, executedActions: ToolExecutionData[]) {
  const { addMessageToChat } = useChatStateStore.getState();

  console.log(
    '🔧 [TOOL-RESULTS] Processing tool results for chat:',
    chatId,
    'actions:',
    executedActions
  );

  // Create a summary of all tool execution results
  const toolResults = executedActions
    .map(action => {
      const toolName = action.tool || action.name || 'unknown_tool';

      // Get the latest result and error from the action (these should have been updated after execution)
      const result = action.result || action.executionResult;
      const error = action.error || action.executionError;

      if (error) {
        return `❌ ${toolName}: ${error}`;
      } else if (result) {
        // Format result in a concise way for the AI model, but truncate if too large
        let resultStr =
          typeof result === 'object' ? JSON.stringify(result, null, 2) : String(result);

        // Truncate very long results to avoid overwhelming the context
        if (resultStr.length > 1000) {
          resultStr = resultStr.substring(0, 1000) + '... (truncated)';
        }

        return `✅ ${toolName}: ${resultStr}`;
      } else {
        return `✅ ${toolName}: completed successfully`;
      }
    })
    .join('\n\n');

  // Add tool results as a USER message (not system) so it's definitely included in context
  // This acts as if the user is providing the tool results back to the AI
  const toolResultMessage: Message = {
    role: 'user',
    content: `[TOOL RESULTS]\n\n${toolResults}\n\n[/TOOL RESULTS]`,
    isHiddenFromUser: true, // Hide from UI but keep for AI context
    timestamp: new Date().toISOString(),
    id: `tool_results_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
  };

  console.log('🔧 [TOOL-RESULTS] Adding tool results as user message to conversation:', {
    chatId,
    toolCount: executedActions.length,
    messageContent: toolResultMessage.content.substring(0, 200) + '...',
  });

  await addMessageToChat(chatId, toolResultMessage);
}

export function ChatMessage({
  message,
  className = '',
  isBrowserActive = false,
  onApproveAction,
  onRejectAction,
  chatId,
}: ChatMessageProps) {
  // *** IMPORTANT: ALL HOOKS MUST BE CALLED BEFORE ANY EARLY RETURNS ***
  const { updateToolInMessages, getToolStatus, getToolResult, approveTool, rejectTool } =
    useToolExecutionContext();
  const { startAuth } = useOAuth();
  const { executeTool } = useToolExecution();

  // Extract think content and summary from message (use rawContent if available)
  const extractThinkContent = React.useCallback((message: Message) => {
    const content = message.rawContent || message.content;
    const thinkRegex = /<think>([\s\S]*?)<\/think>/g;
    let match;
    let thinkContent = '';

    while ((match = thinkRegex.exec(content)) !== null) {
      thinkContent += match[1].trim() + '\n\n';
    }

    // Also handle incomplete think tags (for streaming)
    const incompleteThinkRegex = /<think>([\s\S]*)$/;
    const incompleteMatch = incompleteThinkRegex.exec(content);
    if (incompleteMatch && !content.includes('</think>')) {
      thinkContent += incompleteMatch[1].trim();
    }

    return thinkContent.trim();
  }, []);

  // Check if message is currently in thinking state (has incomplete think tags OR is loading with no content yet)
  const isThinking = React.useMemo(() => {
    const content = message.rawContent || message.content;
    // If we have incomplete think tags, we're still thinking (even if not loading)
    if (content.includes('<think>') && !content.includes('</think>')) {
      console.log('🤔 Message showing thinking box due to incomplete think tags:', {
        content: content.substring(0, 100),
        isLoading: message.isLoading,
      });
      return true;
    }

    if (message.isLoading) {
      // If we're loading but have no content yet, assume we'll be thinking
      if (!content.trim()) {
        console.log('🤔 Message showing thinking box due to loading with no content:', {
          isLoading: message.isLoading,
          hasContent: !!content.trim(),
        });
        return true;
      }
    }
    return false;
  }, [message.content, message.rawContent, message.isLoading]);

  const handleApproveAction = React.useCallback(
    async (actionId: string, approvalType: 'once') => {
      console.log(`🔐 [APPROVAL-DEBUG] ===== APPROVAL STARTED for ${actionId} =====`);
      console.log(`🔐 [APPROVAL-DEBUG] Current timestamp: ${Date.now()}`);
      const targetChatId = chatId || 'default';

      // Find the action in the dynamically parsed tools from message content
      const rawContent = message.rawContent || message.content;
      const toolCalls = StreamUtils.parseToolCallsFromText(rawContent);
      const tools = StreamUtils.createActionProposals(toolCalls);
      const action = tools.find(a => a.id === actionId);
      if (!action) {
        console.error('Action not found:', actionId);
        return;
      }

      // Mark this tool as approved (don't execute yet)
      console.log(
        `🔐 [APPROVAL-DEBUG] Calling approveTool for ${actionId} in chat ${targetChatId}`
      );
      approveTool(actionId, targetChatId);

      // Check immediately if it was approved
      const immediateStatus = getToolStatus(actionId, targetChatId);
      console.log('🔍 DEBUG: Status after approval call:', immediateStatus);

      // Check if all actions in this message are now approved (use the same parsed tools)
      const systemToolsToIgnore = ['prompt_user', 'conversation_complete'];
      const visibleActions = tools.filter(a => {
        const toolName = a.tool || '';
        return !systemToolsToIgnore.includes(toolName);
      });

      console.log(
        `🔐 [MULTI-ACTION-DEBUG] Checking approval status for all ${visibleActions.length} actions`
      );

      // Check approval status of all visible actions
      const allApproved = visibleActions.every(a => {
        const status = getToolStatus(a.id, targetChatId);
        console.log(`🔐 [MULTI-ACTION-DEBUG] Tool ${a.id} status: ${status}`);
        return status === 'approved';
      });

      if (allApproved) {
        console.log(
          `🔐 [MULTI-ACTION-DEBUG] ✅ ALL ACTIONS APPROVED! Executing all ${visibleActions.length} actions`
        );

        // Execute all approved actions directly using executeTool
        for (const actionToExecute of visibleActions) {
          try {
            // Check if this specific tool has already been executed by looking for existing results
            const { chats } = useChatStateStore.getState();
            const chat = chats.find(c => c.id === targetChatId);
            if (chat) {
              const toolResultsMessages = chat.messages.filter(
                msg =>
                  msg.role === 'user' &&
                  msg.isHiddenFromUser &&
                  msg.content.includes('[TOOL RESULTS]') &&
                  msg.content.includes(actionToExecute.tool)
              );

              if (toolResultsMessages.length > 0) {
                console.log(
                  `🚫 Skipping re-execution of ${actionToExecute.tool} - already executed`
                );
                continue; // Skip this action, it's already been executed
              }
            }

            console.log(
              `🔐 [EXECUTION-DEBUG] About to execute tool: ${actionToExecute.tool} for action ${actionToExecute.id}`
            );
            console.log(`🔐 [EXECUTION-DEBUG] Action details:`, actionToExecute);

            // Use executeTool directly instead of executeAction wrapper
            const response = await executeTool(
              actionToExecute.tool,
              actionToExecute.arguments,
              'default-user',
              'executive-assistant-default',
              getProviderForTool(actionToExecute.tool)
            );

            console.log(`🔐 [EXECUTION-DEBUG] Tool execution response:`, response);
            console.log(`🔐 [EXECUTION-DEBUG] Response structure:`, {
              success: response.success,
              hasData: 'data' in response,
              data: response.data,
              dataType: typeof response.data,
              dataKeys: response.data ? Object.keys(response.data) : 'no data',
              fullResponse: JSON.stringify(response, null, 2),
            });

            if (!response.success) {
              console.error(
                `🔐 [EXECUTION-DEBUG] ❌ Tool ${actionToExecute.tool} failed:`,
                response.error
              );
              // Update tool state to show error
              updateToolInMessages(targetChatId, actionToExecute.id, {
                status: 'failed',
                error: response.error,
                endTime: new Date(),
              });
              continue;
            }

            const result = response.data;
            console.log(
              `🔐 [EXECUTION-DEBUG] ✅ Tool ${actionToExecute.tool} completed successfully for action ${actionToExecute.id}`
            );
            console.log(`🔐 [EXECUTION-DEBUG] Extracted result:`, {
              result,
              resultType: typeof result,
              isArray: Array.isArray(result),
              length: Array.isArray(result) ? result.length : undefined,
              resultStringified: JSON.stringify(result, null, 2),
            });

            // Update tool state to show completion
            const updateData = {
              status: 'completed' as const,
              result: result,
              endTime: new Date(),
            };
            console.log(`🔐 [EXECUTION-DEBUG] Updating tool state with:`, {
              toolId: actionToExecute.id,
              updateData,
              updateDataStringified: JSON.stringify(updateData, null, 2),
            });
            updateToolInMessages(targetChatId, actionToExecute.id, updateData);

            console.log(`🔐 [EXECUTION-DEBUG] Tool result stored for action ${actionToExecute.id}`);
          } catch (error: unknown) {
            console.error(`🔐 [EXECUTION-DEBUG] ❌ Action ${actionToExecute.id} failed:`, error);
            // Update tool state to show error
            updateToolInMessages(targetChatId, actionToExecute.id, {
              status: 'failed',
              error: error instanceof Error ? error.message : String(error),
              endTime: new Date(),
            });
          }
        }

        console.log(
          `🔐 [MULTI-ACTION-DEBUG] ✅ ALL ACTIONS EXECUTED! Adding tool results to conversation`
        );

        // Add tool execution results to the conversation history so the AI model can see them
        await addToolResultsToConversation(targetChatId, visibleActions);
      } else {
        console.log(`🔐 [MULTI-ACTION-DEBUG] ⏳ Waiting for more approvals...`);
      }
    },
    [chatId, approveTool, executeTool, getToolStatus, message]
  );

  const handleRejectAction = React.useCallback(
    (actionId: string, feedback?: string) => {
      const targetChatId = chatId || 'default';

      // Mark as rejected
      rejectTool(actionId, targetChatId, feedback);

      if (feedback) {
        console.log('Tool rejected with feedback:', actionId, feedback);
        // In a full implementation, you might send this feedback to the AI
      }
    },
    [rejectTool, chatId]
  );

  // Get think content (moved after all hooks)
  const thinkContent = extractThinkContent(message);

  // Check if this is an OAuth error message and extract OAuth details
  const oauthErrorMatch = message.content.match(/"providerId":\s*"([^"]+)"/);
  const isOAuthError =
    message.content.includes('"error": "SCOPE_REQUIRED"') ||
    message.content.includes('Authentication required:') ||
    (message.content.includes('SCOPE_REQUIRED') && message.content.includes('success": false'));

  // Extract provider ID for OAuth flow
  const providerId = oauthErrorMatch ? oauthErrorMatch[1] : 'google';

  // Trigger OAuth flow when OAuth error is detected (only once per message)
  React.useEffect(() => {
    if (isOAuthError && !message.isLoading && !message.oauthTriggered) {
      console.log(
        `🔐 OAuth error detected in message, triggering authentication for ${providerId}`
      );

      // Mark this message as having triggered OAuth to prevent repeated attempts
      message.oauthTriggered = true;

      // Start OAuth flow
      startAuth(providerId, 'default-user')
        .then(authUrl => {
          console.log(`🔐 OAuth flow started for ${providerId}:`, authUrl);
        })
        .catch(error => {
          console.error(`🔐 Failed to start OAuth flow for ${providerId}:`, error);
        });
    }
  }, [isOAuthError, message.isLoading, providerId, startAuth, message]);

  // *** ALL HOOKS ARE NOW CALLED - CONDITIONAL RETURNS CAN START HERE ***

  // Handle system notes (including tool validation)
  if (message.role === 'system' && message.isSystemValidation) {
    return <SystemNote message={message.content} className={className} />;
  }

  const isUser = message.role === 'user';
  if (isUser) {
    // Right-aligned black bubble for user messages
    return (
      <div className={`flex justify-end ${className}`}>
        <div className="max-w-[75%] bg-black text-white rounded-2xl rounded-tr-md px-4 py-2 shadow-md">
          <div className="markdown-content">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
          </div>
        </div>
      </div>
    );
  }

  // Assistant message (left, existing styling with conditional error styling)
  return (
    <div
      className={`${isOAuthError ? 'text-red-800 dark:text-red-200' : 'text-warm-900 dark:text-dark-bg-800'} ${className}`}
    >
      <div
        className={`text-xs uppercase tracking-wide opacity-60 mb-1 ${isOAuthError ? 'text-red-600 dark:text-red-400' : ''}`}
      >
        {isOAuthError ? 'authentication required' : 'assistant'}
      </div>

      {/* Show thought process - expanded when thinking/streaming, collapsible when done */}
      {(thinkContent || isThinking) && (
        <ThoughtProcess content={thinkContent} isStreaming={isThinking} />
      )}

      {/* Show loading animation only if message is loading and we're not showing thinking box */}
      {message.isLoading && !(thinkContent || isThinking) ? (
        <TypingIndicator />
      ) : !message.isLoading ? (
        <div
          className={`markdown-content ${isOAuthError ? 'bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-800/30 rounded-lg p-3' : ''}`}
        >
          {(() => {
            // Clean content by removing think tags and tool_call blocks
            const cleanContent = message.content
              .replace(/<think>[\s\S]*?<\/think>/g, '') // Remove complete think tags
              .replace(/<think>[\s\S]*$/g, '') // Remove incomplete think tags
              .replace(/<\/think>/g, '') // Remove any lingering closing tags
              .replace(/```tool_call\s*\n[\s\S]*?\n```/g, '') // Remove tool call blocks
              .trim();

            const contentToRender = cleanContent;

            // Always render as regular markdown - no tool parsing
            // Tool calls are handled by action proposals only
            const textColor = isOAuthError
              ? 'text-red-800 dark:text-red-200'
              : 'text-warm-900 dark:text-dark-bg-800';
            const markdownComponents = {
              h1: ({ children }) => (
                <h1 className={`text-2xl font-semibold tracking-tight mb-2 mt-4 ${textColor}`}>
                  {children}
                </h1>
              ),
              h2: ({ children }) => (
                <h2 className={`text-xl font-semibold tracking-tight mb-2 mt-3 ${textColor}`}>
                  {children}
                </h2>
              ),
              h3: ({ children }) => (
                <h3 className={`text-lg font-medium tracking-tight mb-2 mt-2 ${textColor}`}>
                  {children}
                </h3>
              ),
              p: ({ children }) => <p className="mb-2 leading-relaxed text-[15px]">{children}</p>,
              ul: ({ children }) => (
                <ul className="list-disc list-inside mb-2 space-y-1">{children}</ul>
              ),
              ol: ({ children }) => (
                <ol className="list-decimal list-inside mb-2 space-y-1">{children}</ol>
              ),
              li: ({ children }) => <li className="ml-2">{children}</li>,
              blockquote: ({ children }) => (
                <blockquote className="border-l-4 border-warm-400 dark:border-dark-surface-400 pl-4 italic text-warm-600 dark:text-dark-surface-600 mb-2">
                  {children}
                </blockquote>
              ),
              code: ({ children, className }) => {
                const isInline = !className;

                // Filter out tool_call code blocks since we handle them as action proposals
                if (className && className.includes('tool_call')) {
                  return null;
                }

                // Filter out empty code blocks
                if (
                  !children ||
                  (typeof children === 'string' && children.trim() === '') ||
                  (Array.isArray(children) &&
                    children.every(child => typeof child === 'string' && child.trim() === ''))
                ) {
                  return null;
                }

                return isInline ? (
                  <code className="bg-warm-200 dark:bg-dark-surface-200 px-1.5 py-0.5 rounded text-[13px] font-mono text-warm-800 dark:text-dark-bg-800">
                    {children}
                  </code>
                ) : (
                  <pre className="bg-warm-200 dark:bg-dark-surface-200 p-4 rounded-xl overflow-x-auto mb-3">
                    <code className="text-[13px] font-mono text-warm-800 dark:text-dark-bg-800">
                      {children}
                    </code>
                  </pre>
                );
              },
              pre: ({ children }) => {
                // Filter out empty pre blocks
                if (
                  !children ||
                  (typeof children === 'string' && children.trim() === '') ||
                  (Array.isArray(children) &&
                    children.every(child => typeof child === 'string' && child.trim() === ''))
                ) {
                  return null;
                }
                return <pre>{children}</pre>;
              },
              a: ({ children, href }) => (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent-yellow-dark hover:text-accent-yellow underline"
                >
                  {children}
                </a>
              ),
              strong: ({ children }) => (
                <strong className={`font-semibold ${textColor}`}>{children}</strong>
              ),
              em: ({ children }) => <em className="italic">{children}</em>,
              table: ({ children }) => (
                <div className="overflow-x-auto mb-2">
                  <table className="min-w-full border border-warm-300 dark:border-dark-surface-400 rounded-lg">
                    {children}
                  </table>
                </div>
              ),
              thead: ({ children }) => (
                <thead className="bg-warm-200 dark:bg-dark-surface-200">{children}</thead>
              ),
              tbody: ({ children }) => <tbody>{children}</tbody>,
              tr: ({ children }) => (
                <tr className="border-b border-warm-300 dark:border-dark-surface-400">
                  {children}
                </tr>
              ),
              th: ({ children }) => (
                <th className="px-3 py-2 text-left font-medium text-warm-900 dark:text-dark-bg-800">
                  {children}
                </th>
              ),
              td: ({ children }) => <td className="px-3 py-2">{children}</td>,
              hr: () => <hr className="border-warm-300 dark:border-dark-surface-400 my-4" />,
            };

            return (
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                {contentToRender}
              </ReactMarkdown>
            );
          })()}
        </div>
      ) : null}

      {/* Parse and render tool calls from message content */}
      {(() => {
        const rawContent = message.rawContent || message.content;
        const toolCalls = StreamUtils.parseToolCallsFromText(rawContent);

        if (toolCalls.length > 0) {
          // Check if tool results already exist in chat history
          const toolResultsExist = checkIfToolResultsExist(
            chatId || 'default',
            message.id || '',
            toolCalls
          );

          console.log(
            `🔧 Tool prevention check: found ${toolCalls.length} tool calls, results exist: ${toolResultsExist}`
          );

          if (toolResultsExist) {
            console.log(
              `🔧 Preventing tool UI for tools: ${toolCalls.map(call => call.name).join(', ')}`
            );
            // Don't show tool execution UI if results already exist
            return null;
          }

          const tools = StreamUtils.createActionProposals(toolCalls);
          return (
            <div className="mt-4">
              <ToolExecutionList
                tools={tools}
                onApprove={handleApproveAction}
                onReject={handleRejectAction}
                chatId={chatId}
                showAsProposals={true}
              />
            </div>
          );
        }
        return null;
      })()}
    </div>
  );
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
