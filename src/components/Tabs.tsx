import React from 'react';

export interface TabItem {
  value: string;
  label: string;
}

interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (value: string) => void;
  panels: Record<string, React.ReactNode>;
  className?: string;
}

export function Tabs({ items, value, onChange, panels, className = '' }: TabsProps) {
  return (
    <div className={className}>
      <div role="tablist" aria-label="tabs" className="flex gap-2 border-b border-warm-300 dark:border-dark-surface-400 mb-4">
        {items.map(item => (
          <button
            key={item.value}
            role="tab"
            aria-selected={value === item.value}
            aria-controls={`panel-${item.value}`}
            id={`tab-${item.value}`}
            onClick={() => onChange(item.value)}
            className={`px-4 py-2 rounded-t-lg border border-b-0 ${
              value === item.value
                ? 'bg-white dark:bg-dark-surface-100 text-warm-900 dark:text-dark-bg-800 border-warm-300 dark:border-dark-surface-400'
                : 'bg-warm-100 dark:bg-dark-surface-100/50 text-warm-700 dark:text-dark-surface-600 border-transparent hover:bg-warm-200 dark:hover:bg-dark-surface-200'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {items.map(item => (
        <div
          key={item.value}
          role="tabpanel"
          id={`panel-${item.value}`}
          aria-labelledby={`tab-${item.value}`}
          hidden={value !== item.value}
        >
          {panels[item.value]}
        </div>
      ))}
    </div>
  );
}

export default Tabs;

