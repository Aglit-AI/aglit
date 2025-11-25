import React from 'react';

import { ArrowLeft } from 'lucide-react';

import { ActionConfig, QuickAction, TabConfig } from './types';

interface FullPageDetailProps<T> {
  item: T | null;
  onBack: () => void;
  backLabel?: string;

  // Header
  title?: string;
  subtitle?: string;
  icon?: React.ReactNode;
  quickActions?: QuickAction[];

  // Tabs
  tabs?: TabConfig[];
  activeTabId?: string;
  onTabChange?: (tabId: string) => void;

  // Actions
  actions?: ActionConfig[];

  // Loading state
  loading?: boolean;

  // Custom content (if not using tabs)
  children?: React.ReactNode;
}

/**
 * Full-page detail view with back navigation
 */
export function FullPageDetail<T>({
  item,
  onBack,
  backLabel = 'Back',
  title,
  subtitle,
  icon,
  quickActions,
  tabs,
  activeTabId,
  onTabChange,
  actions,
  loading = false,
  children,
}: FullPageDetailProps<T>) {
  const activeTab = tabs?.find(tab => tab.id === activeTabId) || tabs?.[0];

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="flex items-center gap-3 text-slate-500">
          <div className="w-6 h-6 border-2 border-slate-700 border-t-sky-400 rounded-full animate-spin" />
          <span>Loading...</span>
        </div>
      </div>
    );
  }

  if (!item) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-slate-500">Item not found</div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      {/* Header with back button */}
      <div className="flex-shrink-0 px-6 pt-6 pb-4 border-b border-slate-800/50">
        <div className="max-w-4xl mx-auto">
          {/* Back button */}
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 text-sm text-slate-400 hover:text-slate-200 transition-colors mb-4"
          >
            <ArrowLeft size={16} />
            <span>{backLabel}</span>
          </button>

          {/* Title row */}
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-4">
              {icon && (
                <div className="flex-shrink-0 w-12 h-12 rounded-xl bg-slate-800/70 border border-slate-700/50 flex items-center justify-center">
                  {icon}
                </div>
              )}
              <div>
                <h1 className="text-xl font-semibold text-slate-100">{title}</h1>
                {subtitle && <p className="text-sm text-slate-500 mt-0.5 max-w-lg">{subtitle}</p>}
              </div>
            </div>

            {/* Quick actions */}
            {quickActions && quickActions.length > 0 && (
              <div className="flex items-center gap-2">
                {quickActions.map(action => (
                  <button
                    key={action.id}
                    type="button"
                    onClick={action.onClick}
                    disabled={action.disabled}
                    title={action.title}
                    className="p-2 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-800/50 transition-colors disabled:opacity-50"
                  >
                    {action.icon}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Tabs */}
          {tabs && tabs.length > 0 && onTabChange && (
            <div className="flex items-center gap-1 mt-6 -mb-4 border-b border-slate-800/50">
              {tabs.map(tab => {
                const isActive = tab.id === activeTabId || (!activeTabId && tab === tabs[0]);
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => onTabChange(tab.id)}
                    className={`px-4 py-3 text-sm font-medium transition-colors border-b-2 -mb-px ${
                      isActive
                        ? 'text-sky-400 border-sky-400'
                        : 'text-slate-500 border-transparent hover:text-slate-300'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      {tab.icon}
                      {tab.label}
                      {tab.badge && (
                        <span className="text-xs px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                          {tab.badge}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-4xl mx-auto px-6 py-6">
          {children ? (
            children
          ) : activeTab ? (
            <activeTab.component item={item} {...(activeTab.additionalProps || {})} />
          ) : null}
        </div>
      </div>

      {/* Footer actions */}
      {actions && actions.length > 0 && (
        <div className="flex-shrink-0 px-6 py-4 border-t border-slate-800/50">
          <div className="max-w-4xl mx-auto flex items-center justify-end gap-3">
            {actions.map(action => (
              <button
                key={action.id}
                type="button"
                onClick={() => action.onClick()}
                disabled={action.disabled || action.loading}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-colors disabled:opacity-50 ${
                  action.variant === 'primary'
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-400/30 hover:bg-sky-500/30'
                    : 'text-slate-400 border border-slate-700/50 hover:bg-slate-800/50 hover:text-slate-300'
                }`}
              >
                {action.loading && (
                  <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                )}
                {action.icon}
                <span>{action.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
