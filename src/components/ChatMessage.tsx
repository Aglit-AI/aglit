import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Message } from './types';
import { ToolExecutionList, ToolExecutionData } from './ToolExecution';
import { ActionProposal } from './ActionProposal';
import { useToolStore } from '../stores/toolStore';

// Helper function to parse content into chunks
function parseContentIntoChunks(content: string): Array<{ type: 'text' | 'tool', content: string, toolData?: any }> {
  const chunks: Array<{ type: 'text' | 'tool', content: string, toolData?: any }> = [];
  
  console.log('🔍 Parsing content for tool chunks:', content.substring(0, 200) + '...');
  
  // First try to find ```tools or ```tool code blocks
  const toolBlockPattern = /```tools?\s*([\s\S]*?)```/g;
  
  let lastIndex = 0;
  let match;
  let foundToolBlocks = false;
  
  while ((match = toolBlockPattern.exec(content)) !== null) {
    foundToolBlocks = true;
    console.log('🔍 Found tool block:', match[0]);
    
    // Add text before tool block
    if (match.index > lastIndex) {
      const textChunk = content.substring(lastIndex, match.index).trim();
      if (textChunk) {
        chunks.push({ type: 'text', content: textChunk });
      }
    }
    
    // Parse the tool block content
    const toolContent = match[1].trim();
    console.log('🔍 Tool block content:', toolContent);
    
    // Try to parse tool data from the content
    let toolData = null;
    try {
      // Look for tool name and arguments in the content
      // Handle formats like: tool_name(param="value", param2="value2")
      const toolNameMatch = toolContent.match(/([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\(([^)]*)\))?/);
      if (toolNameMatch) {
        const toolName = toolNameMatch[1];
        const argsString = toolNameMatch[2] || '';
        
        // Parse arguments - handle both key="value" and key=value formats
        const parsedArgs: Record<string, string> = {};
        if (argsString) {
          // Match key="value" or key='value' or key=value patterns
          const argMatches = argsString.match(/(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\s]+))/g);
          if (argMatches) {
            argMatches.forEach(arg => {
              const match = arg.match(/(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\s]+))/);
              if (match) {
                const key = match[1];
                const value = match[2] || match[3] || match[4]; // quoted or unquoted value
                parsedArgs[key.trim()] = value.trim();
              }
            });
          }
        }
        
        toolData = {
          name: toolName,
          arguments: parsedArgs
        };
        console.log('🔍 Parsed tool data:', toolData);
      }
    } catch (e) {
      console.warn('Failed to parse tool data:', e);
    }
    
    chunks.push({ 
      type: 'tool', 
      content: toolContent,
      toolData: toolData
    });
    
    lastIndex = match.index + match[0].length;
  }
  
  // If no tool blocks found, don't try to parse natural language
  if (!foundToolBlocks) {
    console.log('🔍 No structured tool blocks found - treating as regular text');
  }
  
  // Add remaining text
  if (lastIndex < content.length) {
    const remainingText = content.substring(lastIndex).trim();
    if (remainingText) {
      chunks.push({ type: 'text', content: remainingText });
    }
  }
  
  // If no tool mentions found at all, treat entire content as text
  if (chunks.length === 0) {
    chunks.push({ type: 'text', content: content.trim() });
  }
  
  console.log('🔍 Final chunks:', chunks);
  return chunks;
}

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
  chatId?: string;
}

export function ChatMessage({ 
  message, 
  className = "", 
  isBrowserActive = false,
  toolExecutions = [],
  onApproveAction,
  onRejectAction,
  chatId
}: ChatMessageProps) {
  const { approveAction, rejectAction } = useToolStore();
  
  const handleApproveAction = React.useCallback(async (actionId: string, approvalType: 'once') => {
    const targetChatId = chatId || 'default';
    await approveAction(targetChatId, actionId, approvalType);
  }, [chatId, approveAction]);

  const handleRejectAction = React.useCallback(async (actionId: string, feedback?: string) => {
    const targetChatId = chatId || 'default';
    await rejectAction(targetChatId, actionId, feedback);
  }, [chatId, rejectAction]);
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
          {(() => {
            // Only parse tool chunks if there are no proposed actions
            // If there are proposed actions, show regular markdown to avoid conflicts
            const hasProposedActions = message.proposedActions && message.proposedActions.length > 0;
            
            if (hasProposedActions) {
              // Just render as regular markdown when we have action proposals
              return (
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
                        
                        // Filter out tool code blocks and empty content
                        if (className && className.includes('tool')) {
                          return null; // Don't render tool code blocks
                        }
                        
                        // Filter out empty code blocks and whitespace-only blocks
                        if (!children || 
                            (typeof children === 'string' && children.trim() === '') ||
                            (Array.isArray(children) && children.every(child => 
                              typeof child === 'string' && child.trim() === ''
                            ))) {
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
                        // Filter out empty pre blocks and whitespace-only blocks
                        if (!children || 
                            (typeof children === 'string' && children.trim() === '') ||
                            (Array.isArray(children) && children.every(child => 
                              typeof child === 'string' && child.trim() === ''
                            ))) {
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
                );
              } else {
                // Parse tool chunks only when no action proposals
                const chunks = parseContentIntoChunks(message.content);
                return chunks.map((chunk, index) => {
                  if (chunk.type === 'tool' && chunk.toolData) {
                    // Create a tool execution for display from parsed tool block
                    const toolExecution: ToolExecutionData = {
                      id: `tool-chunk-${index}`,
                      name: chunk.toolData.name,
                      arguments: chunk.toolData.arguments,
                      status: 'pending' as const
                    };
                    return <ToolExecutionList key={index} executions={[toolExecution]} />;
                  } else {
                    return (
                      <ReactMarkdown 
                        key={index}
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
                            
                            // Filter out tool code blocks and empty content
                            if (className && className.includes('tool')) {
                              return null; // Don't render tool code blocks
                            }
                            
                            // Filter out empty code blocks and whitespace-only blocks
                            if (!children || 
                                (typeof children === 'string' && children.trim() === '') ||
                                (Array.isArray(children) && children.every(child => 
                                  typeof child === 'string' && child.trim() === ''
                                ))) {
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
                            // Filter out empty pre blocks and whitespace-only blocks
                            if (!children || 
                                (typeof children === 'string' && children.trim() === '') ||
                                (Array.isArray(children) && children.every(child => 
                                  typeof child === 'string' && child.trim() === ''
                                ))) {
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
                        {chunk.content}
                      </ReactMarkdown>
                    );
                  }
                });
              }
            })()}
        </div>
      )}

      {/* Show proposed actions if we have them */}
      {message.proposedActions && message.proposedActions.length > 0 && (
        <div className="mt-4">
          <ActionProposal
            actions={message.proposedActions}
            onApprove={handleApproveAction}
            onReject={handleRejectAction}
            confidence={message.confidence}
          />
        </div>
      )}
    </div>
  );
}
