import React from 'react';
import { CheckCircle, XCircle, Clock, Mail } from 'lucide-react';
import { getFriendlyName, getToolIcon } from '../../utils/toolsDisplay';
import { SiGmail, SiMicrosoftoutlook } from 'react-icons/si';
import { useActionPreferencesStore } from '../../stores/actionPreferencesStore';
import { useToolStore } from '../../stores/toolStore';

export interface ProposedAction {
  id: string;
  tool: string;
  description: string;
  arguments: Record<string, any>;
  reasoning?: string;
  timestamp?: number; // Unique timestamp for tracking execution state
  executionStatus?: 'pending' | 'executing' | 'completed' | 'failed';
  executionResult?: any;
  executionError?: string;
}

export interface ActionProposalProps {
  actions: ProposedAction[];
  onApprove: (actionId: string, approvalType: 'once') => void;
  onReject: (actionId: string, feedback?: string) => void;
  className?: string;
  confidence?: number; // Overall confidence for automatic execution
}

export const ActionProposal = React.memo(({ actions, onApprove, onReject, className = '', confidence }: ActionProposalProps) => {
  console.log('🔍 ActionProposal received actions:', actions);
  const [rejectionFeedback, setRejectionFeedback] = React.useState<{[key: string]: string}>({});
  const [showFeedback, setShowFeedback] = React.useState<{[key: string]: boolean}>({});
  const { getActionStatus } = useToolStore();

  // Helper function to generate unique timestamps for actions
  const generateActionTimestamp = (actionId: string) => {
    return Date.now() + Math.random(); // Ensures uniqueness even for rapid actions
  };
  const emailActions = actions.filter(a => a && a.tool && /gmail|outlook|send_message|email/i.test(a.tool));
  const hasAnyEmailOptions = emailActions.length >= 1;
  const hasMultipleEmailOptions = emailActions.length >= 2;
  const { preferredEmailProvider, setPreferredEmailProvider } = useActionPreferencesStore();
  const emailPreview = React.useMemo(() => {
    if (emailActions.length === 0) return null as null | ProposedAction;
    const preferred = preferredEmailProvider === 'gmail'
      ? emailActions.find(a => /gmail/i.test(a.tool))
      : preferredEmailProvider === 'outlook'
        ? emailActions.find(a => /outlook/i.test(a.tool))
        : null;
    return preferred || emailActions[0];
  }, [emailActions, preferredEmailProvider]);

  const formatArguments = (args: Record<string, any>) => {
    return Object.entries(args)
      .slice(0, 3)
      .map(([key, value]) => {
        const displayValue = typeof value === 'string' && value.length > 40 
          ? value.substring(0, 40) + '...'
          : String(value);
        return `${key}: ${displayValue}`;
      })
      .join(', ');
  };

  const handleReject = (actionId: string) => {
    const feedback = rejectionFeedback[actionId] || '';
    onReject(actionId, feedback);
    setRejectionFeedback(prev => ({ ...prev, [actionId]: '' }));
    setShowFeedback(prev => ({ ...prev, [actionId]: false }));
  };

  if (!actions || actions.length === 0) return null;

  return (
    <div className={`space-y-2 ${className}`}>
      <div className="flex items-center gap-2 text-sm text-warm-600 dark:text-dark-surface-600">
        <Clock size={14} className="text-accent-yellow" />
        <span>Actions available:</span>
      </div>

      {hasAnyEmailOptions && (
        <div className="space-y-2">
          {emailPreview && (
            <div className="bg-white dark:bg-dark-surface-100 border border-warm-200 dark:border-dark-surface-300 rounded-lg p-3 space-y-2">
              <div className="text-sm font-medium text-warm-800 dark:text-dark-bg-700 mb-1 flex items-center gap-2">
                <Mail size={16} />
                Email Preview
              </div>
              {emailPreview.arguments.to && (
                <div>
                  <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">To:</span>
                  <div className="text-sm text-warm-900 dark:text-dark-bg-800 mt-0.5">{Array.isArray(emailPreview.arguments.to) ? emailPreview.arguments.to.join(', ') : emailPreview.arguments.to}</div>
                </div>
              )}
              {emailPreview.arguments.cc && (
                <div>
                  <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">CC:</span>
                  <div className="text-sm text-warm-900 dark:text-dark-bg-800 mt-0.5">{Array.isArray(emailPreview.arguments.cc) ? emailPreview.arguments.cc.join(', ') : emailPreview.arguments.cc}</div>
                </div>
              )}
              {emailPreview.arguments.bcc && (
                <div>
                  <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">BCC:</span>
                  <div className="text-sm text-warm-900 dark:text-dark-bg-800 mt-0.5">{Array.isArray(emailPreview.arguments.bcc) ? emailPreview.arguments.bcc.join(', ') : emailPreview.arguments.bcc}</div>
                </div>
              )}
              {emailPreview.arguments.subject && (
                <div>
                  <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">Subject:</span>
                  <div className="text-sm text-warm-900 dark:text-dark-bg-800 mt-0.5">{emailPreview.arguments.subject}</div>
                </div>
              )}
              {emailPreview.arguments.body && (
                <div>
                  <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">Body:</span>
                  <div className="text-sm text-warm-900 dark:text-dark-bg-800 mt-0.5 whitespace-pre-wrap">{emailPreview.arguments.body.length > 240 ? emailPreview.arguments.body.substring(0, 240) + '...' : emailPreview.arguments.body}</div>
                </div>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {[...emailActions]
              .sort((a, b) => {
                const prio = (tool: string) => {
                  if (preferredEmailProvider === 'gmail' && /gmail/i.test(tool)) return 0;
                  if (preferredEmailProvider === 'outlook' && /outlook/i.test(tool)) return 0;
                  return 1;
                };
                return prio(a.tool) - prio(b.tool);
              })
              .map(action => {
                const isGmail = /gmail/i.test(action.tool);
                const isOutlook = /outlook/i.test(action.tool);
                const label = isGmail ? 'Send with Gmail' : isOutlook ? 'Send with Outlook' : `Run ${getFriendlyName(action.tool)}`;
                const isPreferred = (preferredEmailProvider === 'gmail' && isGmail) || (preferredEmailProvider === 'outlook' && isOutlook);
                const CompanyIcon = isGmail ? SiGmail : isOutlook ? SiMicrosoftoutlook : Mail;
                const actionStatus = getActionStatus(action.id);
                const isProcessed = actionStatus === 'approved' || actionStatus === 'rejected';
                
                if (isProcessed) {
                  return (
                    <div
                      key={action.id}
                      className={`px-3 py-1.5 rounded-lg text-sm border inline-flex items-center gap-2 ${
                        actionStatus === 'approved'
                          ? 'bg-green-100 dark:bg-green-900/20 text-green-800 dark:text-green-200 border-green-300 dark:border-green-700'
                          : 'bg-red-100 dark:bg-red-900/20 text-red-800 dark:text-red-200 border-red-300 dark:border-red-700'
                      }`}
                    >
                      {actionStatus === 'approved' ? <CheckCircle size={16} /> : <XCircle size={16} />}
                      {actionStatus === 'approved' ? 'Approved' : 'Rejected'}
                    </div>
                  );
                }
                
                return (
                  <button
                    key={action.id}
                    onClick={() => {
                      if (isGmail) setPreferredEmailProvider('gmail');
                      if (isOutlook) setPreferredEmailProvider('outlook');
                      onApprove(action.id, 'once');
                    }}
                    className={`px-3 py-1.5 rounded-lg text-sm border transition-colors shadow-sm inline-flex items-center gap-2 ${
                      isPreferred
                        ? 'bg-gradient-to-r from-[#1A1A1A] to-[#333] text-white border-transparent'
                        : 'bg-white dark:bg-dark-surface-100 text-warm-900 dark:text-dark-bg-800 border-warm-300 dark:border-dark-surface-400 hover:bg-warm-200 dark:hover:bg-dark-surface-200'
                    }`}
                    title={action.description}
                  >
                    {CompanyIcon && <CompanyIcon size={16} className="shrink-0 align-middle" />}
                    {label}
                  </button>
                );
              })}
          </div>
        </div>
      )}

      {/* Non-email actions */}
      {actions.filter(a => a && a.tool && !emailActions.includes(a)).map((action) => (
        <div 
          key={action.id}
          className="border border-warm-200 dark:border-dark-surface-300 bg-warm-50 dark:bg-dark-surface-100 rounded-lg p-4"
        >
          {/* Action Header */}
          <div className="flex items-start gap-3">
            {(() => { const Icon = getToolIcon(action.tool || ''); return <Icon size={16} className="text-warm-600 dark:text-dark-surface-600 mt-1 flex-shrink-0" />; })()}
            <div className="flex-1">
              <div className="font-medium text-warm-900 dark:text-dark-bg-800">
                {getFriendlyName(action.tool || '')}
              </div>
              <div className="text-sm text-warm-700 dark:text-dark-surface-700 mt-1">
                {action.description}
              </div>
            </div>
          </div>

          {/* Action Arguments */}
          {Object.keys(action.arguments).length > 0 && (
            <div className="ml-7">
              {action.tool && (action.tool.includes('send_message') || action.tool.includes('email') || /gmail|outlook/i.test(action.tool)) ? (
                <div className="bg-white dark:bg-dark-surface-100 border border-warm-200 dark:border-dark-surface-300 rounded-lg p-4 space-y-3">
                  <div className="text-sm font-medium text-warm-800 dark:text-dark-bg-700 mb-3 flex items-center gap-2">
                    <Mail size={16} />
                    Email Details
                  </div>
                  
                  {action.arguments.to && (
                    <div>
                      <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">To:</span>
                      <div className="text-sm text-warm-900 dark:text-dark-bg-800 mt-1">{Array.isArray(action.arguments.to) ? action.arguments.to.join(', ') : action.arguments.to}</div>
                    </div>
                  )}
                  
                  {action.arguments.cc && (
                    <div>
                      <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">CC:</span>
                      <div className="text-sm text-warm-900 dark:text-dark-bg-800 mt-1">{Array.isArray(action.arguments.cc) ? action.arguments.cc.join(', ') : action.arguments.cc}</div>
                    </div>
                  )}
                  
                  {action.arguments.bcc && (
                    <div>
                      <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">BCC:</span>
                      <div className="text-sm text-warm-900 dark:text-dark-bg-800 mt-1">{Array.isArray(action.arguments.bcc) ? action.arguments.bcc.join(', ') : action.arguments.bcc}</div>
                    </div>
                  )}
                  
                  {action.arguments.subject && (
                    <div>
                      <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">Subject:</span>
                      <div className="text-sm font-medium text-warm-900 dark:text-dark-bg-800 mt-1">{action.arguments.subject}</div>
                    </div>
                  )}
                  
                  {action.arguments.body && (
                    <div>
                      <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">Message:</span>
                      <div className="text-sm text-warm-700 dark:text-dark-surface-700 mt-1 bg-warm-50 dark:bg-dark-surface-200 rounded p-3 border-l-4 border-accent-yellow whitespace-pre-wrap">
                        {action.arguments.body}
                      </div>
                    </div>
                  )}

                  {/* Attachments */}
                  {action.arguments.attachments && (
                    <div>
                      <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">Attachments:</span>
                      <ul className="mt-1 text-sm list-disc list-inside text-warm-900 dark:text-dark-bg-800">
                        {(Array.isArray(action.arguments.attachments) ? action.arguments.attachments : String(action.arguments.attachments).split(/[,;]/)).map((a: any, idx: number) => (
                          <li key={idx} className="truncate">{String(a).trim()}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ) : (
                // Default format for non-email actions
                <div className="text-xs text-warm-600 dark:text-dark-surface-600 bg-warm-100 dark:bg-dark-surface-200 rounded p-2">
                  <div className="font-medium mb-1">Parameters:</div>
                  <div className="font-mono">{formatArguments(action.arguments)}</div>
                </div>
              )}
            </div>
          )}

          {/* Reasoning */}
          {action.reasoning && (
            <div className="ml-7 text-xs text-warm-600 dark:text-dark-surface-600 italic">
              <strong>Why:</strong> {action.reasoning}
            </div>
          )}

          {/* Execution Results */}
          {action.executionStatus === 'completed' && action.executionResult && (
            <div className="ml-7 mt-2 p-2 bg-green-50 dark:bg-green-900/20 rounded text-xs text-green-700 dark:text-green-400 border border-green-200 dark:border-green-700">
              <strong>Result:</strong> {typeof action.executionResult === 'string' ? action.executionResult : JSON.stringify(action.executionResult, null, 2)}
            </div>
          )}

          {/* Execution Errors */}
          {action.executionStatus === 'failed' && action.executionError && (
            <div className="ml-7 mt-2 p-2 bg-red-50 dark:bg-red-900/20 rounded text-xs text-red-700 dark:text-red-400 border border-red-200 dark:border-red-700">
              <strong>Error:</strong> {action.executionError}
            </div>
          )}

          {/* Action Buttons */}
          {(() => {
            const actionStatus = getActionStatus(action.id);
            const isProcessed = actionStatus === 'approved' || actionStatus === 'rejected';
            const executionStatus = action.executionStatus;
            
            if (isProcessed) {
              return (
                <div className="ml-7 flex items-center gap-2 pt-2">
                  <div className={`flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium ${
                    actionStatus === 'approved' 
                      ? 'bg-green-100 dark:bg-green-900/20 text-green-800 dark:text-green-200 border border-green-300 dark:border-green-700'
                      : 'bg-red-100 dark:bg-red-900/20 text-red-800 dark:text-red-200 border border-red-300 dark:border-red-700'
                  }`}>
                    {actionStatus === 'approved' ? <CheckCircle size={12} /> : <XCircle size={12} />}
                    {actionStatus === 'approved' ? 'Approved' : 'Rejected'}
                  </div>
                  
                  {/* Execution Status */}
                  {actionStatus === 'approved' && executionStatus && (
                    <div className={`flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium ${
                      executionStatus === 'executing' 
                        ? 'bg-yellow-100 dark:bg-yellow-900/20 text-yellow-800 dark:text-yellow-200 border border-yellow-300 dark:border-yellow-700'
                        : executionStatus === 'completed'
                        ? 'bg-green-100 dark:bg-green-900/20 text-green-800 dark:text-green-200 border border-green-300 dark:border-green-700'
                        : 'bg-red-100 dark:bg-red-900/20 text-red-800 dark:text-red-200 border border-red-300 dark:border-red-700'
                    }`}>
                      {executionStatus === 'executing' && <Clock size={12} className="animate-spin" />}
                      {executionStatus === 'completed' && <CheckCircle size={12} />}
                      {executionStatus === 'failed' && <XCircle size={12} />}
                      {executionStatus === 'executing' ? 'Executing...' : executionStatus === 'completed' ? 'Completed' : 'Failed'}
                    </div>
                  )}
                </div>
              );
            }
            
            return (
              <div className="ml-7 flex items-center gap-2 pt-2">
                <button
                  onClick={() => onApprove(action.id, 'once')}
                  className="flex items-center gap-1 px-3 py-1.5 bg-gradient-to-r from-[#1A1A1A] to-[#333] hover:opacity-95 text-white text-xs rounded-md font-medium transition-colors"
                >
                  <CheckCircle size={12} />
                  Approve
                </button>

                <button
                  onClick={() => setShowFeedback(prev => ({ ...prev, [action.id]: !prev[action.id] }))}
                  className="flex items-center gap-1 px-3 py-1.5 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 text-xs rounded-md font-medium transition-colors"
                >
                  <XCircle size={12} />
                  Reject
                </button>
              </div>
            );
          })()}

          {/* Rejection Feedback */}
          {showFeedback[action.id] && (
            <div className="ml-7 mt-2 space-y-2">
              <textarea
                value={rejectionFeedback[action.id] || ''}
                onChange={(e) => setRejectionFeedback(prev => ({ ...prev, [action.id]: e.target.value }))}
                placeholder="Optional: Tell the AI what to do differently..."
                className="w-full h-16 px-2 py-1 text-xs rounded border border-warm-300 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100 resize-none"
              />
              <div className="flex gap-3">
                <button
                  onClick={() => handleReject(action.id)}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-sm rounded-lg font-medium transition-colors shadow-sm"
                >
                  Submit Rejection
                </button>
                <button
                  onClick={() => setShowFeedback(prev => ({ ...prev, [action.id]: false }))}
                  className="px-4 py-2 bg-warm-200 dark:bg-dark-surface-300 hover:bg-warm-300 dark:hover:bg-dark-surface-400 text-warm-800 dark:text-dark-bg-800 text-sm rounded-lg font-medium transition-colors shadow-sm"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
});


