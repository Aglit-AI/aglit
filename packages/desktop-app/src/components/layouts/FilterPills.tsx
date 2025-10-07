import React from 'react';

import { FilterPill } from './types';

interface FilterPillsProps {
  filters: FilterPill[];
  activeFilter: string;
  onFilterChange: (filterId: string) => void;
  className?: string;
}

/**
 * Reusable filter pills component for consistent filtering UI
 */
export function FilterPills({
  filters,
  activeFilter,
  onFilterChange,
  className = '',
}: FilterPillsProps) {
  return (
    <div className={`overflow-x-auto scrollbar-hide ${className}`}>
      <div className="flex items-center gap-2 min-w-max">
        {filters.map(filter => {
          const isActive = activeFilter === filter.id;
          return (
            <button
              key={filter.id}
              onClick={() => onFilterChange(filter.id)}
              className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-200 ${
                isActive
                  ? 'sidebar-selected text-white shadow-sm'
                  : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-200 hover:bg-blue-100 dark:hover:bg-blue-800'
              }`}
            >
              <span>{filter.label}</span>
              <span className="ml-2 text-[10px] uppercase tracking-wide opacity-80">
                {filter.count}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
