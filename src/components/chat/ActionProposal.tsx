import React from 'react';
import { CheckCircle, XCircle, Clock, Mail, Loader2 } from 'lucide-react';
import { getFriendlyName, getToolIcon } from '../../utils/toolsDisplay';
import { SiGmail, SiMicrosoftoutlook } from 'react-icons/si';
import { useActionPreferencesStore } from '../../stores/actionPreferencesStore';
import { useActionExecutionContext } from '../../contexts/ActionExecutionContext';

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
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string;
}

export interface ActionProposalProps {
  actions: ProposedAction[];
  onApprove: (actionId: string, approvalType: 'once') => void;
  onReject: (actionId: string, feedback?: string) => void;
  className?: string;
  confidence?: number; // Overall confidence for automatic execution
  chatId?: string; // Required for action persistence
}

export const ActionProposal = React.memo(({ actions, onApprove, onReject, className = '', confidence, chatId }: ActionProposalProps) => {
  console.log('🔍 ActionProposal received actions:', actions);
  const [rejectionFeedback, setRejectionFeedback] = React.useState<{[key: string]: string}>({});
  const [showFeedback, setShowFeedback] = React.useState<{[key: string]: boolean}>({});
  const { getActionStatus } = useActionExecutionContext();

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
              .filter(action => {
                // Use persistent state from action first, fallback to context
                const actionStatus = action.executionStatus === 'executing' ? 'executing' :
                                   action.executionStatus === 'completed' ? 'completed' :
                                   action.executionStatus === 'failed' ? 'failed' :
                                   action.approvalStatus === 'approved' ? 'approved' :
                                   action.approvalStatus === 'rejected' ? 'rejected' :
                                   getActionStatus(action.id, chatId || 'default');
                const isProcessed = ['approved', 'rejected', 'executing', 'completed', 'failed'].includes(actionStatus);
                return !isProcessed; // Only show unprocessed actions
              })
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
      {actions.filter(a => {
        if (!a || !a.tool || emailActions.includes(a)) return false;
        // Use persistent state from action first, fallback to context
        const actionStatus = a.executionStatus === 'executing' ? 'executing' :
                           a.executionStatus === 'completed' ? 'completed' :
                           a.executionStatus === 'failed' ? 'failed' :
                           a.approvalStatus === 'approved' ? 'approved' :
                           a.approvalStatus === 'rejected' ? 'rejected' :
                           getActionStatus(a.id, chatId || 'default');
        const isProcessed = ['approved', 'rejected', 'executing', 'completed', 'failed'].includes(actionStatus);
        return !isProcessed; // Only show unprocessed actions
      }).map((action) => (
        <div 
          key={action.id}
          className="mb-3 bg-warm-50 dark:bg-dark-surface-100 border border-warm-200 dark:border-dark-surface-300 rounded-md"
        >
          <div className="px-3 py-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-1.5">
                {(() => { 
                  const Icon = getToolIcon(action.tool || ''); 
                  return <Icon size={12} className="text-warm-400 dark:text-dark-surface-400 opacity-60" />; 
                })()}
                <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
                  {getFriendlyName(action.tool || '')}
                </span>
              </div>
            </div>

            
            <div className="mt-2 pt-2 border-t border-warm-200 dark:border-dark-surface-300">
              <div className="text-xs text-warm-800 dark:text-dark-surface-700 leading-relaxed mb-3">
                {action.description}
              </div>
              
              {/* Action Buttons */}
              <div className="flex items-center gap-2">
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
            </div>

            
            {/* Rejection Feedback */}
            {showFeedback[action.id] && (
              <div className="mt-2 pt-2 border-t border-warm-200 dark:border-dark-surface-300 space-y-2">
                <textarea
                  value={rejectionFeedback[action.id] || ''}
                  onChange={(e) => setRejectionFeedback(prev => ({ ...prev, [action.id]: e.target.value }))}
                  placeholder="Optional: Tell the AI what to do differently..."
                  className="w-full h-16 px-2 py-1 text-xs rounded border border-warm-300 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100 resize-none"
                />
                <div className="flex gap-2">
                  <button
                    onClick={() => handleReject(action.id)}
                    className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs rounded-md font-medium transition-colors"
                  >
                    Submit Rejection
                  </button>
                  <button
                    onClick={() => setShowFeedback(prev => ({ ...prev, [action.id]: false }))}
                    className="px-3 py-1.5 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 text-xs rounded-md font-medium transition-colors"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
});


