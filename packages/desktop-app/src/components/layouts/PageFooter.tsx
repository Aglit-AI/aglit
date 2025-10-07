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

export function PageFooter({
  leftActions = [],
  rightActions = [],
  className = '',
  paddingClassName,
}: PageFooterProps) {
  if (leftActions.length === 0 && rightActions.length === 0) {
    return null;
  }

  const paddingClass = paddingClassName ?? 'px-12 sm:px-16 lg:px-20';

  const getButtonClasses = (action: FooterAction) => {
    const baseClasses =
      'inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium text-sm transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-sky-400 dark:focus-visible:ring-offset-neutral-900 disabled:cursor-not-allowed disabled:shadow-none';

    if (action.disabled || action.loading) {
      return `${baseClasses} bg-neutral-200/80 dark:bg-neutral-800/70 text-neutral-500 dark:text-neutral-400 border border-neutral-200/80 dark:border-neutral-700/60`;
    }

    switch (action.variant) {
      case 'primary':
        return `${baseClasses} bg-sky-600 text-white shadow-sm hover:bg-sky-700 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-transform`;
      case 'danger':
        return `${baseClasses} bg-red-600 text-white shadow-sm hover:bg-red-700 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-transform`;
      case 'secondary':
      default:
        return `${baseClasses} bg-neutral-200 text-neutral-700 shadow-sm hover:bg-neutral-300 hover:text-neutral-900 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-transform dark:bg-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-600`;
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
