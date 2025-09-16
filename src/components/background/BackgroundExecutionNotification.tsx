import React, { useEffect, useState } from 'react';

import { Activity, Clock, X } from 'lucide-react';

interface BackgroundExecutionNotificationProps {
  toolName: string;
  reason: 'timeout' | 'default' | 'user_requested';
  executionId: string;
  onDismiss?: () => void;
  autoHide?: boolean;
  autoHideDelay?: number;
}

export const BackgroundExecutionNotification: React.FC<BackgroundExecutionNotificationProps> = ({
  toolName,
  reason,
  executionId,
  onDismiss,
  autoHide = true,
  autoHideDelay = 5000,
}) => {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    if (autoHide) {
      const timer = setTimeout(() => {
        setVisible(false);
        onDismiss?.();
      }, autoHideDelay);

      return () => clearTimeout(timer);
    }
  }, [autoHide, autoHideDelay, onDismiss]);

  const getMessage = () => {
    switch (reason) {
      case 'timeout':
        return `Tool "${toolName}" exceeded the timeout and is now running in the background.`;
      case 'user_requested':
        return `Tool "${toolName}" started in background mode as requested.`;
      case 'default':
      default:
        return `Tool "${toolName}" is running in the background to avoid blocking the UI.`;
    }
  };

  const getIcon = () => {
    switch (reason) {
      case 'timeout':
        return <Clock className="w-5 h-5 text-yellow-500" />;
      case 'user_requested':
      case 'default':
      default:
        return <Activity className="w-5 h-5 text-blue-500" />;
    }
  };

  const getBgColor = () => {
    switch (reason) {
      case 'timeout':
        return 'bg-yellow-50 border-yellow-200';
      case 'user_requested':
      case 'default':
      default:
        return 'bg-blue-50 border-blue-200';
    }
  };

  const getTextColor = () => {
    switch (reason) {
      case 'timeout':
        return 'text-yellow-800';
      case 'user_requested':
      case 'default':
      default:
        return 'text-blue-800';
    }
  };

  if (!visible) return null;

  return (
    <div className={`rounded-lg border p-3 ${getBgColor()}`}>
      <div className="flex items-start space-x-3">
        <div className="flex-shrink-0">{getIcon()}</div>
        <div className="flex-1 min-w-0">
          <p className={`text-sm font-medium ${getTextColor()}`}>Background Execution Started</p>
          <p className={`text-sm mt-1 ${getTextColor().replace('800', '700')}`}>{getMessage()}</p>
          <p className="text-xs text-gray-600 mt-1">
            Execution ID: <span className="font-mono">{executionId}</span>
          </p>
          <p className="text-xs text-gray-600">
            Use the background task monitor to check progress.
          </p>
        </div>
        {onDismiss && (
          <div className="flex-shrink-0">
            <button
              onClick={() => {
                setVisible(false);
                onDismiss();
              }}
              className="text-gray-400 hover:text-gray-600"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default BackgroundExecutionNotification;
