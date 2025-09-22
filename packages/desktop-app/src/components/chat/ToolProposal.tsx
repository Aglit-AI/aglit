import React, { useEffect } from 'react';
import { SiGmail, SiMicrosoftoutlook } from 'react-icons/si';

import { CheckCircle, Mail, XCircle } from 'lucide-react';

import { AgentConfigHelpers, ToolName } from '../../../shared/types/agent-types';
import { useGetAgent } from '../../hooks/useAgents';
import { useVariableSubstitution } from '../../hooks/useVariableSubstitution';
import { useActionPreferencesStore } from '../../stores/actionPreferencesStore';
import { useAgentStore } from '../../stores/agentStore';
import { useChatStateStore } from '../../stores/chatStateStore';
import { getFriendlyName, getToolIcon } from '../../utils/toolsDisplay';

export interface ProposedTool {
  id: string;
  tool: string;
  description: string;
  arguments: Record<string, any>;
  reasoning?: string;
  timestamp?: number; // Unique timestamp for tracking execution state
  status?: 'pending' | 'executing' | 'completed' | 'failed';
  executionResult?: any;
  executionError?: string;
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string;
  provider?: string; // Provider for the tool (e.g., 'google', 'microsoft')
}

export interface ToolProposalProps {
  actions: ProposedTool[];
  onApprove: (actionId: string, approvalType: 'once') => void;
  onReject: (actionId: string, feedback?: string) => void;
  className?: string;
  chatId?: string; // Required for action persistence
}

export const ToolProposal = React.memo(
  ({ actions, onApprove, onReject, className = '', chatId }: ToolProposalProps) => {
    const [rejectionFeedback, setRejectionFeedback] = React.useState<{ [key: string]: string }>({});
    const [showFeedback, setShowFeedback] = React.useState<{ [key: string]: boolean }>({});
    const { agents } = useAgentStore();
    const { chats } = useChatStateStore();

    // Get agent ID from chat state
    const chat = chats.find(c => c.id === chatId);
    const agentId = chat?.agentId;
    const { data: agentConfig } = useGetAgent(agentId || '');
    const { substituteVariables, hasVariables } = useVariableSubstitution(chat);

    // Debug logging for ToolProposal
    React.useEffect(() => {
      const hasVariableInActions = actions.some(action => hasVariables(action.description));
      if (hasVariableInActions) {
        console.log('🔍 [ToolProposal] Variable substitution debug:', {
          actions: actions.map(action => ({
            tool: action.tool,
            description: action.description,
            hasVariables: hasVariables(action.description),
          })),
          hasChat: !!chat,
          hasContextVariables: !!chat?.contextVariables,
          contextVariables: chat?.contextVariables,
          chatId,
        });
      }
    }, [actions, chat, chatId, hasVariables]);

    // Auto-execution effect
    useEffect(() => {
      console.log('🔍 ToolProposal auto-execution check:', {
        chatId,
        agentId,
        hasAgentConfig: !!agentConfig,
        agentConfig: agentConfig,
        toolIdToAgentSpecificToolContext: agentConfig?.toolIdToAgentSpecificToolContext,
        actions: actions.map(a => ({ id: a.id, tool: a.tool, approvalStatus: a.approvalStatus })),
      });

      if (!chatId || !agentConfig) return;

      // Auto-approve tools that are marked for auto-execution
      actions.forEach(action => {
        const shouldAutoExecute = AgentConfigHelpers.getAutoExecute(
          agentConfig,
          action.tool as ToolName
        );
        console.log(`🔍 Checking auto-execute for ${action.tool}:`, {
          shouldAutoExecute,
          toolIdToAgentSpecificToolContext: agentConfig.toolIdToAgentSpecificToolContext,
          approvalStatus: action.approvalStatus,
          hasAgentConfig: !!agentConfig,
          agentId: agentConfig?.id,
        });

        if (shouldAutoExecute && (!action.approvalStatus || action.approvalStatus === 'pending')) {
          console.log(`🚀 Auto-approving tool: ${action.tool}`);
          onApprove(action.id, 'once');
        }
      });
    }, [actions, chatId, onApprove, agentConfig, agentId]);

    const emailSendActions = actions.filter(
      a => a && a.tool && /gmail.*send|outlook.*send|send_message|send.*email/i.test(a.tool)
    );
    const hasAnyEmailOptions = emailSendActions.length >= 1;
    const hasMultipleEmailOptions = emailSendActions.length >= 2;
    const { preferredEmailProvider, setPreferredEmailProvider } = useActionPreferencesStore();

    const formatArguments = (args: Record<string, any>) => {
      return Object.entries(args)
        .slice(0, 3)
        .map(([key, value]) => {
          const displayValue =
            typeof value === 'string' && value.length > 40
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
          <div className="flex flex-wrap gap-2">
            {[...emailSendActions]
              .filter(action => {
                // Use persistent state from action first, fallback to context
                const actionStatus =
                  action.status === 'executing'
                    ? 'executing'
                    : action.status === 'completed'
                      ? 'completed'
                      : action.status === 'failed'
                        ? 'failed'
                        : action.approvalStatus === 'approved'
                          ? 'approved'
                          : action.approvalStatus === 'rejected'
                            ? 'rejected'
                            : 'pending';
                const isProcessed = [
                  'approved',
                  'rejected',
                  'executing',
                  'completed',
                  'failed',
                ].includes(actionStatus);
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
                const label = isGmail
                  ? 'Send with Gmail'
                  : isOutlook
                    ? 'Send with Outlook'
                    : `Run ${getFriendlyName(action.tool)}`;
                const isPreferred =
                  (preferredEmailProvider === 'gmail' && isGmail) ||
                  (preferredEmailProvider === 'outlook' && isOutlook);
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
                    title={
                      hasVariables(action.description)
                        ? substituteVariables(action.description)
                        : action.description
                    }
                  >
                    {CompanyIcon && <CompanyIcon size={16} className="shrink-0 align-middle" />}
                    {label}
                  </button>
                );
              })}
          </div>
        )}

        {/* Non-email actions */}
        {actions
          .filter(a => {
            if (!a || !a.tool || emailSendActions.includes(a)) return false;
            // Use persistent state from action first, fallback to context
            const actionStatus =
              a.status === 'executing'
                ? 'executing'
                : a.status === 'completed'
                  ? 'completed'
                  : a.status === 'failed'
                    ? 'failed'
                    : a.approvalStatus === 'approved'
                      ? 'approved'
                      : a.approvalStatus === 'rejected'
                        ? 'rejected'
                        : 'pending';
            const isProcessed = [
              'approved',
              'rejected',
              'executing',
              'completed',
              'failed',
            ].includes(actionStatus);
            return !isProcessed; // Only show unprocessed actions
          })
          .map(action => (
            <div
              key={action.id}
              className="mb-3 bg-warm-50 dark:bg-dark-surface-100 border border-warm-200 dark:border-dark-surface-300 rounded-md"
            >
              <div className="px-3 py-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-1.5">
                    {(() => {
                      const Icon = getToolIcon(action.tool || '');
                      return (
                        <Icon
                          size={12}
                          className="text-warm-400 dark:text-dark-surface-400 opacity-60"
                        />
                      );
                    })()}
                    <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
                      {getFriendlyName(action.tool || '')}
                    </span>
                  </div>
                </div>

                <div className="mt-2 pt-2 border-t border-warm-200 dark:border-dark-surface-300">
                  <div className="text-xs text-warm-800 dark:text-dark-surface-700 leading-relaxed mb-3">
                    {hasVariables(action.description)
                      ? substituteVariables(action.description)
                      : action.description}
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
                      onClick={() =>
                        setShowFeedback(prev => ({ ...prev, [action.id]: !prev[action.id] }))
                      }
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
                      onChange={e =>
                        setRejectionFeedback(prev => ({ ...prev, [action.id]: e.target.value }))
                      }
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
  }
);
