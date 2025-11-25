import React from 'react';

import { ProfileTag } from './ProfileCard';

interface FilterOption {
  id: string;
  name: string;
  count?: number;
}

interface ProfileFilterProps {
  availableTags?: ProfileTag[];
  selectedTags?: string[];
  statusFilters?: FilterOption[];
  selectedStatus?: string;
  onTagToggle: (tagId: string) => void;
  onStatusChange: (statusId: string) => void;
  onClearFilters: () => void;
}

const getTagColorClasses = (color: ProfileTag['color']) => {
  switch (color) {
    case 'blue':
      return 'bg-blue-900/40 text-blue-200';
    case 'green':
      return 'bg-green-900/40 text-green-200';
    case 'red':
      return 'bg-red-900/40 text-red-200';
    case 'yellow':
      return 'bg-yellow-900/40 text-yellow-200';
    case 'purple':
      return 'bg-purple-900/40 text-purple-200';
    case 'gray':
    default:
      return 'bg-slate-800 text-slate-200';
  }
};

export function ProfileFilter({
  availableTags = [],
  selectedTags = [],
  statusFilters = [],
  selectedStatus = 'all',
  onTagToggle,
  onStatusChange,
  onClearFilters,
}: ProfileFilterProps) {
  const hasActiveFilters = selectedTags.length > 0 || selectedStatus !== 'all';

  return (
    <div className="mb-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-medium text-slate-100">Filter Profiles</h3>
        {hasActiveFilters && (
          <button onClick={onClearFilters} className="text-xs text-slate-400 hover:text-slate-200">
            Clear All
          </button>
        )}
      </div>

      <div className="space-y-4">
        {/* Status Filters */}
        {statusFilters && statusFilters.length > 0 && (
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-2">Status</label>
            <div className="flex flex-wrap gap-2">
              {statusFilters.map(status => {
                const isActive = selectedStatus === status.id;
                return (
                  <button
                    key={status.id}
                    onClick={() => onStatusChange(status.id)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-200 ${
                      isActive
                        ? 'bg-sky-600 text-white shadow-sm'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {status.name}
                    {status.count !== undefined && (
                      <span className="ml-1 opacity-75">({status.count})</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Tag Filters */}
        {availableTags && availableTags.length > 0 && (
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-2">Tags</label>
            <div className="flex flex-wrap gap-2">
              {availableTags.map(tag => {
                const isSelected = selectedTags.includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    onClick={() => onTagToggle(tag.id)}
                    className={`text-xs px-2 py-1 rounded-full font-medium transition-all duration-200 ${
                      isSelected
                        ? `${getTagColorClasses(tag.color)} ring-2 ring-offset-1 ring-offset-slate-900 ring-sky-500`
                        : `${getTagColorClasses(tag.color)} opacity-60 hover:opacity-100`
                    }`}
                  >
                    {tag.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
