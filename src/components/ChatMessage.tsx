import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Message } from './types';
import { ToolExecutionList, ToolExecutionData } from './ToolExecution';
import { ActionProposal } from './ActionProposal';

// Loading animation component
function TypingIndicator() {
  return (
    <div className="flex items-center space-x-1 py-2">
      <div className="flex space-x-1">
        <div className="w-2 h-2 bg-warm-400 dark:bg-dark-surface-400 rounded-full animate-pulse"></div>
        <div className="w-2 h-2 bg-warm-400 dark:bg-dark-surface-400 rounded-full animate-pulse" style={{ animationDelay: '0.2s' }}></div>
        <div className="w-2 h-2 bg-warm-400 dark:bg-dark-surface-400 rounded-full animate-pulse" style={{ animationDelay: '0.4s' }}></div>
      </div>
      <span className="text-sm text-warm-500 dark:text-dark-surface-500 ml-2">thinking...</span>
    </div>
  );
}

interface ChatMessageProps {
  message: Message;
  className?: string;
  isBrowserActive?: boolean;
  toolExecutions?: ToolExecutionData[];
  onApproveAction?: (actionId: string, approvalType: 'once') => void;
  onRejectAction?: (actionId: string, feedback?: string) => void;
}

export function ChatMessage({ 
  message, 
  className = "", 
  isBrowserActive = false,
  toolExecutions = [],
  onApproveAction,
  onRejectAction
}: ChatMessageProps) {
  const isUser = message.role === "user";

  if (isUser) {
    // Right-aligned black bubble for user messages
    return (
      <div className={`flex justify-end ${className}`}>
        <div className="max-w-[75%] bg-black text-white rounded-2xl rounded-tr-md px-4 py-2 shadow-md">
          <div className="markdown-content">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {message.content}
            </ReactMarkdown>
          </div>
        </div>
      </div>
    );
  }

  // Assistant message (left, existing styling)
  return (
    <div className={`text-warm-900 dark:text-dark-bg-800 ${className}`}>
      <div className="text-xs uppercase tracking-wide opacity-60 mb-1">assistant</div>

      {/* Show tool executions for assistant messages */}
      {toolExecutions.length > 0 && (
        <div className="mb-4">
          <ToolExecutionList executions={toolExecutions} />
        </div>
      )}

      {/* Show loading animation if message is loading */}
      {message.isLoading ? (
        <TypingIndicator />
      ) : (
        <div className="markdown-content">
        <ReactMarkdown 
          remarkPlugins={[remarkGfm]}
          components={{
            h1: ({ children }) => <h1 className="text-2xl font-semibold tracking-tight mb-2 mt-4 text-warm-900 dark:text-dark-bg-800">{children}</h1>,
            h2: ({ children }) => <h2 className="text-xl font-semibold tracking-tight mb-2 mt-3 text-warm-900 dark:text-dark-bg-800">{children}</h2>,
            h3: ({ children }) => <h3 className="text-lg font-medium tracking-tight mb-2 mt-2 text-warm-900 dark:text-dark-bg-800">{children}</h3>,
            p: ({ children }) => <p className="mb-2 leading-relaxed text-[15px]">{children}</p>,
            ul: ({ children }) => <ul className="list-disc list-inside mb-2 space-y-1">{children}</ul>,
            ol: ({ children }) => <ol className="list-decimal list-inside mb-2 space-y-1">{children}</ol>,
            li: ({ children }) => <li className="ml-2">{children}</li>,
            blockquote: ({ children }) => (
              <blockquote className="border-l-4 border-warm-400 dark:border-dark-surface-400 pl-4 italic text-warm-600 dark:text-dark-surface-600 mb-2">
                {children}
              </blockquote>
            ),
            code: ({ children, className }) => {
              const isInline = !className;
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
            strong: ({ children }) => <strong className="font-semibold text-warm-900 dark:text-dark-bg-800">{children}</strong>,
            em: ({ children }) => <em className="italic">{children}</em>,
            table: ({ children }) => (
              <div className="overflow-x-auto mb-2">
                <table className="min-w-full border border-warm-300 dark:border-dark-surface-400 rounded-lg">
                  {children}
                </table>
              </div>
            ),
            thead: ({ children }) => <thead className="bg-warm-200 dark:bg-dark-surface-200">{children}</thead>,
            tbody: ({ children }) => <tbody>{children}</tbody>,
            tr: ({ children }) => <tr className="border-b border-warm-300 dark:border-dark-surface-400">{children}</tr>,
            th: ({ children }) => <th className="px-3 py-2 text-left font-medium text-warm-900 dark:text-dark-bg-800">{children}</th>,
            td: ({ children }) => <td className="px-3 py-2">{children}</td>,
            hr: () => <hr className="border-warm-300 dark:border-dark-surface-400 my-4" />,
          }}
        >
          {message.content}
        </ReactMarkdown>
        </div>
      )}

      {/* Show proposed actions inline with the message */}
      {message.proposedActions && message.proposedActions.length > 0 && onApproveAction && onRejectAction && (
        <div className="mt-4">
          <ActionProposal
            actions={message.proposedActions}
            onApprove={onApproveAction}
            onReject={onRejectAction}
            confidence={message.confidence}
          />
        </div>
      )}
    </div>
  );
}
