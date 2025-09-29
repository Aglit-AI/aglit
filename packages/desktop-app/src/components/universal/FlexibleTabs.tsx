import React from 'react';

export interface Tab {
  id: string;
  name: string;
  icon?: React.ReactNode;
}

type TabVariant = 'underline' | 'pills';

interface FlexibleTabsProps {
  tabs: Tab[];
  activeTab: string;
  onTabChange: (tabId: string) => void;
  variant?: TabVariant;
  className?: string;
}

export function FlexibleTabs({
  tabs,
  activeTab,
  onTabChange,
  variant = 'underline',
  className = '',
}: FlexibleTabsProps) {
  if (variant === 'underline') {
    // Original TabNavigation style
    return (
      <div className={`tab-strip w-full ${className}`}>
        <div className="px-12 sm:px-16 lg:px-20 pt-2 overflow-x-auto">
          <nav className="flex space-x-8 w-max" aria-label="Tabs">
            {tabs.map(tab => (
              <button
                key={tab.id}
                onClick={() => onTabChange(tab.id)}
                className={`pb-2 border-b-2 font-medium text-xs transition-colors flex items-center gap-2 tab-link whitespace-nowrap ${
                  activeTab === tab.id ? 'tab-link-active' : ''
                }`}
              >
                {tab.icon}
                {tab.name}
              </button>
            ))}
          </nav>
        </div>
      </div>
    );
  }

  // Pills variant for modals
  return (
    <div className={`bg-white dark:bg-neutral-800 w-full ${className}`}>
      <div className="px-6 overflow-x-auto">
        <div className="flex items-center gap-4 w-max">
          {tabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => onTabChange(tab.id)}
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors relative whitespace-nowrap ${
                activeTab === tab.id
                  ? 'text-sky-600 dark:text-sky-300 bg-sky-50 dark:bg-sky-900/20'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-700'
              }`}
            >
              {tab.icon}
              {tab.name}
              {activeTab === tab.id && (
                <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-sky-500 rounded-full" />
              )}
            </button>
          ))}
        </div>
      </div>
      <div className="border-t border-neutral-200 dark:border-neutral-700 -mx-6" />
    </div>
  );
}