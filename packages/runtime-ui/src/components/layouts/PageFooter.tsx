import { memo } from 'react';

import type { FooterAction } from './types';

export type { FooterAction } from './types';

interface PageFooterProps {
  leftActions?: FooterAction[];
  rightActions?: FooterAction[];
  className?: string;
  paddingClassName?: string;
}

export const PageFooter = memo(function PageFooter({
  leftActions = [],
  rightActions = [],
  className = '',
  paddingClassName,
}: PageFooterProps) {
  if (leftActions.length === 0 && rightActions.length === 0) {
    return null;
  }

  const paddingClass = paddingClassName ?? 'px-6 md:px-16 lg:px-32 xl:px-48';

  const getButtonClasses = (action: FooterAction) => {
    const baseClasses =
      'inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium text-sm transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-sky-400 focus-visible:ring-offset-slate-950 disabled:cursor-not-allowed disabled:shadow-none';

    if (action.disabled || action.loading) {
      return `${baseClasses} bg-slate-800/70 text-slate-500 border border-slate-700/60`;
    }

    switch (action.variant) {
      case 'primary':
        return `${baseClasses} bg-sky-600 text-white shadow-sm hover:bg-sky-700 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-transform`;
      case 'danger':
        return `${baseClasses} bg-red-600 text-white shadow-sm hover:bg-red-700 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-transform`;
      case 'secondary':
      default:
        return `${baseClasses} bg-slate-800 text-slate-200 border border-slate-700/60 shadow-sm hover:bg-slate-700 hover:border-slate-600 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-transform`;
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
});
