import React from 'react';
import { GradientButton } from '../universal/GradientButton';
import { ActionConfig, QuickAction } from './types';

interface DetailHeaderProps {
  title: string;
  subtitle?: string;
  actions?: ActionConfig[];
  quickActions?: QuickAction[];
  children?: React.ReactNode;
  className?: string;
}

/**
 * Standardized detail panel header with title, subtitle, and action buttons
 */
export function DetailHeader({
  title,
  subtitle,
  actions = [],
  quickActions = [],
  children,
  className = 'px-12 sm:px-16 lg:px-20'
}: DetailHeaderProps) {
  return (
    <div className={`${className} pt-6 pb-4`}>
      <div className="flex flex-wrap items-start justify-between gap-2 sm:gap-4">
        {/* Header content - flexible, allows content to expand naturally */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-2">
            <h1 className="text-2xl font-semibold text-neutral-900 dark:text-neutral-100 truncate">
              {title}
            </h1>
            {/* Quick actions next to title */}
            {quickActions.length > 0 && (
              <div className="flex items-center gap-1">
                {quickActions.map(action => (
                  <button
                    key={action.id}
                    onClick={action.onClick}
                    disabled={action.disabled}
                    title={action.title}
                    className="p-1 text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {action.icon}
                  </button>
                ))}
              </div>
            )}
          </div>
          {subtitle && (
            <p className="text-neutral-600 dark:text-neutral-400 text-sm">
              {subtitle}
            </p>
          )}
          {children}
        </div>

        {/* Action buttons - fixed to the right, no width constraints */}
        {actions.length > 0 && (
          <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
            {actions.map(action => (
              <ActionButton key={action.id} action={action} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ActionButton({ action }: { action: ActionConfig }) {
  const { variant = 'secondary', size = 'md', disabled = false, loading = false, examplePhrase } = action;

  return (
    <div className="flex flex-col items-end gap-1">
      <GradientButton
        onClick={action.onClick}
        disabled={disabled || loading}
        variant={variant}
        size={size}
      >
        {loading ? 'Loading...' : (
          <div className="flex items-center gap-2">
            {action.icon}
            <span>{action.label}</span>
          </div>
        )}
      </GradientButton>
      {examplePhrase && !loading && (
        <p className="text-xs text-neutral-500 dark:text-neutral-400 italic max-w-xs text-right">
          e.g., "{examplePhrase}"
        </p>
      )}
    </div>
  );
}
