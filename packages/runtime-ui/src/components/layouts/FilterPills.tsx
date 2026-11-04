import { memo } from 'react';

import { FilterPill } from './types';

interface FilterPillsProps {
  filters: FilterPill[];
  activeFilter: string;
  onFilterChange: (filterId: string) => void;
  className?: string;
}

/**
 * Clean, minimal filter pills
 */
export const FilterPills = memo(function FilterPills({
  filters,
  activeFilter,
  onFilterChange,
  className = '',
}: FilterPillsProps) {
  return (
    <div className={`overflow-x-auto scrollbar-hide ${className}`}>
      <div className="flex items-center gap-1.5 min-w-max">
        {filters.map(filter => {
          const isActive = activeFilter === filter.id;
          return (
            <button
              key={filter.id}
              onClick={() => onFilterChange(filter.id)}
              className={`flex-shrink-0 px-3 py-1.5 rounded-lg text-xs font-medium transition-all duration-200 ${
                isActive
                  ? 'border border-white/20 bg-white/10 text-white'
                  : 'bg-slate-800/50 text-slate-400 border border-slate-700/40 hover:bg-slate-800/70 hover:text-slate-300'
              }`}
            >
              <span>{filter.label}</span>
              {filter.count > 0 && (
                <span
                  className={`ml-1.5 text-[10px] ${isActive ? 'text-white/80' : 'text-slate-500'}`}
                >
                  {filter.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
});
