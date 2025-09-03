import React from 'react';

import { BuiltinTools } from './BuiltinTools';
import { CustomToolBuilder } from './CustomToolBuilder';
import { ToolSources } from './ToolSources';

interface ToolTabsProps {
  activeTab: 'builtin' | 'sources' | 'custom';
  setActiveTab: (tab: 'builtin' | 'sources' | 'custom') => void;
}

export function ToolTabs({ activeTab, setActiveTab }: ToolTabsProps) {
  const tabs = [
    { id: 'builtin', name: 'Built-in Tools', icon: '🔧' },
    { id: 'sources', name: 'Tool Sources', icon: '🔌' },
    { id: 'custom', name: 'Custom Tools', icon: '⚡' },
  ];

  return (
    <>
      {/* Tab Navigation */}
      <div className="px-8 pt-2 border-b border-warm-200 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100">
        <nav className="flex space-x-8" aria-label="Tabs">
          {tabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`pb-2 border-b-2 font-medium text-sm transition-colors ${
                activeTab === tab.id
                  ? 'border-yellow-500 text-yellow-600 dark:text-yellow-400'
                  : 'border-transparent text-warm-600 dark:text-dark-surface-600 hover:text-warm-900 dark:hover:text-dark-bg-800 hover:border-warm-300 dark:hover:border-dark-surface-500'
              }`}
            >
              {tab.name}
            </button>
          ))}
        </nav>
      </div>

      {/* Tab Content */}
      <div className="flex-1 min-h-0 flex flex-col">
        {activeTab === 'builtin' && <BuiltinTools />}
        {activeTab === 'sources' && <ToolSources />}
        {activeTab === 'custom' && <CustomToolBuilder />}
      </div>
    </>
  );
}
