import React from 'react';

interface CategoryPillsProps {
  categories?: Array<string | null | undefined> | null;
  className?: string;
  pillClassName?: string;
  emptyLabel?: string;
}

export function CategoryPills({
  categories,
  className = '',
  pillClassName = 'inline-flex items-center rounded-full bg-sky-100 text-sky-700 dark:bg-sky-900/60 dark:text-sky-200 px-3 py-1 text-xs font-semibold',
  emptyLabel,
}: CategoryPillsProps) {
  const normalized = Array.from(
    new Set(
      (categories || [])
        .map(category => (typeof category === 'string' ? category.trim() : ''))
        .filter(Boolean)
    )
  );

  if (normalized.length === 0) {
    if (!emptyLabel) {
      return null;
    }

    return (
      <div className={`${className} text-xs text-neutral-500 dark:text-neutral-400`}>
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className={`flex flex-wrap gap-2 ${className}`}>
      {normalized.map(category => (
        <span key={category} className={pillClassName}>
          {category}
        </span>
      ))}
    </div>
  );
}
