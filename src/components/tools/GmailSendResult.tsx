import React from 'react';
import { Mail, CheckCircle, User, MessageSquare } from 'lucide-react';

interface GmailSendResultProps {
  result: any;
  originalArgs?: Record<string, any>;
  className?: string;
}

export function GmailSendResult({ result, originalArgs, className = '' }: GmailSendResultProps) {
  // Extract relevant data from result
  const resultData = {
    success: result?.success !== false,
    message: result?.message || 'Email sent successfully',
    messageId: result?.messageId,
    threadId: result?.threadId,
    recipient: originalArgs?.to
  };

  return (
    <div className={`max-w-lg space-y-3 ${className}`}>
      {/* Success Status */}
      <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-3">
        <div className="flex items-center space-x-2 mb-2">
          <CheckCircle className="w-4 h-4 text-green-600 dark:text-green-400" />
          <span className="text-sm font-medium text-green-800 dark:text-green-300">
            Email Sent Successfully
          </span>
        </div>
        
        {resultData.recipient && (
          <div className="text-xs text-green-700 dark:text-green-400 mb-3">
            Message delivered to: <span className="font-medium">{resultData.recipient}</span>
          </div>
        )}

        {/* Result Metadata */}
        <div className="space-y-2">
          {resultData.messageId && (
            <div className="bg-green-25 dark:bg-green-900/10 p-2 rounded border border-green-200 dark:border-green-800">
              <div className="text-xs font-medium text-green-700 dark:text-green-400 mb-1">Message ID:</div>
              <div className="text-xs text-green-600 dark:text-green-500 font-mono break-all">
                {resultData.messageId}
              </div>
            </div>
          )}
          
          {resultData.threadId && (
            <div className="bg-green-25 dark:bg-green-900/10 p-2 rounded border border-green-200 dark:border-green-800">
              <div className="text-xs font-medium text-green-700 dark:text-green-400 mb-1">Thread ID:</div>
              <div className="text-xs text-green-600 dark:text-green-500 font-mono break-all">
                {resultData.threadId}
              </div>
            </div>
          )}

          {!resultData.messageId && !resultData.threadId && (
            <div className="text-xs text-green-600 dark:text-green-500">
              ✓ {resultData.message}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}