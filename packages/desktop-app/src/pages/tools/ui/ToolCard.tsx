import React from 'react';

interface ToolCardProps {
  children: React.ReactNode;
  className?: string;
  hoverable?: boolean;
  clickable?: boolean;
  onClick?: () => void;
  flexGrow?: boolean; // Allow card to grow in flex layouts
}

export function ToolCard({
  children,
  className = '',
  hoverable = false,
  clickable = false,
  onClick,
  flexGrow = false,
}: ToolCardProps) {
  // Use white background for clickable cards, neutral background for non-clickable
  const backgroundColor = clickable
    ? 'bg-white dark:bg-dark-surface-50'
    : 'bg-neutral-50 dark:bg-dark-surface-100';

  const baseClasses = flexGrow
    ? `w-full min-w-[300px] border border-warm-200 dark:border-dark-surface-300 rounded-lg ${backgroundColor} shadow-sm`
    : `w-full border border-warm-200 dark:border-dark-surface-300 rounded-lg ${backgroundColor} shadow-sm`;
  const interactiveClasses =
    hoverable || clickable ? 'hover:shadow-md transition-all duration-200' : '';
  const clickableClasses = clickable
    ? 'cursor-pointer focus:outline-none focus:ring-2 focus:ring-warm-500 focus:ring-offset-2'
    : '';

  const Component = clickable ? 'button' : 'div';

  return (
    <Component
      className={`${baseClasses} ${interactiveClasses} ${clickableClasses} ${className}`}
      onClick={clickable ? onClick : undefined}
    >
      {children}
    </Component>
  );
}
