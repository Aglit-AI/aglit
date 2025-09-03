import React, { useMemo } from 'react';

import { CheckCircle, Clock, Loader2, XCircle } from 'lucide-react';

import { useToolExecutionContext } from '../../contexts/ToolExecutionContext';
import { useAgents } from '../../hooks/useAgents';
import { useOAuth } from '../../hooks/useTools';
import { useActionPreferencesStore } from '../../stores/actionPreferencesStore';
import { useChatStateStore } from '../../stores/chatStateStore';
import { useMessageStore } from '../../stores/messageStore';
import { StreamUtils } from '../../stores/utils/streamUtils';
import { getFriendlyName, getToolIcon } from '../../utils/toolsDisplay';
import { ToolCard } from '../tools/ui';
import { getActionConfig } from './types/actionTypes';
import { createGoogleReauthHandler } from './utils/authUtils';
import { renderSpecializedResult } from './utils/resultRenderers';


// Helper function to format tool results for AI continuation
function formatToolResultForAI(
  toolName: string,
  args: Record<string, any>,
  result: any
): string {
  switch (toolName) {
    case 'google_drive_list': {
      // Handle wrapped backend response format
      const files = result && typeof result === 'object' && result.success === true && Array.isArray(result.data)
        ? result.data
        : Array.isArray(result) ? result : null;

      if (files && files.length > 0) {
        const filesList = files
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
        const moreText = files.length > 5 ? `\n... and ${files.length - 5} more files` : '';
        return `Tool execution result for ${toolName}:\n\nFound ${files.length} file(s):\n${filesList}${moreText}\n\nPlease present this information to the user in a helpful way. Include the Google Drive links so users can directly access the files.`;
      }
      return `Tool execution result for ${toolName}:\n\nNo files found. Please let the user know.`;
    }
    default: {
      return `Tool execution result for ${toolName}:\n\nResult: ${JSON.stringify(result)}\n\nPlease continue with your response.`;
    }
  }
}

// Helper function to check if a tool has already been executed in this chat
function checkIfToolAlreadyExecutedInChat(chatId: string, toolName: string): boolean {
  const { chats } = useChatStateStore.getState();
  const chat = chats.find(c => c.id === chatId);
  if (!chat) return false;

  // Look for tool results messages that contain this specific tool name
  const toolResultsMessages = chat.messages.filter(
    msg => msg.role === 'user' && msg.isHiddenFromUser && msg.content.includes(toolName)
  );

  const hasResults = toolResultsMessages.length > 0;
  console.log(
    `🔧 Auto-exec check for ${toolName}: found ${toolResultsMessages.length} result messages`
  );
  return hasResults;
}

export interface ToolExecutionData {
  id: string;
  tool?: string;
  description?: string;
  arguments: Record<string, unknown>;
  reasoning?: string;
  timestamp?: number;
  executionResult?: any;
  executionError?: string;
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string;
  startTime?: Date;
  endTime?: Date;
  name?: string; // alias for tool
  status?: 'pending' | 'executing' | 'completed' | 'failed' | 'requires_auth'; // alias for status
  result?: any; // alias for executionResult
  error?: string; // alias for executionError
}

interface ToolExecutionProps {
  tool: ToolExecutionData;
  onApprove?: (actionId: string, approvalType: 'once') => void;
  onReject?: (actionId: string, feedback?: string) => void;
  className?: string;
  chatId?: string;
  showAsProposal?: boolean; // If true, show approval UI regardless of status
  isInlineLayout?: boolean; // If true, use flexible width for inline display
}

export function ToolExecution({
  tool,
  onApprove,
  onReject,
  className = '',
  chatId,
  showAsProposal = false,
  isInlineLayout = false,
}: ToolExecutionProps) {
  const [rejectionFeedback, setRejectionFeedback] = React.useState('');
  const [showFeedback, setShowFeedback] = React.useState(false);
  const [isExpanded, setIsExpanded] = React.useState(true);
  const [isAuthenticating, setIsAuthenticating] = React.useState(false);
  const [hasTriggeredFix, setHasTriggeredFix] = React.useState(false);
  const { getToolStatus, getToolResult, getToolError } = useToolExecutionContext();
  const { preferredEmailProvider, setPreferredEmailProvider } = useActionPreferencesStore();
  const { startAuth, waitForAuth } = useOAuth();

  // Determine the actual status to display
  const currentStatus: 'pending' | 'executing' | 'completed' | 'failed' | 'approved' | 'rejected' =
    tool.status === 'executing'
      ? 'executing'
      : tool.status === 'completed'
        ? 'completed'
        : tool.status === 'failed'
          ? 'failed'
          : tool.approvalStatus === 'approved'
            ? 'approved'
            : tool.approvalStatus === 'rejected'
              ? 'rejected'
              : (getToolStatus(tool.id, chatId || 'default') as
                | 'pending'
                | 'approved'
                | 'rejected'
                | 'executing'
                | 'completed'
                | 'failed') || 'pending';

  // Get tool name with legacy compatibility
  const toolName = tool.tool || tool.id || '';

  const actionConfig = getActionConfig(toolName);
  const isEmailSendAction = actionConfig.type === 'email_send';

  const getStatusIcon = () => {
    const hasFailedResult =
      tool.executionResult &&
      typeof tool.executionResult === 'object' &&
      tool.executionResult.success === false;

    switch (currentStatus) {
      case 'pending':
        return showAsProposal ? null : (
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
      case 'approved':
        return <CheckCircle className="text-green-600 dark:text-green-400" size={12} />;
      case 'rejected':
        return <XCircle className="text-red-600 dark:text-red-400" size={12} />;
      default:
        return null;
    }
  };

  const getStatusText = () => {
    const hasFailedResult =
      tool.executionResult &&
      typeof tool.executionResult === 'object' &&
      tool.executionResult.success === false;

    switch (currentStatus) {
      case 'pending':
        return showAsProposal ? 'Awaiting approval' : 'Preparing to execute...';
      case 'executing':
        return 'Processing...';
      case 'completed':
        if (hasFailedResult) {
          return 'Failed';
        }
        return 'Completed';
      case 'failed':
        return 'Failed';
      case 'approved':
        return 'Approved';
      case 'rejected':
        return 'Rejected';
      default:
        return '';
    }
  };

  const getDuration = () => {
    if (!tool.startTime) return null;

    try {
      const start = tool.startTime instanceof Date ? tool.startTime : new Date(tool.startTime);
      const end = tool.endTime
        ? tool.endTime instanceof Date
          ? tool.endTime
          : new Date(tool.endTime)
        : new Date();

      const duration = end.getTime() - start.getTime();
      return duration < 1000 ? `${duration}ms` : `${(duration / 1000).toFixed(1)}s`;
    } catch (error) {
      console.error('Error calculating duration:', error);
      return null;
    }
  };

  const handleReject = () => {
    if (onReject) {
      onReject(tool.id, rejectionFeedback);
      setRejectionFeedback('');
      setShowFeedback(false);
    }
  };

  const handleFixTool = async () => {
    const fixTool = tool.executionResult?.fixTool;
    if (!fixTool) return;

    try {
      switch (fixTool.type) {
        case 'restart_auth':
          console.log(`🔐 Starting authentication for ${fixTool.providerId}`);
          setIsAuthenticating(true);

          await startAuth(fixTool.providerId, 'default-user');
          console.log(`🔐 Waiting for authentication to complete...`);
          await waitForAuth(fixTool.providerId, 'default-user');
          console.log(`✅ Authentication completed successfully`);

          setIsAuthenticating(false);
          break;
        case 'api_key':
          console.log('API key prompt not implemented yet');
          break;
        default:
          console.warn('Unknown fix tool type:', fixTool.type);
      }
    } catch (error) {
      console.error('Failed to execute fix tool:', error);
      setIsAuthenticating(false);
    }
  };

  // Handle Google OAuth re-authentication
  const handleGoogleReauth = createGoogleReauthHandler({
    startAuth,
    waitForAuth,
    setIsAuthenticating,
  });

  // Show approval UI only if status is pending and we haven't started executing yet
  const shouldShowApprovalUI = currentStatus === 'pending' && !tool.status;
  const shouldShowExecutionDetails = !shouldShowApprovalUI;

  // Get result/error from context (authoritative) with fallback to tool object (legacy compatibility)
  const result = getToolResult(tool.id, chatId || 'default') ?? tool.result;
  const error = getToolError(tool.id, chatId || 'default') ?? tool.error;

  // Debug logging
  console.log(`🔍 [TOOL-DEBUG] Tool ${tool.id}:`, {
    currentStatus,
    status: tool.status,
    approvalStatus: tool.approvalStatus,
    shouldShowApprovalUI,
    shouldShowExecutionDetails,
    hasResult: !!result,
    hasError: !!error,
    resultFromContext: getToolResult(tool.id, chatId || 'default'),
    errorFromContext: getToolError(tool.id, chatId || 'default'),
    resultFromTool: tool.result,
    errorFromTool: tool.error,
  });

  const hasFailedResult = result && typeof result === 'object' && result.success === false;
  const hasAuthError = hasFailedResult && result.errorType === 'auth';
  const fixTool = hasFailedResult ? result.fixTool : null;

  // Automatically trigger fix tool when detected (once)
  React.useEffect(() => {
    if (fixTool && !hasTriggeredFix && !isAuthenticating) {
      setHasTriggeredFix(true);
      handleFixTool();
    }
  }, [fixTool, hasTriggeredFix, isAuthenticating]);

  // For all other tools, render as cards
  const hasDetails =
    Object.keys(tool.arguments).length > 0 || result || error || shouldShowApprovalUI;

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
                <actionConfig.previewComponent arguments={tool.arguments} />
                <br />
              </>
            )}

            {/* Always show parameters for completed/failed tools (but not during approval to avoid duplication) */}
            {!shouldShowApprovalUI && Object.keys(tool.arguments).length > 0 && (
              <>
                <actionConfig.previewComponent arguments={tool.arguments} />
                <br />
              </>
            )}

            {/* Approval UI */}
            {shouldShowApprovalUI && onApprove && onReject && (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => onApprove(tool.id, 'once')}
                    className="flex items-center gap-1 px-3 py-1.5 bg-gradient-to-r from-[#1A1A1A] to-[#333] hover:opacity-95 text-white text-xs rounded-md font-medium transition-colors"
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
                const specializedResult = renderSpecializedResult(
                  result,
                  toolName,
                  handleGoogleReauth,
                  tool.arguments
                );
                if (specializedResult) {
                  // Check if the result contains an error - if so, don't wrap in green success styling
                  const hasError = result && typeof result === 'object' && result.error;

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
                        {typeof result === 'string' ? result : JSON.stringify(result, null, 2)}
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
                // Try to render with specialized result renderer first
                if (hasFailedResult) {
                  const specializedResult = renderSpecializedResult(
                    result,
                    toolName,
                    handleGoogleReauth,
                    tool.arguments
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
                        ? typeof result === 'string'
                          ? result
                          : JSON.stringify(result, null, 2)
                        : error}
                    </div>
                    {fixTool && isAuthenticating && (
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
}

// Component for showing multiple tools
interface ToolExecutionListProps {
  tools: ToolExecutionData[];
  onApprove?: (actionId: string, approvalType: 'once') => void;
  onReject?: (actionId: string, feedback?: string) => void;
  className?: string;
  chatId?: string;
  showAsProposals?: boolean;
}

export function ToolExecutionList({
  tools,
  onApprove,
  onReject,
  className = '',
  chatId,
  showAsProposals = false,
}: ToolExecutionListProps) {
  console.log('🔧 [COMPONENT-DEBUG] ToolExecutionList rendered with:', {
    toolsCount: tools.length,
    hasOnApprove: !!onApprove,
    chatId,
    showAsProposals,
    toolDetails: tools.map(t => ({ 
      id: t.id, 
      tool: t.tool, 
      status: t.status, 
      hasResult: !!t.result,
      result: t.result,
      approvalStatus: t.approvalStatus,
      executionResult: t.executionResult,
      fullTool: t
    }))
  });
  
  const { getAgent } = useAgents();
  const { getToolStatus, getToolResult } = useToolExecutionContext();

  // Track which tools we've already auto-approved and sent continuations for
  const autoApprovedToolIds = React.useRef<Set<string>>(new Set());
  const continuationSentToolIds = React.useRef<Set<string>>(new Set());

  // Track tool status changes to trigger useEffect re-runs
  const toolStatusSignature = useMemo(() => {
    return tools.map(t => {
      const actualStatus = t.status === 'executing' ? 'executing'
        : t.status === 'completed' ? 'completed'  
        : t.status === 'failed' ? 'failed'
        : t.approvalStatus === 'approved' ? 'approved'
        : t.approvalStatus === 'rejected' ? 'rejected'
        : getToolStatus(t.id, chatId || 'default') || t.status || 'pending';
      return `${t.id}:${actualStatus}`;
    }).join(',');
  }, [tools, chatId, getToolStatus]);

  // Auto-execution effect
  React.useEffect(() => {
    console.log('🔧 [AUTO-EXEC-DEBUG] === useEffect TRIGGERED ===', {
      toolsCount: tools.length,
      chatId,
      hasOnApprove: !!onApprove,
      showAsProposals,
      toolStatusSignature,
      toolStatuses: tools.map(t => ({id: t.id, status: t.status, tool: t.tool, hasResult: !!t.result}))
    });

    if (!chatId || !onApprove) {
      console.log('🔧 [AUTO-EXEC-DEBUG] Early return due to missing requirements:', {
        missingChatId: !chatId,
        missingOnApprove: !onApprove,
        showAsProposals
      });
      return;
    }

    // Get fresh chat state from store to avoid stale closures
    const currentChats = useChatStateStore.getState().chats;
    const chat = currentChats.find(c => c.id === chatId);
    if (!chat || !chat.agentId) return;
    // Get agent configuration from backend
    (async () => {
      try {
        const agentConfig = await getAgent(chat.agentId);
        console.log(`🔧 Agent configuration for ${chat.agentId}:`, agentConfig);

        // Continuation logic: only send messages for autoexecute tools
        console.log(`🔍 [CONTINUATION-DEBUG] Checking autoexecute tools for continuation`);
        
        // Check each tool to see if it should trigger a continuation message
        for (const tool of tools) {
          // Get the actual status using the same logic as individual ToolExecution component
          const actualStatus = tool.status === 'executing' ? 'executing'
            : tool.status === 'completed' ? 'completed'
            : tool.status === 'failed' ? 'failed'
            : tool.approvalStatus === 'approved' ? 'approved'
            : tool.approvalStatus === 'rejected' ? 'rejected'
            : getToolStatus(tool.id, chatId || 'default') || tool.status || 'pending';
          
          // Get the result using the same method as individual component
          const result = getToolResult(tool.id, chatId || 'default') ?? tool.result;
          
          console.log(`🔍 [CONTINUATION-DEBUG] Processing tool ${tool.id}:`, {
            tool: tool.tool,
            status: tool.status,
            actualStatus: actualStatus,
            hasResult: !!result,
            resultType: typeof result,
            alreadySentContinuation: continuationSentToolIds.current.has(tool.id),
            autoExecuteTools: agentConfig.autoExecuteTools
          });
          
          // Skip if we've already sent a continuation for this tool
          if (continuationSentToolIds.current.has(tool.id)) {
            console.log(`🔍 [CONTINUATION-DEBUG] Skipping ${tool.id} - continuation already sent`);
            continue;
          }
          
          // Check if tool is completed and has results
          if (actualStatus === 'completed' && result) {
            console.log(`🔍 [CONTINUATION-DEBUG] Tool ${tool.id} is completed with results, checking autoexecute...`);
            
            const toolName = tool.tool || tool.id || '';
            const shouldAutoExecute = agentConfig.autoExecuteTools?.[toolName] === true;
            
            console.log(`🔍 [CONTINUATION-DEBUG] Tool ${toolName} autoExecute check:`, {
              toolName,
              shouldAutoExecute,
              agentAutoExecuteConfig: agentConfig.autoExecuteTools
            });
            
            if (shouldAutoExecute) {
              console.log(`🔍 [CONTINUATION-DEBUG] Tool ${tool.id} (${toolName}) has autoexecute and results, sending continuation`);
              
              // Simple continuation message for this specific tool
              const toolResult = formatToolResultForAI(tool.tool, tool.arguments, result);
              const continuationMessage = `${toolResult}\n\nPlease continue with your response based on the tool execution result above.`;

              // Get fresh sendMessage from store to avoid stale closures
              const { sendMessage: freshSendMessage } = useMessageStore.getState();
              freshSendMessage(continuationMessage, chatId, undefined, true).catch(error => {
                console.error('Failed to send continuation message:', error);
              });
              
              // Mark this tool as having sent a continuation to avoid duplicates
              continuationSentToolIds.current.add(tool.id);
            } else {
              console.log(`🔍 [CONTINUATION-DEBUG] Tool ${toolName} does not have autoexecute enabled - not sending continuation`);
            }
          } else {
            console.log(`🔍 [CONTINUATION-DEBUG] Tool ${tool.id} not ready for continuation:`, {
              status: tool.status,
              hasResult: !!tool.result
            });
          }
        }
      } catch (error) {
        console.error('Failed to get agent configuration for auto-execute:', error);
      }
    })();
  }, [tools, chatId, onApprove, showAsProposals, toolStatusSignature]); // Include status changes to trigger continuation check

  // Separate useEffect for auto-approval that runs immediately when tools are created
  React.useEffect(() => {
    console.log('🔧 [AUTO-APPROVAL] === Auto-approval useEffect TRIGGERED ===', {
      toolsCount: tools.length,
      chatId,
      hasOnApprove: !!onApprove,
      showAsProposals
    });

    if (!chatId || !onApprove || tools.length === 0) {
      console.log('🔧 [AUTO-APPROVAL] Early return due to missing requirements:', {
        missingChatId: !chatId,
        missingOnApprove: !onApprove,
        noTools: tools.length === 0
      });
      return;
    }

    // Get fresh chat state from store to avoid stale closures
    const currentChats = useChatStateStore.getState().chats;
    const chat = currentChats.find(c => c.id === chatId);
    if (!chat || !chat.agentId) {
      console.log('🔧 [AUTO-APPROVAL] No chat or agentId found');
      return;
    }

    // Get agent configuration for auto-approval
    (async () => {
      try {
        const agentConfig = await getAgent(chat.agentId);
        console.log(`🔧 [AUTO-APPROVAL] Agent configuration for ${chat.agentId}:`, agentConfig);

        // Auto-approve tools that are marked for auto-execution
        tools.forEach(tool => {
          const toolName = tool.tool || tool.id || '';

          console.log(`🔧 [AUTO-APPROVAL-DEBUG] Checking auto-approval for ${toolName}:`, {
            toolId: tool.id,
            toolName,
            approvalStatus: tool.approvalStatus,
            alreadyAutoApproved: autoApprovedToolIds.current.has(tool.id),
            agentAutoExecuteConfig: agentConfig.autoExecuteTools,
            shouldAutoExecute: agentConfig.autoExecuteTools?.[toolName] === true
          });

          // Skip if we've already auto-approved this tool
          if (autoApprovedToolIds.current.has(tool.id)) {
            console.log(`🔧 [AUTO-APPROVAL-DEBUG] Skipping ${tool.id} - already auto-approved`);
            return;
          }

          const shouldAutoExecute = agentConfig.autoExecuteTools?.[toolName] === true;
          if (shouldAutoExecute && (!tool.approvalStatus || tool.approvalStatus === 'pending')) {
            console.log(`🚀 [AUTO-APPROVAL] Auto-approving tool: ${toolName}`);
            autoApprovedToolIds.current.add(tool.id);
            onApprove(tool.id, 'once');
          } else {
            console.log(`🔧 [AUTO-APPROVAL-DEBUG] Not auto-approving ${toolName}:`, {
              shouldAutoExecute,
              approvalStatus: tool.approvalStatus
            });
          }
        });
      } catch (error) {
        console.error('Failed to get agent configuration for auto-approval:', error);
      }
    })();
  }, [tools, chatId, onApprove]); // Run immediately when tools are created

  if (tools.length === 0) return null;

  const visibleActions = tools.filter(action => {
    // Hide system tools from UI - they should appear as regular text
    const toolName = action.tool || action.name || '';
    const systemToolsToHide = ['prompt_user', 'conversation_complete'];
    if (systemToolsToHide.includes(toolName)) return false;

    // Always show all tools - the ToolExecution component handles different states
    return true;
  });

  const isMultipleActions = visibleActions.length > 1;

  return (
    <div className={className}>
      {/* Show multiple tools notice */}
      {isMultipleActions && showAsProposals && (
        <div className="mb-3 p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg">
          <div className="text-sm font-medium text-blue-800 dark:text-blue-300 mb-1">
            Multiple Actions Required
          </div>
          <div className="text-xs text-blue-600 dark:text-blue-400">
            Please review and approve all {visibleActions.length} tools below. They will be executed
            together after all approvals.
          </div>
        </div>
      )}

      {/* Render tools inline if multiple, otherwise stack vertically */}
      <div className="w-1/2 space-y-2">
        {visibleActions.map(action => (
          <ToolExecution
            key={action.id}
            tool={action}
            onApprove={onApprove}
            onReject={onReject}
            chatId={chatId}
            showAsProposal={showAsProposals}
            isInlineLayout={isMultipleActions}
          />
        ))}
      </div>
    </div>
  );
}
