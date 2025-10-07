import React from 'react';

import type { AgentExamplePhrase } from '@aglit-ai/types';

import { ExamplePhraseCarousel } from '../ExamplePhraseCarousel';
import { GradientButton } from '../GradientButton';
import { ActionConfig, QuickAction } from './types';

interface DetailHeaderProps {
  title: string;
  subtitle?: string;
  subtitleClassName?: string;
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
  subtitleClassName,
  actions = [],
  quickActions = [],
  children,
  className = 'px-12 sm:px-16 lg:px-20',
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
            <p className={subtitleClassName || 'text-neutral-600 dark:text-neutral-400 text-sm'}>
              {subtitle}
            </p>
          )}
          {children}
        </div>

        {/* Action buttons - fixed to the right, no width constraints */}
        {actions.length > 0 && (
          <div className="flex flex-col items-end gap-1 flex-shrink-0">
            {/* Buttons row */}
            <div className="flex items-center gap-1 sm:gap-2">
              {actions.map(action => (
                <GradientButton
                  key={action.id}
                  onClick={action.onClick}
                  disabled={action.disabled || action.loading}
                  variant={action.variant || 'secondary'}
                  size={action.size || 'md'}
                  className={action.id === 'enhance' ? 'animate-pulse-inner' : ''}
                >
                  {action.loading ? (
                    'Loading...'
                  ) : (
                    <div className="flex items-center gap-2">
                      {action.icon}
                      <span>{action.label}</span>
                    </div>
                  )}
                </GradientButton>
              ))}
            </div>
            {/* Example phrases row - fixed height to prevent layout shift */}
            <div className="h-4 flex items-center justify-end">
              {(() => {
                // Collect all example phrases from all actions
                const allPhrases = actions.reduce<AgentExamplePhrase[]>((acc, action) => {
                  if (action.loading) {
                    return acc;
                  }

                  if (action.examplePhrases && action.examplePhrases.length > 0) {
                    action.examplePhrases.forEach(example => {
                      const phrase = (example?.phrase || '').trim();
                      if (!phrase) return;
                      acc.push({
                        phrase,
                        ...(example.safeForAutoLaunch ? { safeForAutoLaunch: true } : {}),
                      });
                    });
                  } else if (action.examplePhrase) {
                    const phrase = action.examplePhrase.trim();
                    if (phrase) {
                      acc.push({ phrase });
                    }
                  }

                  return acc;
                }, []);

                // Find the action with example phrases (typically the Enhance button)
                const actionWithPhrases = actions.find(
                  action =>
                    !action.loading && (action.examplePhrases?.length || action.examplePhrase)
                );

                return allPhrases.length > 0 && actionWithPhrases ? (
                  <ExamplePhraseCarousel
                    phrases={allPhrases}
                    variant="action-hint"
                    onClick={phrase => {
                      if (actionWithPhrases.onPhraseClick) {
                        actionWithPhrases.onPhraseClick(phrase);
                      } else {
                        actionWithPhrases.onClick();
                      }
                    }}
                  />
                ) : null;
              })()}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
