import React from 'react';
import { CheckCircle, MessageSquare } from 'lucide-react';

interface ConversationCompleteProps {
  result: {
    success?: boolean;
    message?: string;
    summary?: string;
    reason?: string;
    conversationComplete?: boolean;
  };
}

export function ConversationComplete({ result }: ConversationCompleteProps) {
  return (
    <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-4">
      <div className="flex items-center space-x-3">
        <div className="flex-shrink-0">
          <CheckCircle className="w-6 h-6 text-green-600 dark:text-green-400" />
        </div>
        <div className="flex-1">
          <div className="flex items-center space-x-2">
            <MessageSquare className="w-4 h-4 text-green-600 dark:text-green-400" />
            <h3 className="text-sm font-medium text-green-800 dark:text-green-300">
              Conversation Complete
            </h3>
          </div>
          
          {result.summary && (
            <p className="mt-2 text-sm text-green-700 dark:text-green-400">
              <strong>Summary:</strong> {result.summary}
            </p>
          )}
          
          {result.reason && (
            <p className="mt-1 text-sm text-green-600 dark:text-green-500">
              <strong>Reason:</strong> {result.reason}
            </p>
          )}
          
          <div className="mt-3 text-xs text-green-600 dark:text-green-500 font-medium">
            ✓ No further responses needed
          </div>
        </div>
      </div>
    </div>
  );
}