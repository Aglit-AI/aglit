import React from 'react';

import { CheckCircle, Clock, Loader2, XCircle } from 'lucide-react';
import { ToolExecutionResponse } from '../../../shared/types/api';

import { useOAuth, useToolExecution } from '../../hooks/useTools';
import { useGetAgent } from '../../hooks/useAgents';
import { useChatStateStore } from '../../stores/chatStateStore';
import { useMessageStore } from '../../stores/messageStore';
import { getFriendlyName, getToolIcon } from '../../utils/toolsDisplay';
import { ToolCard } from '../tools/ui';
import { getActionConfig } from './types/actionTypes';
import { createGoogleReauthHandler } from './utils/authUtils';
import { renderSpecializedResult } from './utils/resultRenderers';
import { AgentId, Message } from '../../../shared/types/message-types';
import { StreamUtils } from '../../stores/utils/streamUtils';
import { ProposedTool } from './ToolProposal';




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
  const executionStarted = React.useRef(false);

  // Get agent ID from chat state
  const { chats } = useChatStateStore();
  const chat = chats.find(c => c.id === chatId);
  const agentId = chat?.agentId;

  // ToolExecutionContext only handles auto-approval tracking now
  const { startAuth, waitForAuth } = useOAuth();
  const { executeTool } = useToolExecution();
  const { data: agentConfig } = useGetAgent(agentId || '');

  // Parse tool from message if not provided directly
  const parsedTool = React.useMemo(() => {
    if (tool) return tool;
    if (!message) return null;

    const rawContent = message.rawContent || message.content || '';
    const toolCalls = StreamUtils.parseToolCallsFromText(rawContent);
    if (toolCalls.length > 0) {
      const actionProposals = StreamUtils.createActionProposals(toolCalls);
      return actionProposals[0] || null;
    }
    return null;
  }, [tool, message]);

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

  // Handle tool approval
  const handleApproveAction = React.useCallback(
    async (actionId: string, approvalType: 'once'): Promise<ToolExecutionResponse> => {
      const targetChatId = chatId || 'default';

      try {
        // Mark as executing
        executionStarted.current = true;
        setToolResult(null);

        // Use executeTool directly to execute the specific action
        const response = await executeTool(
          currentTool?.tool || currentTool?.id || '',
          currentTool?.arguments || {},
          'default-user',
          'executive-assistant-default',
          currentTool?.provider || 'unknown',
          targetChatId
        );

        // Store the result directly in state
        setToolResult(response);

        return response;
      } catch (error: unknown) {
        console.error('Tool execution error:', error);
        const errorResponse = {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to execute tool',
          executionId: currentTool?.id || actionId
        } as ToolExecutionResponse;
        setToolResult(errorResponse);
        return errorResponse;
      }
    },
    [chatId, executeTool, currentTool]
  );

  // Handle tool rejection
  const handleRejectAction = React.useCallback(
    (actionId: string, feedback?: string) => {
      console.log('Tool rejected:', actionId, feedback);
      if (feedback) {
        console.log('Tool rejected with feedback:', actionId, feedback);
        // In a full implementation, you might send this feedback to the AI
      }
    },
    []
  );

  // Enhanced status determination
  const currentStatus = React.useMemo(() => {
    if (!currentTool) return 'pending';

    // If execution has started but no result yet, show executing
    if (executionStarted.current && !toolResult) {
      return 'executing';
    }

    // If we have a result, determine success/failure
    if (toolResult) {
      // Check if result indicates failure
      if (toolResult.error || (typeof toolResult === 'object' && toolResult.success === false)) {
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
    const hasFailedResult = toolResult && typeof toolResult === 'object' && toolResult.success === false;
    const fixToolData = hasFailedResult ? toolResult.fixTool : null;

    if (fixToolData && !hasTriggeredFix && !isAuthenticating) {
      setHasTriggeredFix(true);
      handleFixTool();
    }
  }, [toolResult, hasTriggeredFix, isAuthenticating, handleFixTool, currentTool]);


  // Auto-execution for this single tool
  React.useEffect(() => {
    if (!chatId || !agentConfig || !currentTool) {
      return;
    }

    const toolName = currentTool.tool || currentTool.id || '';

    // Check if this specific execution ID was already processed
    const executedMessage = chat?.messages.find(message =>
      message.isHiddenFromUser && message.id === currentTool.id
    );

    if (executedMessage) {
      // Load the result from chat history
      try {
        const result = JSON.parse(executedMessage.content);
        setToolResult(result);
      } catch (error) {
        console.error('Failed to parse execution result from chat history:', error);
        setToolResult({ error: 'Failed to parse execution result' });
      }
      return;
    }

    const shouldAutoExecute = agentConfig.autoExecuteTools?.[toolName] === true;

    if (shouldAutoExecute && !executionStarted.current) {
      // Execute the tool directly
      handleApproveAction(currentTool.id, 'once').then(async response => {
        // Store the execution result in chat history for UI updates
        if (response && chatId) {
          const toolResultContent = JSON.stringify(response, null, 2);

          await useMessageStore.getState().sendMessage({
            content: toolResultContent,
            chatId: chatId,
            type: 'tool',
            from: { id: 'system' as const, name: 'System' },
            to: { id: (agentId || 'executive-assistant-default') as AgentId, name: 'Assistant' },
            isHiddenFromUser: true,
            id: `${currentTool.id}_result`,
          });
        }
      });
    }
  }, [chatId, agentConfig, currentTool, chat?.messages, handleApproveAction, agentId]);

  // Early return after all hooks
  if (!currentTool) return null;

  // Get tool name with legacy compatibility
  const toolName = currentTool.tool || currentTool.id || '';

  const actionConfig = getActionConfig(toolName);
  const result = toolResult;
  const error = toolResult?.error;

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
        return shouldShowAsProposalComputed ? 'Awaiting approval' : 'Preparing to execute...';
      case 'executing':
        return 'Processing...';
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
      const start = toolData.startTime instanceof Date ? toolData.startTime : new Date(toolData.startTime);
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
    <ToolCard className={`mb-3 ${className} w-1/2`} flexGrow={isInlineLayout}>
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
              className={`text-warm-500 dark:text-dark-surface-500 hover:text-warm-700 dark:hover:text-dark-surface-700 transform transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''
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
                <actionConfig.previewComponent arguments={currentTool.arguments} />
                <br />
              </>
            )}

            {/* Always show parameters for completed/failed tools (but not during approval to avoid duplication) */}
            {!shouldShowApprovalUI && Object.keys(currentTool.arguments).length > 0 && (
              <>
                <actionConfig.previewComponent arguments={currentTool.arguments} />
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
                          };

                          await useChatStateStore.getState().addMessageToChat(chatId, resultMessage);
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
            {/* Successful Result */}
            {shouldShowExecutionDetails &&
              currentStatus === 'completed' &&
              result &&
              !hasFailedResult &&
              (() => {
                // Extract forUI data for display, fallback to full result for backward compatibility
                const displayData = result?.data?.forUI || result;
                
                const specializedResult = renderSpecializedResult(
                  displayData,
                  toolName,
                  handleGoogleReauth,
                  currentTool.arguments
                );
                if (specializedResult) {
                  // Check if the result contains an error - if so, don't wrap in green success styling
                  const hasError = displayData && typeof displayData === 'object' && displayData.error;

                  if (hasError) {
                    // Return the specialized result without success styling for errors
                    return <div className="rounded p-2">{specializedResult}</div>;
                  } else {
                    // Normal success case - wrap in green styling
                    return specializedResult;
                  }
                } else {
                  return (
                    <div className="p-2 bg-green-50 dark:bg-green-900/20 rounded border border-green-200 dark:border-green-800">
                      <div className="text-xs text-green-700 dark:text-green-400 font-mono max-h-32 overflow-y-auto">
                        {typeof displayData === 'string' ? displayData : JSON.stringify(displayData, null, 2)}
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
                // Extract forUI data for display, fallback to full result for backward compatibility
                const displayData = result?.data?.forUI || result;
                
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
                return (
                  <div className="p-2 bg-red-50 dark:bg-red-900/20 rounded border border-red-200 dark:border-red-800">
                    <div className="text-xs font-medium text-red-800 dark:text-red-300 mb-1">
                      {hasFailedResult ? 'Result:' : 'Error:'}
                    </div>
                    <div className="text-xs text-red-700 dark:text-red-400 font-mono max-h-32 overflow-y-auto mb-2">
                      {hasFailedResult
                        ? typeof displayData === 'string'
                          ? displayData
                          : JSON.stringify(displayData, null, 2)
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