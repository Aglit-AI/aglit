import React from 'react';
import { Mail } from 'lucide-react';

interface EmailPreviewProps {
  arguments: Record<string, any>;
  className?: string;
}

export function EmailPreview({ arguments: args, className = '' }: EmailPreviewProps) {
  return (
    <div className={`bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded p-3 space-y-2 ${className}`}>
      <div className="flex items-center space-x-2 mb-2">
        <Mail className="w-4 h-4 text-blue-600 dark:text-blue-400" />
        <span className="text-sm font-medium text-blue-800 dark:text-blue-300">
          Email Preview
        </span>
      </div>
      
      {args.to && (
        <div>
          <span className="text-xs font-medium text-blue-700 dark:text-blue-400">To: </span>
          <span className="text-xs text-blue-800 dark:text-blue-300">{args.to}</span>
        </div>
      )}
      
      {args.cc && (
        <div>
          <span className="text-xs font-medium text-blue-700 dark:text-blue-400">CC: </span>
          <span className="text-xs text-blue-800 dark:text-blue-300">{args.cc}</span>
        </div>
      )}
      
      {args.subject && (
        <div>
          <span className="text-xs font-medium text-blue-700 dark:text-blue-400">Subject: </span>
          <span className="text-xs text-blue-800 dark:text-blue-300 font-medium">{args.subject}</span>
        </div>
      )}
      
      {args.body && (
        <div>
          <span className="text-xs font-medium text-blue-700 dark:text-blue-400">Message: </span>
          <div className="text-xs text-blue-800 dark:text-blue-300 bg-blue-25 dark:bg-blue-900/30 p-2 rounded mt-1 max-h-32 overflow-y-auto">
            <div className="leading-relaxed">
              {args.body.length > 200 ? `${args.body.substring(0, 200)}...` : args.body}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}