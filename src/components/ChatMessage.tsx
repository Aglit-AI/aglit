import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Message } from './types';

interface ChatMessageProps {
  message: Message;
  className?: string;
  isBrowserActive?: boolean;
}

export function ChatMessage({ 
  message, 
  className = "", 
  isBrowserActive = false 
}: ChatMessageProps) {
  const isUser = message.role === "user";
  
  return (
    <div className={`${className}`}>
      {isUser ? (
        <div className="flex justify-end mb-4 px-4">
          <div className="bg-[#b71c2b] text-white px-4 py-3 rounded-lg max-w-[85%] shadow-sm">
            <div className="markdown-content">
              <ReactMarkdown 
                remarkPlugins={[remarkGfm]}
                components={{
                  // Custom styling for markdown elements - simplified for user messages
                  p: ({ children }) => <p className="mb-0 leading-relaxed text-white">{children}</p>,
                  ul: ({ children }) => <ul className="list-disc list-inside mb-2 space-y-1 text-white">{children}</ul>,
                  ol: ({ children }) => <ol className="list-decimal list-inside mb-2 space-y-1 text-white">{children}</ol>,
                  li: ({ children }) => <li className="ml-2 text-white">{children}</li>,
                  code: ({ children, className }) => {
                    const isInline = !className;
                    return isInline ? (
                      <code className="bg-white/20 px-1 py-0.5 rounded text-sm font-mono text-white">
                        {children}
                      </code>
                    ) : (
                      <pre className="bg-white/20 p-3 rounded-lg overflow-x-auto mb-2">
                        <code className="text-sm font-mono text-white">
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
                      className="text-blue-200 hover:text-blue-100 underline"
                    >
                      {children}
                    </a>
                  ),
                  strong: ({ children }) => <strong className="font-semibold text-white">{children}</strong>,
                  em: ({ children }) => <em className="italic text-white">{children}</em>,
                }}
              >
                {message.content}
              </ReactMarkdown>
            </div>
          </div>
        </div>
      ) : (
        <div className="text-zinc-300 mb-4 px-4">
          <div className="bg-[#1a1a1d] rounded-lg p-4 shadow-sm">
            <div className="markdown-content">
              <ReactMarkdown 
                remarkPlugins={[remarkGfm]}
                components={{
                  // Custom styling for markdown elements
                  h1: ({ children }) => <h1 className="text-xl font-bold mb-3 mt-4 text-zinc-100">{children}</h1>,
                  h2: ({ children }) => <h2 className="text-lg font-semibold mb-3 mt-3 text-zinc-100">{children}</h2>,
                  h3: ({ children }) => <h3 className="text-base font-medium mb-2 mt-2 text-zinc-100">{children}</h3>,
                  p: ({ children }) => <p className="mb-3 leading-relaxed">{children}</p>,
                  ul: ({ children }) => <ul className="list-disc list-inside mb-3 space-y-2">{children}</ul>,
                  ol: ({ children }) => <ol className="list-decimal list-inside mb-3 space-y-2">{children}</ol>,
                  li: ({ children }) => <li className="ml-3 leading-relaxed">{children}</li>,
                  blockquote: ({ children }) => (
                    <blockquote className="border-l-4 border-zinc-600 pl-4 italic text-zinc-400 mb-3">
                      {children}
                    </blockquote>
                  ),
                  code: ({ children, className }) => {
                    const isInline = !className;
                    return isInline ? (
                      <code className="bg-zinc-800 px-1 py-0.5 rounded text-sm font-mono text-zinc-200">
                        {children}
                      </code>
                    ) : (
                      <pre className="bg-zinc-800 p-3 rounded-lg overflow-x-auto mb-3">
                        <code className="text-sm font-mono text-zinc-200">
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
                      className="text-blue-400 hover:text-blue-300 underline"
                    >
                      {children}
                    </a>
                  ),
                  strong: ({ children }) => <strong className="font-semibold text-zinc-100">{children}</strong>,
                  em: ({ children }) => <em className="italic">{children}</em>,
                  table: ({ children }) => (
                    <div className="overflow-x-auto mb-3">
                      <table className="min-w-full border border-zinc-600 rounded-lg">
                        {children}
                      </table>
                    </div>
                  ),
                  thead: ({ children }) => <thead className="bg-zinc-800">{children}</thead>,
                  tbody: ({ children }) => <tbody>{children}</tbody>,
                  tr: ({ children }) => <tr className="border-b border-zinc-600">{children}</tr>,
                  th: ({ children }) => <th className="px-3 py-2 text-left font-medium text-zinc-100">{children}</th>,
                  td: ({ children }) => <td className="px-3 py-2">{children}</td>,
                  hr: () => <hr className="border-zinc-600 my-4" />,
                }}
              >
                {message.content}
              </ReactMarkdown>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
