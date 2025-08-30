import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ChatMessage as ChatMessageType } from '../stores/aiChatStore';
import { ToolCall } from '../services/aiAgentService';
import { ToolExecution } from './ToolExecution';

interface AIChatMessageProps {
  message: ChatMessageType;
  onExecuteTool?: (toolCall: ToolCall) => void;
}

export const AIChatMessage: React.FC<AIChatMessageProps> = ({ 
  message, 
  onExecuteTool 
}) => {
  const isUser = message.role === 'user';

  if (isUser) {
    return (
      <div className="flex justify-end mb-4">
        <div className="max-w-[75%] bg-blue-600 text-white rounded-2xl rounded-tr-md px-4 py-3 shadow-md">
          <div className="text-sm">
            {message.content}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex mb-4">
      <div className="max-w-[75%] bg-gray-100 dark:bg-gray-800 rounded-2xl rounded-tl-md px-4 py-3 shadow-md">
        {/* Message content */}
        <div className="mb-3">
          <ReactMarkdown 
            remarkPlugins={[remarkGfm]}
            components={{
              h1: ({ children }) => <h1 className="text-xl font-semibold mb-2">{children}</h1>,
              h2: ({ children }) => <h2 className="text-lg font-semibold mb-2">{children}</h2>,
              h3: ({ children }) => <h3 className="text-base font-medium mb-2">{children}</h3>,
              p: ({ children }) => <p className="mb-2 leading-relaxed">{children}</p>,
              ul: ({ children }) => <ul className="list-disc list-inside mb-2 space-y-1">{children}</ul>,
              ol: ({ children }) => <ol className="list-decimal list-inside mb-2 space-y-1">{children}</ol>,
              li: ({ children }) => <li className="ml-2">{children}</li>,
              blockquote: ({ children }) => (
                <blockquote className="border-l-4 border-gray-300 pl-4 italic text-gray-600 mb-2">
                  {children}
                </blockquote>
              ),
              code: ({ children, className }) => {
                const isInline = !className;
                return isInline ? (
                  <code className="bg-gray-200 dark:bg-gray-700 px-1.5 py-0.5 rounded text-sm font-mono">
                    {children}
                  </code>
                ) : (
                  <pre className="bg-gray-200 dark:bg-gray-700 p-3 rounded-lg overflow-x-auto mb-3">
                    <code className="text-sm font-mono">
                      {children}
                    </code>
                  </pre>
                );
              },
              a: ({ href, children }) => (
                <a href={href} className="text-blue-600 hover:underline" target="_blank" rel="noopener noreferrer">
                  {children}
                </a>
              )
            }}
          >
            {message.content}
          </ReactMarkdown>
        </div>

        {/* Tool calls */}
        {message.toolCalls && message.toolCalls.length > 0 && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-gray-500 uppercase tracking-wide">
              Tool Calls ({message.toolCalls.length})
            </div>
            {message.toolCalls.map((toolCall, index) => {
              const toolResult = message.toolResults?.find(tr => tr.toolName === toolCall.name);
              const status = toolResult ? 'completed' : message.error ? 'failed' : 'pending';
              
              return (
                <ToolExecution
                  key={`${toolCall.name}-${index}`}
                  toolCall={toolCall}
                  onExecute={onExecuteTool ? () => onExecuteTool(toolCall) : undefined}
                  status={status}
                  result={toolResult?.result}
                  error={message.error}
                />
              );
            })}
          </div>
        )}

        {/* Error message */}
        {message.error && (
          <div className="mt-3 p-3 bg-red-50 border border-red-200 rounded-lg">
            <div className="text-red-800 text-sm">
              <strong>Error:</strong> {message.error}
            </div>
          </div>
        )}

        {/* Timestamp */}
        <div className="text-xs text-gray-400 mt-2">
          {message.timestamp.toLocaleTimeString()}
        </div>
      </div>
    </div>
  );
};
