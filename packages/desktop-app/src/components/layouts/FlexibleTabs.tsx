import { useTypedTranslation } from '@/i18n';

import React, { memo } from 'react';

interface Tab {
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

export const FlexibleTabs = memo(function FlexibleTabs({
  tabs,
  activeTab,
  onTabChange,
  variant = 'underline',
  className = '',
  tone = 'default',
}: FlexibleTabsProps) {
  const { t } = useTypedTranslation();

  if (variant === 'underline') {
    // Original TabNavigation style
    return (
      <div className={`tab-strip w-full ${className}`}>
        <div className="px-12 sm:px-16 lg:px-20 pt-2 overflow-x-auto">
          <nav
            className="flex space-x-8 w-max"
            aria-label={tabs.map(tab => tab.name).join(', ') || t('common.action.view')}
          >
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
                    ? 'text-blue-100 bg-white/10 border border-white/10 shadow-[inset_0_0_12px_rgba(148,163,184,0.15)] backdrop-blur-sm'
                    : 'text-slate-100 bg-slate-800/80'
                  : tone === 'glass'
                    ? 'text-blue-100/60 hover:text-blue-100 hover:bg-white/5'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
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
});
