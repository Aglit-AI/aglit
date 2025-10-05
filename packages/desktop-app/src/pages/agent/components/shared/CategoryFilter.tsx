import React from 'react';

interface CategoryBadge {
  id: string;
  name: string;
  count?: number;
}

interface CategoryFilterProps {
  categoryBadges: CategoryBadge[];
  selectedCategory: string;
  showOnlySelected: boolean;
  onCategoryBadgeClick: (categoryId: string) => void;
}

export function CategoryFilter({
  categoryBadges,
  selectedCategory,
  showOnlySelected,
  onCategoryBadgeClick,
}: CategoryFilterProps) {
  return (
    <div className="overflow-x-auto scrollbar-hide pb-2">
      <div className="flex items-center gap-2 min-w-max">
        {categoryBadges.map(badge => {
          const isActive =
            (badge.id === 'selected' && showOnlySelected) ||
            (badge.id !== 'selected' && !showOnlySelected && selectedCategory === badge.id);

          return (
            <button
              key={badge.id}
              onClick={() => onCategoryBadgeClick(badge.id)}
              className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-200 ${
                isActive
                  ? 'bg-blue-500 dark:bg-blue-600 text-white shadow-sm'
                  : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-600'
              }`}
            >
              <span>{badge.name}</span>
              {badge.count !== undefined && (
                <span className="ml-2 text-[10px] uppercase tracking-wide opacity-80">
                  {badge.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
