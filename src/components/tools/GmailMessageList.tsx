import React, { useState } from 'react';
import { Mail, ChevronDown, ChevronRight, Clock, User } from 'lucide-react';

interface GmailMessage {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  date: string;
  snippet: string;
}

interface GmailMessageListProps {
  messages: GmailMessage[];
  className?: string;
}

export function GmailMessageList({ messages, className = '' }: GmailMessageListProps) {
  const [expandedMessages, setExpandedMessages] = useState<Set<string>>(new Set());
  
  // Debug logging
  console.log('📧 GmailMessageList received:', { messages, messagesLength: messages?.length, messagesType: typeof messages });

  const toggleExpanded = (messageId: string) => {
    const newExpanded = new Set(expandedMessages);
    if (newExpanded.has(messageId)) {
      newExpanded.delete(messageId);
    } else {
      newExpanded.add(messageId);
    }
    setExpandedMessages(newExpanded);
  };

  const formatDate = (dateStr: string) => {
    try {
      const date = new Date(dateStr);
      const now = new Date();
      const diffTime = now.getTime() - date.getTime();
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      if (diffDays === 1) return 'Yesterday';
      if (diffDays < 7) return `${diffDays} days ago`;
      if (diffDays < 30) return `${Math.ceil(diffDays / 7)} weeks ago`;
      
      return date.toLocaleDateString();
    } catch {
      return dateStr;
    }
  };

  const extractSenderName = (from: string) => {
    // Extract name from "Name <allen@aglit.ai>" format
    const match = from.match(/^(.+?)\s*<(.+?)>$/);
    if (match) {
      return match[1].trim().replace(/['"]/g, '');
    }
    return from;
  };

  const extractSenderEmail = (from: string) => {
    // Extract email from "Name <allen@aglit.ai>" format
    const match = from.match(/<(.+?)>/);
    if (match) {
      return match[1];
    }
    return from;
  };

  if (!messages || !Array.isArray(messages) || messages.length === 0) {
    console.log('📧 No messages to display, showing empty state');
    return (
      <div className={`p-4 text-center text-warm-500 dark:text-dark-surface-500 ${className}`}>
        <Mail className="w-8 h-8 mx-auto mb-2 opacity-50" />
        <p className="text-sm">No emails found</p>
        <p className="text-xs mt-1 opacity-70">
          Received: {messages ? `${Array.isArray(messages) ? messages.length : typeof messages} items` : 'null'}
        </p>
      </div>
    );
  }

  return (
    <div className={`space-y-2 ${className}`}>
      <div className="flex items-center space-x-2 mb-3">
        <Mail className="w-4 h-4 text-warm-600 dark:text-dark-surface-600" />
        <h3 className="text-sm font-medium text-warm-700 dark:text-dark-surface-700">
          Gmail Messages ({messages.length})
        </h3>
      </div>
      
      {messages.map((message) => {
        const isExpanded = expandedMessages.has(message.id);
        const senderName = extractSenderName(message.from);
        const senderEmail = extractSenderEmail(message.from);
        
        return (
          <div
            key={message.id}
            className="border border-warm-200 dark:border-dark-surface-300 rounded-lg bg-white dark:bg-dark-surface-50 shadow-sm hover:shadow-md transition-shadow"
          >
            {/* Header - always visible */}
            <div
              className="p-3 cursor-pointer hover:bg-warm-50 dark:hover:bg-dark-surface-100 rounded-lg"
              onClick={() => toggleExpanded(message.id)}
            >
              <div className="flex items-start justify-between">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center space-x-2 mb-1">
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-warm-500 dark:text-dark-surface-500 flex-shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-warm-500 dark:text-dark-surface-500 flex-shrink-0" />
                    )}
                    <h4 className="text-sm font-medium text-warm-900 dark:text-dark-surface-900 truncate">
                      {message.subject || '(No subject)'}
                    </h4>
                  </div>
                  
                  <div className="flex items-center space-x-3 text-xs text-warm-600 dark:text-dark-surface-600">
                    <div className="flex items-center space-x-1">
                      <User className="w-3 h-3" />
                      <span className="font-medium">{senderName}</span>
                      {senderName !== senderEmail && (
                        <span className="opacity-70">({senderEmail})</span>
                      )}
                    </div>
                    <div className="flex items-center space-x-1">
                      <Clock className="w-3 h-3" />
                      <span>{formatDate(message.date)}</span>
                    </div>
                  </div>
                  
                  {!isExpanded && message.snippet && (
                    <p className="text-xs text-warm-500 dark:text-dark-surface-500 mt-2 line-clamp-2">
                      {message.snippet}
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Expanded content */}
            {isExpanded && (
              <div className="px-3 pb-3 border-t border-warm-100 dark:border-dark-surface-200">
                <div className="pt-3 space-y-3">
                  {/* Full snippet/content */}
                  {message.snippet && (
                    <div className="bg-warm-50 dark:bg-dark-surface-100 rounded p-3">
                      <h5 className="text-xs font-medium text-warm-700 dark:text-dark-surface-700 mb-2">
                        Preview:
                      </h5>
                      <p className="text-sm text-warm-800 dark:text-dark-surface-800 leading-relaxed">
                        {message.snippet}
                      </p>
                    </div>
                  )}
                  
                  {/* Metadata */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="font-medium text-warm-600 dark:text-dark-surface-600">Thread ID:</span>
                      <br />
                      <span className="text-warm-500 dark:text-dark-surface-500 font-mono">
                        {message.threadId}
                      </span>
                    </div>
                    <div>
                      <span className="font-medium text-warm-600 dark:text-dark-surface-600">Message ID:</span>
                      <br />
                      <span className="text-warm-500 dark:text-dark-surface-500 font-mono">
                        {message.id}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}