import React from 'react';
import ReactMarkdown from 'react-markdown';

import remarkGfm from 'remark-gfm';

import { useGetAgent } from '../../hooks/useAgents';
import { useOAuth } from '../../hooks/useOAuth';
import { useVariableSubstitution } from '../../hooks/useVariableSubstitution';
import { useAgentStore } from '../../stores/agentStore';
import { useChatStateStore } from '../../stores/chatStateStore';
import { useMessageStore } from '../../stores/messageStore';
import { Message } from '../types';
import { SystemNote } from './SystemNote';
import { ToolExecution } from './ToolExecution';

// Loading animation component
function TypingIndicator() {
  return (
    <div className="flex items-center space-x-1 py-2">
      <div className="flex space-x-1">
        <div className="w-2 h-2 bg-warm-400 dark:bg-dark-surface-400 rounded-full animate-pulse"></div>
        <div
          className="w-2 h-2 bg-warm-400 dark:bg-dark-surface-400 rounded-full animate-pulse"
          style={{ animationDelay: '0.2s' }}
        ></div>
        <div
          className="w-2 h-2 bg-warm-400 dark:bg-dark-surface-400 rounded-full animate-pulse"
          style={{ animationDelay: '0.4s' }}
        ></div>
      </div>
      <span className="text-sm text-warm-500 dark:text-dark-surface-500 ml-2">thinking...</span>
    </div>
  );
}

// Expandable thought process component
function ThoughtProcess({
  content,
  isStreaming = false,
}: {
  content: string;
  isStreaming?: boolean;
}) {
  // Always start expanded, and stay expanded when streaming
  const [isExpanded, setIsExpanded] = React.useState(true);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [showScrollIndicator, setShowScrollIndicator] = React.useState(false);

  // When streaming ends and we have complete content, keep expanded by default
  React.useEffect(() => {
    if (!isStreaming && content.trim()) {
      // Content is complete, keep expanded
      setIsExpanded(true);
    }
  }, [isStreaming, content]);

  // Auto-scroll to bottom when content changes and check if scrollable
  React.useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;

      // Initially don't show indicator (will be set by scroll handler if user scrolls)
      setShowScrollIndicator(false);
    }
  }, [content]);

  // Handle scroll to show/hide indicator
  const handleScroll = React.useCallback(() => {
    if (scrollRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
      const isScrollable = scrollHeight > clientHeight;
      const hasScrolledFromTop = scrollTop > 10; // Show gradient only after scrolling 10px from top

      // Show indicator if scrollable and has scrolled from top
      setShowScrollIndicator(isScrollable && hasScrolledFromTop);
    }
  }, []);

  if (!content.trim() && !isStreaming) return null;

  // Show "Thoughts" when streaming is done and we have content
  const showThoughts = !isStreaming && content.trim();

  return (
    <div className="mb-3 bg-warm-50 dark:bg-dark-surface-100 border border-warm-200 dark:border-dark-surface-300 rounded-md shadow-sm">
      <div className="px-3 py-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-1.5">
            <svg
              width="12"
              height="12"
              viewBox="0 0 12 12"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              className="opacity-60"
            >
              <path
                d="M6 1C4.34 1 3 2.34 3 4C3 5.31 3.84 6.44 5 6.82V7.5C5 7.78 5.22 8 5.5 8H6.5C6.78 8 7 7.78 7 7.5V6.82C8.16 6.44 9 5.31 9 4C9 2.34 7.66 1 6 1ZM6 2C7.11 2 8 2.89 8 4C8 5.11 7.11 6 6 6C4.89 6 4 5.11 4 4C4 2.89 4.89 2 6 2ZM4.5 9C4.22 9 4 9.22 4 9.5C4 9.78 4.22 10 4.5 10H7.5C7.78 10 8 9.78 8 9.5C8 9.22 7.78 9 7.5 9H4.5ZM3.5 10.5C3.22 10.5 3 10.72 3 11C3 11.28 3.22 11.5 3.5 11.5H8.5C8.78 11.5 9 11.28 9 11C9 10.72 8.78 10.5 8.5 10.5H3.5Z"
                fill="currentColor"
                className="text-warm-400 dark:text-dark-surface-400"
              />
            </svg>
            <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
              {showThoughts ? 'Thoughts' : 'Thinking'}
            </span>
            {isStreaming && (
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
          </div>
          {showThoughts && (
            <button
              onClick={() => setIsExpanded(!isExpanded)}
              className={`text-warm-500 dark:text-dark-surface-500 hover:text-warm-700 dark:hover:text-dark-surface-700 transform transition-transform duration-200 ${
                isExpanded ? 'rotate-90' : ''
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

        {(isExpanded || isStreaming) && (
          <div className="mt-2 pt-2 border-t border-warm-200 dark:border-dark-surface-300">
            <div className="relative">
              {content.trim() ? (
                <div
                  ref={scrollRef}
                  onScroll={handleScroll}
                  className="text-xs text-warm-800 dark:text-dark-surface-700 leading-relaxed max-h-14 overflow-y-auto scrollbar-thin scrollbar-thumb-warm-300 dark:scrollbar-thumb-dark-surface-400 scrollbar-track-transparent"
                >
                  {content.trim().replace(/\n+/g, ' ')}
                </div>
              ) : (
                <div className="text-xs text-warm-600 dark:text-dark-surface-600 flex items-center gap-1">
                  <span>thinking</span>
                  <span className="inline-flex">
                    <span className="w-1 h-1 bg-warm-400 dark:bg-dark-surface-400 rounded-full animate-pulse"></span>
                    <span
                      className="w-1 h-1 bg-warm-400 dark:bg-dark-surface-400 rounded-full animate-pulse ml-0.5"
                      style={{ animationDelay: '0.15s' }}
                    ></span>
                    <span
                      className="w-1 h-1 bg-warm-400 dark:bg-dark-surface-400 rounded-full animate-pulse ml-0.5"
                      style={{ animationDelay: '0.3s' }}
                    ></span>
                  </span>
                </div>
              )}
              {/* Fade gradient to indicate more content below - only show when scrollable and not at bottom */}
              {showScrollIndicator && (
                <div className="absolute top-0 left-0 right-0 h-4 bg-gradient-to-b from-warm-50 dark:from-dark-surface-100 via-warm-50/50 dark:via-dark-surface-100/50 to-transparent pointer-events-none"></div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface ChatMessageProps {
  message: Message;
  className?: string;
  isBrowserActive?: boolean;
  chatId?: string;
  messageIndex?: number;
}

// Tool result checking will be handled by the ToolExecution component

export function ChatMessage({
  message,
  className = '',
  isBrowserActive = false,
  chatId,
  messageIndex,
}: ChatMessageProps) {
  // *** IMPORTANT: ALL HOOKS MUST BE CALLED BEFORE ANY EARLY RETURNS ***
  const { startAuth } = useOAuth();

  // Get chat context for variable substitution
  const { chats } = useChatStateStore();
  const chat = chatId ? chats.find(c => c.id === chatId) : undefined;
  const { substituteVariables, hasVariables } = useVariableSubstitution(chat);

  // Extract think content and summary from message (use rawContent if available)
  const extractThinkContent = React.useCallback((message: Message) => {
    const content = message.rawContent || message.content || '';
    const thinkRegex = /<think>([\s\S]*?)<\/think>/g;
    let match;
    let thinkContent = '';

    while ((match = thinkRegex.exec(content)) !== null) {
      thinkContent += match[1].trim() + '\n\n';
    }

    // Also handle incomplete think tags (for streaming)
    const incompleteThinkRegex = /<think>([\s\S]*)$/;
    const incompleteMatch = incompleteThinkRegex.exec(content);
    if (incompleteMatch && !content.includes('</think>')) {
      thinkContent += incompleteMatch[1].trim();
    }

    return thinkContent.trim();
  }, []);

  // Check if message is currently in thinking state (has incomplete think tags OR is loading with no content yet)
  const isThinking = React.useMemo(() => {
    const content = message.rawContent || message.content || '';
    // If we have incomplete think tags, we're still thinking (even if not loading)
    if (content.includes('<think>') && !content.includes('</think>')) {
      return true;
    }

    // Only consider it thinking if we're still loading AND have no meaningful content yet
    // This works with the improved stream state management that clears loading on first content
    if (message.isLoading && !content.trim()) {
      return true;
    }

    return false;
  }, [message.content, message.rawContent, message.isLoading]);

  // Get think content (moved after all hooks)
  const thinkContent = extractThinkContent(message);

  // Check if this is an OAuth error message and extract OAuth details
  const messageContent = message.content || '';
  const oauthErrorMatch = messageContent.match(/"providerId":\s*"([^"]+)"/);
  const isOAuthError =
    messageContent.includes('"error": "SCOPE_REQUIRED"') ||
    messageContent.includes('Authentication required:') ||
    (messageContent.includes('SCOPE_REQUIRED') && messageContent.includes('success": false'));

  // Extract provider ID for OAuth flow
  const providerId = oauthErrorMatch ? oauthErrorMatch[1] : 'google';
  const { agents } = useAgentStore();
  const agentId = chat?.agentId;
  const { data: agentConfig } = useGetAgent(agentId || '');

  // Trigger OAuth flow when OAuth error is detected (only once per message)
  React.useEffect(() => {
    if (isOAuthError && !message.isLoading && !message.oauthTriggered) {
      console.log(
        `🔐 OAuth error detected in message, triggering authentication for ${providerId}`
      );

      // Mark this message as having triggered OAuth to prevent repeated attempts
      message.oauthTriggered = true;

      // Start OAuth flow
      startAuth(providerId, 'default-user')
        .then(authUrl => {
          console.log(`🔐 OAuth flow started for ${providerId}:`, authUrl);
        })
        .catch(error => {
          console.error(`🔐 Failed to start OAuth flow for ${providerId}:`, error);
        });
    }
  }, [isOAuthError, message.isLoading, providerId, startAuth, message]);

  // *** ALL HOOKS ARE NOW CALLED - CONDITIONAL RETURNS CAN START HERE ***

  // Respect hidden tool messages toggle (no workarounds)
  const { showHiddenMessages } = useChatStateStore();
  if ((message.type === 'tool' || (message as any).role === 'tool') && message.isHiddenFromUser) {
    if (!showHiddenMessages) return null;
  }

  // Handle system notes (including tool validation)
  if (message.type === 'system' && message.isSystemValidation) {
    return <SystemNote message={message.content || ''} className={className} />;
  }

  const isUser = message.from?.id === 'user' || (message as any).role === 'user';
  if (isUser) {
    // Skip empty user messages
    const userContent = message.content || '';
    if (!userContent.trim()) {
      return null;
    }

    // Apply variable substitution to user content
    const processedUserContent = hasVariables(userContent)
      ? substituteVariables(userContent)
      : userContent;

    // Right-aligned black bubble for user messages
    return (
      <div className={`flex justify-end ${className}`}>
        <div className="max-w-[75%] bg-neutral-700 text-white rounded-2xl rounded-tr-md px-4 py-2 shadow-md text-sm">
          <div className="markdown-content">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{processedUserContent}</ReactMarkdown>
          </div>
        </div>
      </div>
    );
  }

  // Assistant message (left, existing styling with conditional error styling)
  return (
    <div
      className={`${isOAuthError ? 'text-red-800 dark:text-red-200' : 'text-neutral-900 dark:text-white'} ${className}`}
    >
      <div
        className={`text-xs uppercase tracking-wide opacity-60 mb-1 ${isOAuthError ? 'text-red-600 dark:text-red-400' : 'text-neutral-500 dark:text-neutral-400'}`}
      >
        {isOAuthError ? 'authentication required' : 'assistant'}
      </div>

      {/* Show thought process - expanded when thinking/streaming, collapsible when done */}
      {(thinkContent || isThinking) && (
        <ThoughtProcess content={thinkContent} isStreaming={isThinking} />
      )}

      {/* Show loading animation only if message is loading and we're not showing thinking box */}
      {message.isLoading && !(thinkContent || isThinking) ? (
        <TypingIndicator />
      ) : !message.isLoading ? (
        <div
          className={`markdown-content text-sm ${isOAuthError ? 'bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-800/30 rounded-lg p-3' : ''}`}
        >
          {(() => {
            // Clean content by removing think tags and tool_call blocks
            const cleanContent = (message.content || '')
              .replace(/<think>[\s\S]*?<\/think>/g, '') // Remove complete think tags
              .replace(/<think>[\s\S]*$/g, '') // Remove incomplete think tags
              .replace(/<\/think>/g, '') // Remove any lingering closing tags
              .replace(/```tool_call[\s\S]*?```/g, '') // Remove tool call blocks (robust)
              .trim();

            // Apply variable substitution to assistant content
            const contentToRender = hasVariables(cleanContent)
              ? substituteVariables(cleanContent)
              : cleanContent;

            // Always render as regular markdown - no tool parsing
            // Tool calls are handled by action proposals only
            const textColor = isOAuthError
              ? 'text-red-800 dark:text-red-200'
              : 'text-warm-900 dark:text-dark-bg-800';
            const markdownComponents = {
              h1: ({ children }: { children: React.ReactNode }) => (
                <h1 className={`text-2xl font-semibold tracking-tight mb-2 mt-4 ${textColor}`}>
                  {children}
                </h1>
              ),
              h2: ({ children }: { children: React.ReactNode }) => (
                <h2 className={`text-xl font-semibold tracking-tight mb-2 mt-3 ${textColor}`}>
                  {children}
                </h2>
              ),
              h3: ({ children }: { children: React.ReactNode }) => (
                <h3 className={`text-lg font-medium tracking-tight mb-2 mt-2 ${textColor}`}>
                  {children}
                </h3>
              ),
              p: ({ children }: { children: React.ReactNode }) => <p className="mb-2 leading-relaxed text-[15px]">{children}</p>,
              ul: ({ children }: { children: React.ReactNode }) => (
                <ul className="list-disc list-inside mb-2 space-y-1">{children}</ul>
              ),
              ol: ({ children }: { children: React.ReactNode }) => (
                <ol className="list-decimal list-outside mb-2 space-y-1 ml-6">{children}</ol>
              ),
              li: ({ children }: { children: React.ReactNode }) => <li className="leading-relaxed">{children}</li>,
              blockquote: ({ children }: { children: React.ReactNode }) => (
                <blockquote className="border-l-4 border-warm-400 dark:border-dark-surface-400 pl-4 italic text-warm-600 dark:text-dark-surface-600 mb-2">
                  {children}
                </blockquote>
              ),
              code: ({ children, className }: { children: React.ReactNode; className?: string }) => {
                const isInline = !className;

                // Filter out tool_call code blocks since we handle them as action proposals
                if (className && className.includes('tool_call')) {
                  return null;
                }

                // Filter out empty code blocks
                if (
                  !children ||
                  (typeof children === 'string' && children.trim() === '') ||
                  (Array.isArray(children) &&
                    children.every(child => typeof child === 'string' && child.trim() === ''))
                ) {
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
              pre: ({ children }: { children: React.ReactNode }) => {
                // Filter out empty pre blocks
                if (
                  !children ||
                  (typeof children === 'string' && children.trim() === '') ||
                  (Array.isArray(children) &&
                    children.every(child => typeof child === 'string' && child.trim() === ''))
                ) {
                  return null;
                }
                return <pre>{children}</pre>;
              },
              a: ({ children, href }: { children: React.ReactNode; href?: string }) => (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent-yellow-dark hover:text-accent-yellow underline"
                >
                  {children}
                </a>
              ),
              strong: ({ children }: { children: React.ReactNode }) => (
                <strong className={`font-semibold ${textColor}`}>{children}</strong>
              ),
              em: ({ children }: { children: React.ReactNode }) => <em className="italic">{children}</em>,
              table: ({ children }: { children: React.ReactNode }) => (
                <div className="overflow-x-auto mb-4">
                  <table className="min-w-full border-collapse border border-gray-300 dark:border-gray-600 rounded-lg">
                    {children}
                  </table>
                </div>
              ),
              thead: ({ children }: { children: React.ReactNode }) => (
                <thead className="bg-gray-100 dark:bg-gray-800">{children}</thead>
              ),
              tbody: ({ children }: { children: React.ReactNode }) => (
                <tbody className="bg-white dark:bg-gray-900">{children}</tbody>
              ),
              tr: ({ children }: { children: React.ReactNode }) => (
                <tr className="border-b border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800">
                  {children}
                </tr>
              ),
              th: ({ children }: { children: React.ReactNode }) => (
                <th className="px-4 py-3 text-left font-semibold text-gray-900 dark:text-gray-100 border-r border-gray-300 dark:border-gray-600 last:border-r-0">
                  {children}
                </th>
              ),
              td: ({ children }: { children: React.ReactNode }) => (
                <td className="px-4 py-3 text-gray-800 dark:text-gray-200 border-r border-gray-300 dark:border-gray-600 last:border-r-0">
                  {children}
                </td>
              ),
              hr: () => <hr className="border-warm-300 dark:border-dark-surface-400 my-4" />,
            };

            return (
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                {contentToRender}
              </ReactMarkdown>
            );
          })()}
        </div>
      ) : null}

      {/* Render tool execution component - it will parse and handle tools from message content */}
      <div className="mt-4">
        <div className="w-2/3 space-y-2">
          <ToolExecution chatId={chatId} message={message} messageIndex={messageIndex} />
        </div>
      </div>
    </div>
  );
}
