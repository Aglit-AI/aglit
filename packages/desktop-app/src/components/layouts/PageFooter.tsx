import React from 'react';

export interface FooterAction {
  id: string;
  label: string;
  icon?: React.ReactNode;
  variant?: 'primary' | 'secondary' | 'danger';
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
  tooltip?: string;
}

interface PageFooterProps {
  leftActions?: FooterAction[];
  rightActions?: FooterAction[];
  className?: string;
  paddingClassName?: string;
}

export function PageFooter({ leftActions = [], rightActions = [], className = '', paddingClassName }: PageFooterProps) {
  if (leftActions.length === 0 && rightActions.length === 0) {
    return null;
  }

  const paddingClass = paddingClassName ?? 'px-12 sm:px-16 lg:px-20';

  const getButtonClasses = (action: FooterAction) => {
    const baseClasses = 'inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium text-sm transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed';

    switch (action.variant) {
      case 'primary':
        return `${baseClasses} bg-sky-600 hover:bg-sky-700 text-white`;
      case 'danger':
        return `${baseClasses} bg-red-600 hover:bg-red-700 text-white`;
      case 'secondary':
      default:
        return `${baseClasses} bg-neutral-200 hover:bg-neutral-300 text-neutral-700 dark:bg-neutral-700 dark:hover:bg-neutral-600 dark:text-neutral-200`;
    }
  };

  return (
    <div className={`${paddingClass} flex items-center ${className}`}>
      <div className="flex items-center justify-between w-full">
        {/* Left Actions */}
        <div className="flex items-center gap-3">
          {leftActions.map(action => (
            <button
              key={action.id}
              onClick={action.onClick}
              disabled={action.disabled || action.loading}
              className={getButtonClasses(action)}
              title={action.disabled && action.tooltip ? action.tooltip : undefined}
            >
              {action.loading ? (
                <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
              ) : (
                action.icon
              )}
              {action.label}
            </button>
          ))}
        </div>

        {/* Right Actions */}
        <div className="flex items-center gap-3">
          {rightActions.map(action => (
            <button
              key={action.id}
              onClick={action.onClick}
              disabled={action.disabled || action.loading}
              className={getButtonClasses(action)}
              title={action.disabled && action.tooltip ? action.tooltip : undefined}
            >
              {action.loading ? (
                <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
              ) : (
                action.icon
              )}
              {action.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
