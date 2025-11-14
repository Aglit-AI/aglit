import React, { useEffect, useState } from 'react';

import { DetailHeader } from './DetailHeader';
import { DetailPanelProps, TabConfig } from './types';

interface TabNavigationProps {
  tabs: TabConfig[];
  activeTab: string;
  onTabChange: (tabId: string) => void;
  paddingClassName?: string;
}

function TabNavigation({
  tabs,
  activeTab,
  onTabChange,
  paddingClassName = 'px-12 sm:px-16 lg:px-20',
}: TabNavigationProps) {
  return (
    <div
      className={`${paddingClassName} border-b border-neutral-200/60 dark:border-neutral-800/60 overflow-x-auto`}
    >
      <div className="flex min-w-max space-x-6 sm:space-x-8">
        {tabs.map(tab => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => onTabChange(tab.id)}
              className={`flex items-center gap-2 py-3 px-1 border-b-2 font-medium text-sm transition-colors ${
                isActive
                  ? 'border-sky-400 text-sky-600 dark:text-sky-400'
                  : 'border-transparent text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
              {tab.statusIndicator ? (
                <span className="flex-shrink-0">{tab.statusIndicator}</span>
              ) : null}
              {tab.badge && (
                <span
                  className={`ml-2 px-2 py-0.5 rounded-full text-xs ${
                    isActive
                      ? 'bg-sky-100 text-sky-700 dark:bg-sky-900 dark:text-sky-300'
                      : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-700 dark:text-neutral-400'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Standardized detail panel with header, tabs, and content area
 */
export function DetailPanel<T>({
  item,
  tabs,
  actions = [],
  loading = false,
  title,
  subtitle,
  subtitleClassName,
  quickActions = [],
  renderHeader,
  headerPaddingClassName = 'px-12 sm:px-16 lg:px-20',
  tabPaddingClassName = 'px-12 sm:px-16 lg:px-20',
  contentPaddingClassName = 'px-12 sm:px-16 lg:px-20',
  emptyStateTitle = 'Select an item to view details',
  emptyStateDescription = 'Choose an item from the list to see more information',
  emptyStateIcon,
}: DetailPanelProps<T>) {
  const [activeTab, setActiveTab] = useState(tabs.length > 0 ? tabs[0].id : '');

  useEffect(() => {
    if (tabs.length === 0) {
      setActiveTab('');
      return;
    }
    const hasActiveTab = tabs.some(tab => tab.id === activeTab);
    if (!hasActiveTab) {
      setActiveTab(tabs[0].id);
    }
  }, [tabs, activeTab]);

  // Empty state when no item is selected
  if (!item) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center">
          {emptyStateIcon}
          <div className="text-neutral-500 dark:text-neutral-400 mb-2">{emptyStateTitle}</div>
          <div className="text-sm text-neutral-400 dark:text-neutral-500">
            {emptyStateDescription}
          </div>
        </div>
      </div>
    );
  }

  // Loading state
  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="flex items-center gap-3">
          <div className="w-5 h-5 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" />
          <span className="text-neutral-600 dark:text-neutral-400">Loading...</span>
        </div>
      </div>
    );
  }

  const activeTabConfig = tabs.find(tab => tab.id === activeTab);
  const TabComponent = activeTabConfig?.component;

  const resolvedTitle = title ?? 'Details';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-white dark:bg-neutral-900">
      {/* Header */}
      {renderHeader ? (
        renderHeader(item)
      ) : (
        <DetailHeader
          title={resolvedTitle}
          subtitle={subtitle}
          subtitleClassName={subtitleClassName}
          actions={actions}
          quickActions={quickActions}
          className={headerPaddingClassName}
        />
      )}

      {/* Tab Navigation */}
      {tabs.length > 1 && (
        <TabNavigation
          tabs={tabs}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          paddingClassName={tabPaddingClassName}
        />
      )}

      {/* Tab Content */}
      <div
        className={`flex-1 overflow-y-auto bg-neutral-100 dark:bg-neutral-800 ${contentPaddingClassName}`}
      >
        {TabComponent ? (
          <TabComponent key={activeTab} item={item} {...(activeTabConfig?.additionalProps || {})} />
        ) : (
          <div className="p-6">
            <div className="text-center text-neutral-500 dark:text-neutral-400">
              No content available for this tab
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
