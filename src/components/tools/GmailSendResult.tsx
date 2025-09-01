import React from 'react';
import { Mail, CheckCircle, User, MessageSquare } from 'lucide-react';

interface GmailSendResultProps {
  result: any;
  originalArgs?: Record<string, any>;
  className?: string;
}

export function GmailSendResult({ result, originalArgs, className = '' }: GmailSendResultProps) {
  // Extract email details from original arguments or result
  const emailData = {
    to: originalArgs?.to || result?.to,
    cc: originalArgs?.cc || result?.cc,
    bcc: originalArgs?.bcc || result?.bcc,
    subject: originalArgs?.subject || result?.subject,
    body: originalArgs?.body || result?.body,
    success: result?.success !== false,
    message: result?.message || result?.toString(),
    messageId: result?.messageId,
    threadId: result?.threadId
  };

  return (
    <div className={`max-w-lg space-y-3 ${className}`}>
      {/* Success/Status Header */}
      <div className="flex items-center space-x-2">
        <CheckCircle className="w-4 h-4 text-green-600" />
        <span className="text-xs font-medium text-green-800 dark:text-green-300">
          Email Sent Successfully
        </span>
      </div>

      {/* Email Details */}
      <div className="space-y-2">
        {emailData.to && (
          <div>
            <div className="flex items-center space-x-1 mb-1">
              <User className="w-3 h-3 text-warm-600 dark:text-dark-surface-600" />
              <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
                To:
              </span>
            </div>
            <div className="text-xs text-warm-900 dark:text-dark-surface-800 ml-4">
              {Array.isArray(emailData.to) ? emailData.to.join(', ') : emailData.to}
            </div>
          </div>
        )}

        {emailData.cc && (
          <div>
            <div className="flex items-center space-x-1 mb-1">
              <User className="w-3 h-3 text-warm-600 dark:text-dark-surface-600" />
              <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
                CC:
              </span>
            </div>
            <div className="text-xs text-warm-900 dark:text-dark-surface-800 ml-4">
              {Array.isArray(emailData.cc) ? emailData.cc.join(', ') : emailData.cc}
            </div>
          </div>
        )}

        {emailData.bcc && (
          <div>
            <div className="flex items-center space-x-1 mb-1">
              <User className="w-3 h-3 text-warm-600 dark:text-dark-surface-600" />
              <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
                BCC:
              </span>
            </div>
            <div className="text-xs text-warm-900 dark:text-dark-surface-800 ml-4">
              {Array.isArray(emailData.bcc) ? emailData.bcc.join(', ') : emailData.bcc}
            </div>
          </div>
        )}

        {emailData.subject && (
          <div>
            <div className="flex items-center space-x-1 mb-1">
              <MessageSquare className="w-3 h-3 text-warm-600 dark:text-dark-surface-600" />
              <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
                Subject:
              </span>
            </div>
            <div className="text-xs text-warm-900 dark:text-dark-surface-800 ml-4 font-medium">
              {emailData.subject}
            </div>
          </div>
        )}

        {emailData.body && (
          <div>
            <div className="flex items-center space-x-1 mb-1">
              <Mail className="w-3 h-3 text-warm-600 dark:text-dark-surface-600" />
              <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
                Message:
              </span>
            </div>
            <div className="text-xs text-warm-900 dark:text-dark-surface-800 ml-4 bg-warm-25 dark:bg-dark-surface-75 p-3 rounded border max-h-32 overflow-y-auto">
              <div className="whitespace-pre-wrap">
                {emailData.body.length > 300 ? `${emailData.body.substring(0, 300)}...` : emailData.body}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Metadata */}
      {(emailData.messageId || emailData.threadId) && (
        <div className="pt-2 border-t border-green-200 dark:border-green-800">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            {emailData.messageId && (
              <div>
                <span className="font-medium text-green-700 dark:text-green-400">Message ID:</span>
                <br />
                <span className="text-green-600 dark:text-green-500 font-mono">
                  {emailData.messageId}
                </span>
              </div>
            )}
            {emailData.threadId && (
              <div>
                <span className="font-medium text-green-700 dark:text-green-400">Thread ID:</span>
                <br />
                <span className="text-green-600 dark:text-green-500 font-mono">
                  {emailData.threadId}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}