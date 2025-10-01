import React from 'react';

export interface Tab {
  id: string;
  name: string;
  icon?: React.ReactNode;
}

type TabVariant = 'underline' | 'pills';

type TabTone = 'default' | 'glass';

interface FlexibleTabsProps {
  tabs: Tab[];
  activeTab: string;
  onTabChange: (tabId: string) => void;
  variant?: TabVariant;
  className?: string;
  tone?: TabTone;
}

export function FlexibleTabs({
  tabs,
  activeTab,
  onTabChange,
  variant = 'underline',
  className = '',
  tone = 'default',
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
    <div className={`w-full ${className}`}>
      <div className="px-6 overflow-x-auto">
        <div className="flex items-center gap-4 w-max">
          {tabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => onTabChange(tab.id)}
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-all relative whitespace-nowrap ${
                activeTab === tab.id
                  ? tone === 'glass'
                    ? 'text-blue-100 dark:text-blue-100 bg-white/10 dark:bg-white/10 border border-white/10 shadow-[inset_0_0_12px_rgba(148,163,184,0.15)] backdrop-blur-sm'
                    : 'text-neutral-900 dark:text-neutral-100 bg-neutral-200/80 dark:bg-neutral-700/50'
                  : tone === 'glass'
                    ? 'text-blue-100/60 dark:text-blue-100/60 hover:text-blue-100 dark:hover:text-blue-100 hover:bg-white/5 dark:hover:bg-white/5'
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
    </div>
  );
}
