import React from 'react';
import { ProfileTag } from './ProfileCard';

interface FilterOption {
  id: string;
  name: string;
  count?: number;
}

interface ProfileFilterProps {
  availableTags: ProfileTag[];
  selectedTags: string[];
  statusFilters: FilterOption[];
  selectedStatus: string;
  onTagToggle: (tagId: string) => void;
  onStatusChange: (statusId: string) => void;
  onClearFilters: () => void;
}

const getTagColorClasses = (color: ProfileTag['color']) => {
  switch (color) {
    case 'blue':
      return 'bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200';
    case 'green':
      return 'bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200';
    case 'red':
      return 'bg-red-100 dark:bg-red-900 text-red-800 dark:text-red-200';
    case 'yellow':
      return 'bg-yellow-100 dark:bg-yellow-900 text-yellow-800 dark:text-yellow-200';
    case 'purple':
      return 'bg-purple-100 dark:bg-purple-900 text-purple-800 dark:text-purple-200';
    case 'gray':
    default:
      return 'bg-gray-100 dark:bg-gray-900 text-gray-800 dark:text-gray-200';
  }
};

export function ProfileFilter({
  availableTags,
  selectedTags,
  statusFilters,
  selectedStatus,
  onTagToggle,
  onStatusChange,
  onClearFilters,
}: ProfileFilterProps) {
  const hasActiveFilters = selectedTags.length > 0 || selectedStatus !== 'all';

  return (
    <div className="bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded-lg p-4 mb-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
          Filter Profiles
        </h3>
        {hasActiveFilters && (
          <button
            onClick={onClearFilters}
            className="text-xs text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
          >
            Clear All
          </button>
        )}
      </div>

      <div className="space-y-4">
        {/* Status Filters */}
        {statusFilters.length > 0 && (
          <div>
            <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-2">
              Status
            </label>
            <div className="flex flex-wrap gap-2">
              {statusFilters.map(status => {
                const isActive = selectedStatus === status.id;
                return (
                  <button
                    key={status.id}
                    onClick={() => onStatusChange(status.id)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-200 ${
                      isActive
                        ? 'bg-neutral-700 text-white shadow-sm'
                        : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-600'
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
        {availableTags.length > 0 && (
          <div>
            <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-2">
              Tags
            </label>
            <div className="flex flex-wrap gap-2">
              {availableTags.map(tag => {
                const isSelected = selectedTags.includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    onClick={() => onTagToggle(tag.id)}
                    className={`text-xs px-2 py-1 rounded-full font-medium transition-all duration-200 ${
                      isSelected
                        ? `${getTagColorClasses(tag.color)} ring-2 ring-offset-1 ring-neutral-400 dark:ring-neutral-500`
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