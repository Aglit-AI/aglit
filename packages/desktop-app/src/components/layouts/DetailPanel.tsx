import React, { useState } from 'react';
import { DetailPanelProps, TabConfig } from './types';
import { DetailHeader } from './DetailHeader';

interface TabNavigationProps {
  tabs: TabConfig[];
  activeTab: string;
  onTabChange: (tabId: string) => void;
}

function TabNavigation({ tabs, activeTab, onTabChange }: TabNavigationProps) {
  return (
    <div className="px-12 sm:px-16 lg:px-20 border-b border-neutral-200/60 dark:border-neutral-800/60">
      <div className="flex space-x-8">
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
              {tab.label}
              {tab.badge && (
                <span className={`ml-2 px-2 py-0.5 rounded-full text-xs ${
                  isActive
                    ? 'bg-sky-100 text-sky-700 dark:bg-sky-900 dark:text-sky-300'
                    : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-700 dark:text-neutral-400'
                }`}>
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
  quickActions = [],
  renderHeader,
  emptyStateTitle = 'Select an item to view details',
  emptyStateDescription = 'Choose an item from the list to see more information',
  emptyStateIcon
}: DetailPanelProps<T>) {
  const [activeTab, setActiveTab] = useState(tabs.length > 0 ? tabs[0].id : '');

  // Empty state when no item is selected
  if (!item) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center">
          {emptyStateIcon}
          <div className="text-neutral-500 dark:text-neutral-400 mb-2">
            {emptyStateTitle}
          </div>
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

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-white dark:bg-neutral-900">
      {/* Header */}
      {renderHeader ? (
        renderHeader(item)
      ) : (
        <DetailHeader
          title={title || 'Details'}
          subtitle={subtitle}
          actions={actions}
          quickActions={quickActions}
        />
      )}

      {/* Tab Navigation */}
      {tabs.length > 1 && (
        <TabNavigation
          tabs={tabs}
          activeTab={activeTab}
          onTabChange={setActiveTab}
        />
      )}

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto bg-neutral-100 dark:bg-neutral-800 px-12 sm:px-16 lg:px-20">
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
