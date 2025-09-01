import React from 'react';
import { CheckCircle, AlertCircle, Info, AlertTriangle, LucideIcon } from 'lucide-react';

interface ToolStatusMessageProps {
  type: 'success' | 'error' | 'warning' | 'info';
  message: string;
  icon?: LucideIcon;
  className?: string;
}

export function ToolStatusMessage({ type, message, icon, className = '' }: ToolStatusMessageProps) {
  const configs = {
    success: {
      bgColor: 'bg-green-50 dark:bg-green-900/20',
      borderColor: 'border-green-200 dark:border-green-800',
      textColor: 'text-green-800 dark:text-green-300',
      iconColor: 'text-green-600 dark:text-green-400',
      defaultIcon: CheckCircle
    },
    error: {
      bgColor: 'bg-red-50 dark:bg-red-900/20',
      borderColor: 'border-red-200 dark:border-red-800',
      textColor: 'text-red-800 dark:text-red-300',
      iconColor: 'text-red-600 dark:text-red-400',
      defaultIcon: AlertCircle
    },
    warning: {
      bgColor: 'bg-orange-50 dark:bg-orange-900/20',
      borderColor: 'border-orange-200 dark:border-orange-800',
      textColor: 'text-orange-800 dark:text-orange-300',
      iconColor: 'text-orange-600 dark:text-orange-400',
      defaultIcon: AlertTriangle
    },
    info: {
      bgColor: 'bg-blue-50 dark:bg-blue-900/20',
      borderColor: 'border-blue-200 dark:border-blue-800',
      textColor: 'text-blue-800 dark:text-blue-300',
      iconColor: 'text-blue-600 dark:text-blue-400',
      defaultIcon: Info
    }
  };

  const config = configs[type];
  const IconComponent = icon || config.defaultIcon;

  return (
    <div className={`${config.bgColor} ${config.borderColor} border rounded-lg p-3 ${className}`}>
      <div className="flex items-center space-x-2">
        <IconComponent className={`w-4 h-4 ${config.iconColor}`} />
        <span className={`text-sm font-medium ${config.textColor}`}>
          {message}
        </span>
      </div>
    </div>
  );
}