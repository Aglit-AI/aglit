import { useTypedTranslation } from '@/i18n';

import React, { memo } from 'react';

import { ArrowLeft } from 'lucide-react';

import { GradientButton } from '../GradientButton';
import { ActionConfig, QuickAction } from './types';

interface DetailHeaderProps {
  title: string;
  subtitle?: string;
  subtitleClassName?: string;
  titleIcon?: React.ReactNode;
  actions?: ActionConfig[];
  quickActions?: QuickAction[];
  children?: React.ReactNode;
  className?: string;
  onBack?: () => void;
}

/**
 * Standardized detail panel header with title, subtitle, and action buttons
 */
export const DetailHeader = memo(function DetailHeader({
  title,
  subtitle,
  subtitleClassName,
  titleIcon,
  actions = [],
  quickActions = [],
  children,
  className = 'px-6 md:px-16 lg:px-32 xl:px-48',
  onBack,
}: DetailHeaderProps) {
  const { t } = useTypedTranslation();
  return (
    <div className={`${className} pt-6 pb-4`}>
      <div className="flex flex-wrap items-start justify-between gap-2 sm:gap-4">
        {/* Header content - flexible, allows content to expand naturally */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-3 mb-2">
            {/* Back button - circular */}
            {onBack && (
              <button
                type="button"
                onClick={e => {
                  e.preventDefault();
                  e.stopPropagation();
                  onBack();
                }}
                className="flex-shrink-0 w-9 h-9 flex items-center justify-center rounded-full border border-slate-700/60 bg-slate-800/50 text-slate-400 hover:text-slate-200 hover:bg-slate-700 hover:border-slate-600 transition-colors"
                title={t('common.action.back')}
              >
                <ArrowLeft size={18} />
              </button>
            )}
            <div className="flex items-center gap-2 min-w-0">
              {titleIcon ? <span className="text-slate-300 flex-shrink-0">{titleIcon}</span> : null}
              <h1 className="text-2xl font-semibold text-slate-100 truncate">{title}</h1>
            </div>
            {/* Quick actions next to title */}
            {quickActions.length > 0 && (
              <div className="flex items-center gap-1">
                {quickActions.map(action => (
                  <button
                    key={action.id}
                    onClick={action.onClick}
                    disabled={action.disabled}
                    title={action.title}
                    className="p-1 text-slate-500 hover:text-slate-300 hover:bg-slate-800 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {action.icon}
                  </button>
                ))}
              </div>
            )}
          </div>
          {subtitle && <p className={subtitleClassName || 'text-slate-400 text-sm'}>{subtitle}</p>}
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
                  title={action.tooltip}
                  onClick={action.onClick}
                  disabled={action.disabled || action.loading}
                  variant={action.variant || 'secondary'}
                  size={action.size || 'md'}
                  className={action.id === 'enhance' ? 'animate-pulse-inner' : ''}
                >
                  {action.loading ? (
                    t('common.status.loading')
                  ) : (
                    <div className="flex items-center gap-2">
                      {action.icon}
                      <span>{action.label}</span>
                    </div>
                  )}
                </GradientButton>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
