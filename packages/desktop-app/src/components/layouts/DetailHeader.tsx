import React from 'react';
import { ActionConfig } from './types';
import { GradientButton } from '../universal/GradientButton';

interface DetailHeaderProps {
  title: string;
  subtitle?: string;
  actions?: ActionConfig[];
  children?: React.ReactNode;
}

/**
 * Standardized detail panel header with title, subtitle, and action buttons
 */
export function DetailHeader({
  title,
  subtitle,
  actions = [],
  children
}: DetailHeaderProps) {
  return (
    <div className="relative px-6 pt-6 pb-4">
      <div className="flex items-center justify-between">
        <div className="flex-1 min-w-0">
          <h1 className="text-2xl font-semibold text-neutral-900 dark:text-neutral-100 mb-2 truncate">
            {title}
          </h1>
          {subtitle && (
            <p className="text-neutral-600 dark:text-neutral-400 text-sm">
              {subtitle}
            </p>
          )}
          {children}
        </div>

        {actions.length > 0 && (
          <div className="absolute top-6 right-6 flex items-center gap-2">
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
  const { variant = 'secondary', size = 'md', disabled = false, loading = false } = action;

  if (variant === 'primary') {
    return (
      <GradientButton
        onClick={action.onClick}
        disabled={disabled || loading}
        variant="light"
        size={size}
      >
        {loading ? 'Loading...' : (
          <div className="flex items-center gap-2">
            {action.icon}
            <span>{action.label}</span>
          </div>
        )}
      </GradientButton>
    );
  }

  if (variant === 'danger') {
    return (
      <button
        onClick={action.onClick}
        disabled={disabled || loading}
        className="px-3 py-2 bg-red-100 dark:bg-red-900/20 hover:bg-red-200 dark:hover:bg-red-900/30 text-red-600 dark:text-red-400 rounded-lg transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {loading ? 'Loading...' : (
          <div className="flex items-center gap-2">
            {action.icon}
            <span>{action.label}</span>
          </div>
        )}
      </button>
    );
  }

  // Secondary variant (default)
  return (
    <button
      onClick={action.onClick}
      disabled={disabled || loading}
      className="px-3 py-2 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 rounded-lg transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {loading ? 'Loading...' : (
        <>
          {action.icon}
          {action.label}
        </>
      )}
    </button>
  );
}