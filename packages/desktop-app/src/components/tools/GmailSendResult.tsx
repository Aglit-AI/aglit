import React from 'react';
import { CheckCircle } from 'lucide-react';
import { EmailPreview } from '../chat/components/EmailPreview';

interface GmailSendResultProps {
  result: any;
  originalArgs?: Record<string, any>;
  className?: string;
}

export function GmailSendResult({ result, originalArgs, className = '' }: GmailSendResultProps) {
  return (
    <div className={`bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-3 ${className}`}>
      <div className="flex items-center space-x-2">
        <CheckCircle className="w-4 h-4 text-green-600 dark:text-green-400" />
        <span className="text-sm font-medium text-green-800 dark:text-green-300">
          Email sent successfully
        </span>
      </div>
    </div>
  );
}