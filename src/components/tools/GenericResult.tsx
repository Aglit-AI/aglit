import React from 'react';

import { RefreshCcw } from 'lucide-react';

import { ToolButton, ToolStatusMessage } from './ui';

interface GenericResultProps {
  result: {
    success?: boolean;
    message?: string;
    errorType?: string;
    providerId?: string;
  };
  onReauth?: () => void;
  className?: string;
}

export function GenericResult({ result, onReauth, className = '' }: GenericResultProps) {
  const isSuccess = result?.success !== false;
  const message =
    result?.message || (isSuccess ? 'Action completed successfully' : 'Action failed');
  const isAuthError = result?.errorType === 'auth';
  const providerName =
    result?.providerId === 'google'
      ? 'Google'
      : result?.providerId === 'microsoft'
        ? 'Microsoft'
        : 'the service';

  // For auth errors, combine message with reauth button
  if (!isSuccess && isAuthError && onReauth) {
    return (
      <div className={className}>
        <div className="p-3 bg-white dark:bg-white border border-red-200 dark:border-red-200 rounded">
          <div className="flex items-center justify-between">
            <div className="flex items-center">
              <div className="text-red-600 mr-2 text-sm">⚠️</div>
              <span className="text-red-700 dark:text-red-700 text-sm">{message}</span>
            </div>
            <button
              onClick={onReauth}
              className="inline-flex items-center px-3 py-1.5 ml-3 bg-yellow-200 hover:bg-yellow-100 text-warm-900 text-xs rounded border border-yellow-300 transition-colors shadow-sm"
            >
              <RefreshCcw size={12} className="mr-1.5" />
              Re-authenticate with {providerName}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={className}>
      <ToolStatusMessage type={isSuccess ? 'success' : 'error'} message={message} />
    </div>
  );
}
