import React from 'react';
import { CheckCircle, XCircle, Clock, Mail, Loader2, RefreshCw, Settings } from 'lucide-react';
import { getFriendlyName, getToolIcon } from '../../utils/toolsDisplay';
import { SiGmail, SiMicrosoftoutlook } from 'react-icons/si';
import { useActionPreferencesStore } from '../../stores/actionPreferencesStore';
import { useActionExecutionContext } from '../../contexts/ActionExecutionContext';
import { useOAuth } from '../../hooks/useTools';
import { getHumanReadableParameterName, formatParameterValue } from './utils/parameterUtils';
import { createGoogleReauthHandler } from './utils/authUtils';
import { renderSpecializedResult } from './utils/resultRenderers';
import { EmailPreview } from './components/EmailPreview';

export interface ActionExecutionData {
  id: string;
  tool?: string;
  description?: string;
  arguments: Record<string, any>;
  reasoning?: string;
  timestamp?: number;
  executionStatus?: 'pending' | 'executing' | 'completed' | 'failed';
  executionResult?: any;
  executionError?: string;
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string;
  startTime?: Date;
  endTime?: Date;
  // Legacy compatibility properties
  name?: string; // alias for tool
  status?: 'pending' | 'executing' | 'completed' | 'failed' | 'requires_auth'; // alias for executionStatus
  result?: any; // alias for executionResult
  error?: string; // alias for executionError
}

interface ActionExecutionProps {
  action: ActionExecutionData;
  onApprove?: (actionId: string, approvalType: 'once') => void;
  onReject?: (actionId: string, feedback?: string) => void;
  className?: string;
  chatId?: string;
  showAsProposal?: boolean; // If true, show approval UI regardless of status
}

export function ActionExecution({ 
  action, 
  onApprove, 
  onReject, 
  className = '', 
  chatId,
  showAsProposal = false 
}: ActionExecutionProps) {
  const [rejectionFeedback, setRejectionFeedback] = React.useState('');
  const [showFeedback, setShowFeedback] = React.useState(false);
  const [isExpanded, setIsExpanded] = React.useState(true);
  const [isAuthenticating, setIsAuthenticating] = React.useState(false);
  const { getActionStatus } = useActionExecutionContext();
  const { preferredEmailProvider, setPreferredEmailProvider } = useActionPreferencesStore();
  const { startAuth, waitForAuth } = useOAuth();

  // Determine the actual status to display
  const currentStatus: 'pending' | 'executing' | 'completed' | 'failed' | 'approved' | 'rejected' = 
    action.executionStatus === 'executing' ? 'executing' :
    action.executionStatus === 'completed' ? 'completed' :
    action.executionStatus === 'failed' ? 'failed' :
    action.approvalStatus === 'approved' ? 'approved' :
    action.approvalStatus === 'rejected' ? 'rejected' :
    (getActionStatus(action.id, chatId || 'default') as 'pending' | 'approved' | 'rejected' | 'executing' | 'completed' | 'failed') || 'pending';

  // Get tool name with legacy compatibility
  const toolName = action.tool || action.name || '';
  
  const isEmailSendAction = toolName && /gmail.*send|outlook.*send|send_message|send.*email/i.test(toolName);
  const isGmail = /gmail/i.test(toolName);
  const isOutlook = /outlook/i.test(toolName);

  const getStatusIcon = () => {
    const hasFailedResult = action.executionResult && typeof action.executionResult === 'object' && action.executionResult.success === false;
    
    switch (currentStatus) {
      case 'pending':
        return showAsProposal ? null : <Clock className="text-warm-500 dark:text-dark-surface-500" size={12} />;
      case 'executing':
        return <Loader2 className="animate-spin text-warm-500 dark:text-dark-surface-500" size={12} />;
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
    const hasFailedResult = action.executionResult && typeof action.executionResult === 'object' && action.executionResult.success === false;
    
    switch (currentStatus) {
      case 'pending':
        return showAsProposal ? 'Awaiting approval' : 'Preparing to execute...';
      case 'executing':
        return 'Executing tool...';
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
    if (!action.startTime) return null;
    
    try {
      const start = action.startTime instanceof Date ? action.startTime : new Date(action.startTime);
      const end = action.endTime 
        ? (action.endTime instanceof Date ? action.endTime : new Date(action.endTime))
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
      onReject(action.id, rejectionFeedback);
      setRejectionFeedback('');
      setShowFeedback(false);
    }
  };

  const handleFixTool = async () => {
    const fixTool = action.executionResult?.fixTool;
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
  const handleGoogleReauth = createGoogleReauthHandler({ startAuth, waitForAuth, setIsAuthenticating });


  const shouldShowApprovalUI = showAsProposal || currentStatus === 'pending';
  const shouldShowExecutionDetails = !shouldShowApprovalUI;
  
  // Get result/error with legacy compatibility
  const result = action.executionResult || action.result;
  const error = action.executionError || action.error;
  
  const hasFailedResult = result && typeof result === 'object' && result.success === false;
  const fixTool = hasFailedResult ? result.fixTool : null;


  // For all other actions, render as cards
  const hasDetails = Object.keys(action.arguments).length > 0 || result || error || shouldShowApprovalUI;

  return (
    <div className={`mb-3 max-w-lg bg-warm-50 dark:bg-dark-surface-100 border border-warm-200 dark:border-dark-surface-300 rounded-md ${className}`}>
      <div className="px-3 py-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-1.5">
            {(() => { 
              const Icon = getToolIcon(toolName); 
              return <Icon size={12} className="text-warm-400 dark:text-dark-surface-400 opacity-60" />; 
            })()}
            <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
              {getFriendlyName(toolName)}
            </span>
            {(currentStatus === 'executing' || (currentStatus === 'pending' && !shouldShowApprovalUI)) && (
              <div className="flex space-x-0.5 ml-1">
                <div className="w-1 h-1 bg-warm-400 dark:bg-dark-surface-400 rounded-full opacity-70 animate-pulse"></div>
                <div className="w-1 h-1 bg-warm-400 dark:bg-dark-surface-400 rounded-full opacity-70 animate-pulse" style={{ animationDelay: '0.15s' }}></div>
                <div className="w-1 h-1 bg-warm-400 dark:bg-dark-surface-400 rounded-full opacity-70 animate-pulse" style={{ animationDelay: '0.3s' }}></div>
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
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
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
          <div className="mt-2 pt-2 border-t border-warm-200 dark:border-dark-surface-300 space-y-2">
            {/* Description */}
            {action.description && (
              <div className="text-xs text-warm-800 dark:text-dark-surface-700 leading-relaxed">
                {action.description}
              </div>
            )}
            
            {/* Email Preview for Gmail Send Actions */}
            {isEmailSendAction && shouldShowApprovalUI && (
              <EmailPreview arguments={action.arguments} />
            )}

            {/* Arguments (for non-email actions or non-approval state) */}
            {Object.keys(action.arguments).length > 0 && !(isEmailSendAction && shouldShowApprovalUI) && (
              <div className="bg-warm-25 dark:bg-dark-surface-75 border border-warm-200 dark:border-dark-surface-300 rounded p-3 space-y-2">
                <div className="flex items-center space-x-2 mb-2">
                  <Settings className="w-3 h-3 text-warm-600 dark:text-dark-surface-600" />
                  <span className="text-xs font-medium text-warm-700 dark:text-dark-surface-700">Parameters</span>
                </div>
                
                <div className="space-y-1">
                  {Object.entries(action.arguments)
                    .slice(0, 5)
                    .map(([key, value]) => (
                        <div key={key} className="flex">
                          <span className="text-xs text-warm-500 dark:text-dark-surface-500 font-medium w-20 flex-shrink-0 uppercase tracking-wide">
                            {getHumanReadableParameterName(key)}:
                          </span>
                          <span className="text-xs text-warm-700 dark:text-dark-surface-700 flex-1 ml-2">
                            {formatParameterValue(value)}
                          </span>
                        </div>
                      ))}
                  {Object.keys(action.arguments).length > 5 && (
                    <div className="text-xs text-warm-500 dark:text-dark-surface-500 italic">
                      +{Object.keys(action.arguments).length - 5} more parameters...
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Approval UI */}
            {shouldShowApprovalUI && onApprove && onReject && (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => onApprove(action.id, 'once')}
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
                      onChange={(e) => setRejectionFeedback(e.target.value)}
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
            {shouldShowExecutionDetails && currentStatus === 'completed' && result && !hasFailedResult && (
              (() => {
                const specializedResult = renderSpecializedResult(result, toolName, handleGoogleReauth, action.arguments);
                if (specializedResult) {
                  // Check if the result contains an error - if so, don't wrap in green success styling
                  const hasError = result && typeof result === 'object' && result.error;
                  
                  if (hasError) {
                    // Return the specialized result without success styling for errors
                    return (
                      <div className="rounded p-2">
                        {specializedResult}
                      </div>
                    );
                  } else {
                    // Normal success case - wrap in green styling
                    return (
                      <div className="bg-green-50 dark:bg-green-900/20 rounded border border-green-200 dark:border-green-800 p-2">
                        <div className="text-xs font-medium text-green-800 dark:text-green-300 mb-2">
                          Result:
                        </div>
                        {specializedResult}
                      </div>
                    );
                  }
                } else {
                  return (
                    <div className="p-2 bg-green-50 dark:bg-green-900/20 rounded border border-green-200 dark:border-green-800">
                      <div className="text-xs font-medium text-green-800 dark:text-green-300 mb-1">
                        Result:
                      </div>
                      <div className="text-xs text-green-700 dark:text-green-400 font-mono max-h-32 overflow-y-auto">
                        {typeof result === 'string' 
                          ? result 
                          : JSON.stringify(result, null, 2)
                        }
                      </div>
                    </div>
                  );
                }
              })()
            )}

            {/* Failed Result */}
            {shouldShowExecutionDetails && ((currentStatus === 'completed' && hasFailedResult) || currentStatus === 'failed') && (result || error) && (
              <div className="p-2 bg-red-50 dark:bg-red-900/20 rounded border border-red-200 dark:border-red-800">
                <div className="text-xs font-medium text-red-800 dark:text-red-300 mb-1">
                  {hasFailedResult ? 'Result:' : 'Error:'}
                </div>
                <div className="text-xs text-red-700 dark:text-red-400 font-mono max-h-32 overflow-y-auto mb-2">
                  {hasFailedResult 
                    ? (typeof result === 'string' 
                        ? result 
                        : JSON.stringify(result, null, 2))
                    : error
                  }
                </div>
                {fixTool && (
                  <button
                    onClick={handleFixTool}
                    disabled={isAuthenticating}
                    className="inline-flex items-center px-2 py-1 bg-red-100 hover:bg-red-200 dark:bg-red-800/20 dark:hover:bg-red-800/30 text-red-700 dark:text-red-300 text-xs rounded border border-red-300 dark:border-red-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isAuthenticating ? (
                      <Loader2 size={12} className="mr-1 animate-spin" />
                    ) : fixTool.type === 'restart_auth' ? (
                      <RefreshCw size={12} className="mr-1" />
                    ) : fixTool.type === 'api_key' ? (
                      <Settings size={12} className="mr-1" />
                    ) : null}
                    {isAuthenticating ? 'Authenticating...' : (fixTool.message || 'Fix Issue')}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// Component for showing multiple actions
interface ActionExecutionListProps {
  actions: ActionExecutionData[];
  onApprove?: (actionId: string, approvalType: 'once') => void;
  onReject?: (actionId: string, feedback?: string) => void;
  className?: string;
  chatId?: string;
  showAsProposals?: boolean;
}

export function ActionExecutionList({ 
  actions, 
  onApprove, 
  onReject, 
  className = '', 
  chatId,
  showAsProposals = false 
}: ActionExecutionListProps) {
  if (actions.length === 0) return null;

  // Group email send actions for compact display
  const emailSendActions = actions.filter(a => a.tool && /gmail.*send|outlook.*send|send_message|send.*email/i.test(a.tool));
  const nonEmailActions = actions.filter(a => !emailSendActions.includes(a));
  const hasEmailActions = emailSendActions.length > 0;

  return (
    <div className={`space-y-2 ${className}`}>
      {/* Email actions as compact buttons */}
      {hasEmailActions && showAsProposals && (
        <div className="flex flex-wrap gap-2">
          {emailSendActions
            .filter(action => {
              // Hide system tools from UI - they should appear as regular text
              const toolName = action.tool || action.name || '';
              const systemToolsToHide = ['prompt_user', 'conversation_complete'];
              if (systemToolsToHide.includes(toolName)) return false;
              
              // Only show unprocessed actions in proposal mode
              if (!showAsProposals) return true;
              const actionStatus = action.executionStatus || action.approvalStatus || 'pending';
              return !['approved', 'rejected', 'executing', 'completed', 'failed'].includes(actionStatus);
            })
            .map(action => (
              <ActionExecution
                key={action.id}
                action={action}
                onApprove={onApprove}
                onReject={onReject}
                chatId={chatId}
                showAsProposal={showAsProposals}
              />
            ))}
        </div>
      )}

      {/* All other actions as cards */}
      {(showAsProposals ? nonEmailActions : actions)
        .filter(action => {
          // Hide system tools from UI - they should appear as regular text
          const toolName = action.tool || action.name || '';
          const systemToolsToHide = ['prompt_user', 'conversation_complete'];
          if (systemToolsToHide.includes(toolName)) return false;
          
          // Only show unprocessed actions in proposal mode
          if (!showAsProposals) return true;
          const actionStatus = action.executionStatus || action.approvalStatus || 'pending';
          return !['approved', 'rejected', 'executing', 'completed', 'failed'].includes(actionStatus);
        })
        .map(action => (
          <ActionExecution
            key={action.id}
            action={action}
            onApprove={onApprove}
            onReject={onReject}
            chatId={chatId}
            showAsProposal={showAsProposals}
          />
        ))}
    </div>
  );
}