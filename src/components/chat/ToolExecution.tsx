import React from 'react';
import { Loader2, CheckCircle, XCircle, RefreshCw, Settings } from 'lucide-react';
import { getFriendlyName, getToolIcon } from '../../utils/toolsDisplay';
import { useOAuth } from '../../hooks/useTools';
import { GmailMessageList } from '../tools/GmailMessageList';
import { GmailSendResult } from '../tools/GmailSendResult';
import { ContactSearchResults } from '../tools/ContactSearchResults';

export interface ToolExecutionData {
  id: string;
  name: string;
  arguments: Record<string, any>;
  status: 'pending' | 'executing' | 'completed' | 'failed' | 'requires_auth';
  result?: any;
  error?: string;
  startTime?: Date;
  endTime?: Date;
}

interface ToolExecutionProps {
  execution: ToolExecutionData;
  className?: string;
}

export function ToolExecution({ execution, className = '' }: ToolExecutionProps) {
  const [isExpanded, setIsExpanded] = React.useState(true);
  const [isAuthenticating, setIsAuthenticating] = React.useState(false);
  const { startAuth, waitForAuth } = useOAuth();

  // Handle Google OAuth re-authentication
  const handleGoogleReauth = async () => {
    try {
      setIsAuthenticating(true);
      await startAuth('google', 'current-user');
      await waitForAuth('google', 'current-user');
      // Reload the page or trigger a re-execution of the tool
      window.location.reload();
    } catch (error) {
      console.error('Re-authentication failed:', error);
    } finally {
      setIsAuthenticating(false);
    }
  };
  
  const getStatusIcon = () => {
    // Check if result indicates failure even if status is not explicitly 'failed'
    const hasFailedResult = execution.result && typeof execution.result === 'object' && execution.result.success === false;
    
    switch (execution.status) {
      case 'pending':
      case 'executing':
        return <Loader2 className="animate-spin text-warm-500 dark:text-dark-surface-500" size={12} />;
      case 'requires_auth':
        return <Loader2 className="animate-spin text-warm-500 dark:text-dark-surface-500" size={12} />;
      case 'completed':
        // Check if result indicates failure
        if (hasFailedResult) {
          return <XCircle className="text-red-600 dark:text-red-400" size={12} />;
        }
        return <CheckCircle className="text-green-600 dark:text-green-400" size={12} />;
      case 'failed':
        return <XCircle className="text-red-600 dark:text-red-400" size={12} />;
    }
  };

  const getStatusText = () => {
    // Check if result indicates failure even if status is not explicitly 'failed'
    const hasFailedResult = execution.result && typeof execution.result === 'object' && execution.result.success === false;
    
    switch (execution.status) {
      case 'pending':
        return 'Preparing to execute...';
      case 'executing':
        return 'Executing tool...';
      case 'requires_auth':
        return 'Awaiting authentication...';
      case 'completed':
        // Check if result indicates failure
        if (hasFailedResult) {
          return 'Failed';
        }
        return 'Completed';
      case 'failed':
        return 'Failed';
    }
  };

  const formatToolName = (name: string) => {
    return name.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  };

  const formatArguments = (args: Record<string, any>) => {
    return Object.entries(args)
      .slice(0, 3) // Show only first 3 arguments
      .map(([key, value]) => {
        const displayValue = typeof value === 'string' && value.length > 30 
          ? value.substring(0, 30) + '...'
          : String(value);
        return `${key}: ${displayValue}`;
      })
      .join(', ');
  };

  const getDuration = () => {
    if (!execution.startTime) return null;
    
    try {
      // Ensure startTime is a Date object
      const start = execution.startTime instanceof Date ? execution.startTime : new Date(execution.startTime);
      // Ensure endTime is a Date object, or use current time if not provided
      const end = execution.endTime 
        ? (execution.endTime instanceof Date ? execution.endTime : new Date(execution.endTime))
        : new Date();
      
      const duration = end.getTime() - start.getTime();
      return duration < 1000 ? `${duration}ms` : `${(duration / 1000).toFixed(1)}s`;
    } catch (error) {
      console.error('Error calculating duration:', error);
      return null;
    }
  };

  const hasDetails = Object.keys(execution.arguments).length > 0 || execution.result || execution.error;

  // Helper function to render specialized result components
  const renderSpecializedResult = (result: any, toolName: string) => {
    // Debug logging
    console.log('🔍 Checking specialized result:', { 
      toolName, 
      resultType: typeof result, 
      isArray: Array.isArray(result),
      resultSample: Array.isArray(result) ? result[0] : result
    });
    
    // Gmail list results
    if ((toolName === 'google_gmail_list' || toolName.includes('gmail_list')) && Array.isArray(result)) {
      console.log('✅ Gmail list detected, rendering specialized component');
      return <GmailMessageList messages={result} />;
    }
    
    // Gmail send results
    if ((toolName === 'google_gmail_send' || toolName.includes('gmail_send')) && result) {
      console.log('✅ Gmail send detected, rendering specialized component');
      return <GmailSendResult result={result} originalArgs={execution.arguments} />;
    }
    
    // Contact search results
    if ((toolName === 'google_find_contact' || toolName.includes('find_contact')) && result && typeof result === 'object') {
      console.log('✅ Contact search detected, rendering specialized component');
      return <ContactSearchResults data={result} onReauth={handleGoogleReauth} />;
    }
    
    return null;
  };

  // Check if this tool execution has a failed result with fix action
  const hasFailedResult = execution.result && typeof execution.result === 'object' && execution.result.success === false;
  const fixTool = hasFailedResult ? execution.result.fixTool : null;

  const handleFixTool = async () => {
    if (!fixTool) return;
    
    try {
      switch (fixTool.type) {
        case 'restart_auth':
          console.log(`🔐 Starting authentication for ${fixTool.providerId}`);
          setIsAuthenticating(true);
          
          // Start the auth flow in the browser
          await startAuth(fixTool.providerId, 'default-user');
          
          // Wait for authentication to complete
          console.log(`🔐 Waiting for authentication to complete...`);
          await waitForAuth(fixTool.providerId, 'default-user');
          
          console.log(`✅ Authentication completed successfully`);
          
          // You could emit an event here to trigger a retry of the original action
          // For now, we'll just show success - the user can retry manually
          setIsAuthenticating(false);
          break;
        case 'api_key':
          // TODO: Implement API key prompt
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

  return (
    <div className={`mb-3 bg-warm-50 dark:bg-dark-surface-100 border border-warm-200 dark:border-dark-surface-300 rounded-md ${className}`}>
      <div className="px-3 py-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-1.5">
            {(() => { 
              const Icon = getToolIcon(execution.name); 
              return <Icon size={12} className="text-warm-400 dark:text-dark-surface-400 opacity-60" />; 
            })()}
            <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
              {getFriendlyName(execution.name)}
            </span>
            {(execution.status === 'executing' || execution.status === 'pending') && (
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
            {/* Arguments */}
            {Object.keys(execution.arguments).length > 0 && (
              <div className="text-xs text-warm-600 dark:text-dark-surface-600 opacity-80 leading-relaxed">
                <span className="font-medium">Parameters: </span>
                {formatArguments(execution.arguments)}
              </div>
            )}

            {/* Result */}
            {execution.status === 'completed' && execution.result && !hasFailedResult && (
              (() => {
                const specializedResult = renderSpecializedResult(execution.result, execution.name);
                if (specializedResult) {
                  // Check if the result contains an error - if so, don't wrap in green success styling
                  const hasError = execution.result && typeof execution.result === 'object' && execution.result.error;
                  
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
                        {typeof execution.result === 'string' 
                          ? execution.result 
                          : JSON.stringify(execution.result, null, 2)
                        }
                      </div>
                    </div>
                  );
                }
              })()
            )}

            {/* Failed Result - Red box with fix button */}
            {execution.status === 'completed' && execution.result && hasFailedResult && (
              <div className="p-2 bg-red-50 dark:bg-red-900/20 rounded border border-red-200 dark:border-red-800">
                <div className="text-xs font-medium text-red-800 dark:text-red-300 mb-1">
                  Result:
                </div>
                <div className="text-xs text-red-700 dark:text-red-400 font-mono max-h-32 overflow-y-auto mb-2">
                  {typeof execution.result === 'string' 
                    ? execution.result 
                    : JSON.stringify(execution.result, null, 2)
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

            {/* Error - Only for status='failed' without result, or failed with error string */}
            {execution.status === 'failed' && !hasFailedResult && execution.error && (
              <div className="p-2 bg-red-50 dark:bg-red-900/20 rounded border border-red-200 dark:border-red-800">
                <div className="text-xs font-medium text-red-800 dark:text-red-300 mb-1">
                  Error:
                </div>
                <div className="text-xs text-red-700 dark:text-red-400">
                  {execution.error}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// Component for showing multiple tool executions
interface ToolExecutionListProps {
  executions: ToolExecutionData[];
  className?: string;
}

export function ToolExecutionList({ executions, className = '' }: ToolExecutionListProps) {
  if (executions.length === 0) return null;

  return (
    <div className={`space-y-0 ${className}`}>
      {executions.map((execution) => (
        <ToolExecution key={execution.id} execution={execution} />
      ))}
    </div>
  );
}
