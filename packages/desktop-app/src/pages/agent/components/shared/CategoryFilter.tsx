import { PillButton } from '../../../../components/PillButton';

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
            <PillButton
              key={badge.id}
              onClick={() => onCategoryBadgeClick(badge.id)}
              active={isActive}
              width="fixed"
              count={badge.count}
            >
              {badge.name}
            </PillButton>
          );
        })}
      </div>
    </div>
  );
}
