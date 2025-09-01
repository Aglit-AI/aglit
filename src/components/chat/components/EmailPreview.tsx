import React from 'react';
import { Mail } from 'lucide-react';

interface EmailPreviewProps {
  arguments: Record<string, any>;
}

export function EmailPreview({ arguments: args }: EmailPreviewProps) {
  return (
    <div className={`bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded p-3 space-y-2`}>
      <div className="flex items-center space-x-2 mb-2">
        <Mail className="w-4 h-4 text-blue-600 dark:text-blue-400" />
        <span className="text-sm font-medium text-blue-800 dark:text-blue-300">
          Email Preview
        </span>
      </div>
      
      {args.to && (
        <div className="w-full">
          <span className="text-xs font-medium text-blue-700 dark:text-blue-400">To: </span>
          <span className="text-xs text-blue-800 dark:text-blue-300">{args.to}</span>
        </div>
      )}
      
      {args.cc && (
        <div className="w-full">
          <span className="text-xs font-medium text-blue-700 dark:text-blue-400">CC: </span>
          <span className="text-xs text-blue-800 dark:text-blue-300">{args.cc}</span>
        </div>
      )}
      
      {args.subject && (
        <div className="w-full">
          <span className="text-xs font-medium text-blue-700 dark:text-blue-400">Subject: </span>
          <span className="text-xs text-blue-800 dark:text-blue-300 font-medium">{args.subject}</span>
        </div>
      )}
      
      {args.body && (
        <div className="w-full">
          <span className="text-xs font-medium text-blue-700 dark:text-blue-400">Message: </span>
          <div className="w-full text-xs text-blue-800 dark:text-blue-300 bg-blue-25 dark:bg-blue-900/30 py-2 px-2 rounded mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap">
              {typeof args.body === 'string' ? args.body.replace(/\\n/g, '\n') : args.body}
          </div>
        </div>
      )}
    </div>
  );
}