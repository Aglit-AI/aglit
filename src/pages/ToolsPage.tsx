import React, { useState } from 'react';

import { Settings } from 'lucide-react';

import { ToolTabs } from '../components/tools/ToolTabs';

export function ToolsPage() {
  const [activeTab, setActiveTab] = useState<'builtin' | 'sources' | 'custom'>('builtin');

  return (
    <div className="h-full flex min-h-0">
      {/* Main Content */}
      <div className="flex-1 flex flex-col min-h-0">
        {/* Header */}
        <div className="flex items-center justify-between p-4 bg-white dark:bg-dark-surface-100">
          <div className="flex items-center gap-4 flex-1 min-w-0">
            <h1 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 truncate">
              Tools
            </h1>
          </div>

          <div className="flex items-center gap-2">
            <button
              className="flex items-center gap-2 px-3 py-2 bg-warm-100 dark:bg-dark-surface-200 hover:bg-warm-200 dark:hover:bg-dark-surface-300 text-warm-700 dark:text-dark-surface-700 rounded-lg transition-colors"
              title="Tool settings"
            >
              <Settings size={16} />
              Settings
            </button>
          </div>
        </div>

        <ToolTabs activeTab={activeTab} setActiveTab={setActiveTab} />
      </div>
    </div>
  );
}
