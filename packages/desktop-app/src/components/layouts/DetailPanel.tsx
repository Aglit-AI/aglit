import { useTypedTranslation } from '@/i18n';

import { useEffect, useState } from 'react';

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
  paddingClassName = 'px-6 md:px-16 lg:px-32 xl:px-48',
}: TabNavigationProps) {
  return (
    <div className={`${paddingClassName} border-b border-slate-800/60 overflow-x-auto`}>
      <div className="flex min-w-max space-x-6 sm:space-x-8">
        {tabs.map(tab => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => onTabChange(tab.id)}
              className={`flex items-center gap-2 py-3 px-1 border-b-2 font-medium text-sm transition-colors ${
                isActive
                  ? 'border-sky-400 text-sky-400'
                  : 'border-transparent text-slate-500 hover:text-slate-300'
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
                    isActive ? 'bg-sky-900/50 text-sky-300' : 'bg-slate-800 text-slate-400'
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

function SidebarNavigation({
  tabs,
  activeTab,
  onTabChange,
}: {
  tabs: TabConfig[];
  activeTab: string;
  onTabChange: (tabId: string) => void;
}) {
  return (
    <aside className="border-r border-slate-800/90 bg-slate-900/95 p-3.5 sm:p-4">
      <div className="space-y-1">
        {tabs.map(tab => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left transition-colors ${
                isActive
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-400 hover:bg-slate-900/70 hover:text-slate-200'
              }`}
            >
              {tab.icon ? (
                <span
                  className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${
                    isActive
                      ? 'border-slate-700 bg-slate-800 text-white'
                      : 'border-slate-800 bg-slate-900 text-slate-400'
                  }`}
                >
                  {tab.icon}
                </span>
              ) : null}
              <span className="min-w-0 flex-1">
                <span className="truncate text-[12px] font-medium">{tab.label}</span>
                {tab.description ? (
                  <span className="mt-0.5 block text-[10px] text-slate-500">{tab.description}</span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </aside>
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
  titleIcon,
  subtitle,
  subtitleClassName,
  quickActions = [],
  renderHeader,
  headerPaddingClassName = 'px-6 md:px-16 lg:px-32 xl:px-48',
  tabPaddingClassName = 'px-6 md:px-16 lg:px-32 xl:px-48',
  contentPaddingClassName = 'px-6 md:px-16 lg:px-32 xl:px-48',
  tabNavigationVariant = 'tabs',
  onBack,
  emptyStateTitle = 'Select an item to view details',
  emptyStateDescription = 'Choose an item from the list to see more information',
  emptyStateIcon,
  activeTabId,
  onTabChange,
}: DetailPanelProps<T>) {
  const { t } = useTypedTranslation();
  const [internalActiveTab, setInternalActiveTab] = useState(tabs.length > 0 ? tabs[0].id : '');

  useEffect(() => {
    if (tabs.length === 0) {
      setInternalActiveTab('');
      return;
    }
    const hasActiveTab = tabs.some(tab => tab.id === internalActiveTab);
    if (!hasActiveTab) {
      setInternalActiveTab(tabs[0].id);
    }
  }, [tabs, internalActiveTab]);

  const resolvedActiveTab =
    activeTabId && tabs.some(tab => tab.id === activeTabId) ? activeTabId : internalActiveTab;

  const handleTabChange = (tabId: string) => {
    if (!activeTabId) {
      setInternalActiveTab(tabId);
    }
    onTabChange?.(tabId);
  };

  // Empty state when no item is selected
  if (!item) {
    return (
      <div className="flex-1 flex items-center justify-center bg-slate-950">
        <div className="text-center">
          {emptyStateIcon}
          <div className="text-slate-400 mb-2">{emptyStateTitle}</div>
          <div className="text-sm text-slate-500">{emptyStateDescription}</div>
        </div>
      </div>
    );
  }

  // Loading state
  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center bg-slate-950">
        <div className="flex items-center gap-3">
          <div className="w-5 h-5 border-2 border-sky-400 border-t-transparent rounded-full animate-spin" />
          <span className="text-slate-400">{t('common.status.loading')}</span>
        </div>
      </div>
    );
  }

  const activeTabConfig = tabs.find(tab => tab.id === resolvedActiveTab);
  const TabComponent = activeTabConfig?.component;

  const resolvedTitle = title ?? 'Details';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-slate-950">
      {/* Header */}
      {renderHeader ? (
        renderHeader(item)
      ) : (
        <DetailHeader
          title={resolvedTitle}
          titleIcon={titleIcon}
          subtitle={subtitle}
          subtitleClassName={subtitleClassName}
          actions={actions}
          quickActions={quickActions}
          className={headerPaddingClassName}
          onBack={onBack}
        />
      )}

      {tabNavigationVariant === 'sidebar' && tabs.length > 1 ? (
        <div className="grid min-h-0 flex-1 grid-cols-[224px,minmax(0,1fr)] overflow-hidden bg-slate-950 sm:grid-cols-[236px,minmax(0,1fr)]">
          <SidebarNavigation
            tabs={tabs}
            activeTab={resolvedActiveTab}
            onTabChange={handleTabChange}
          />
          <div className={`min-h-0 overflow-y-auto bg-slate-900/50 ${contentPaddingClassName}`}>
            {TabComponent ? (
              <TabComponent
                key={resolvedActiveTab}
                item={item}
                {...(activeTabConfig?.additionalProps || {})}
              />
            ) : (
              <div className="p-6">
                <div className="text-center text-slate-500">{t('dialogs.noContentAvailable')}</div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Tab Navigation */}
          {tabs.length > 1 && (
            <TabNavigation
              tabs={tabs}
              activeTab={resolvedActiveTab}
              onTabChange={handleTabChange}
              paddingClassName={tabPaddingClassName}
            />
          )}

          {/* Tab Content */}
          <div className={`flex-1 overflow-y-auto bg-slate-900/50 ${contentPaddingClassName}`}>
            {TabComponent ? (
              <TabComponent
                key={resolvedActiveTab}
                item={item}
                {...(activeTabConfig?.additionalProps || {})}
              />
            ) : (
              <div className="p-6">
                <div className="text-center text-slate-500">{t('dialogs.noContentAvailable')}</div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
