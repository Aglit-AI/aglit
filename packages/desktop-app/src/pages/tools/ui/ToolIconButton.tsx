import React from 'react';

import { LucideIcon } from 'lucide-react';

interface ToolIconButtonProps {
  onClick: (e: React.MouseEvent) => void;
  icon: LucideIcon;
  title?: string;
  className?: string;
  disabled?: boolean;
  isActive?: boolean;
}

export function ToolIconButton({
  onClick,
  icon: Icon,
  title,
  className = '',
  disabled = false,
  isActive = false,
}: ToolIconButtonProps) {
  const baseClasses =
    'p-1 rounded transition-colors focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-warm-500';
  const hoverClasses = isActive
    ? 'bg-green-100 dark:bg-green-900/20 text-green-600 dark:text-green-400'
    : 'hover:bg-warm-100 dark:hover:bg-dark-surface-100 text-warm-500 dark:text-dark-surface-500 hover:text-warm-700 dark:hover:text-dark-surface-700';
  const disabledClasses = disabled ? 'opacity-50 cursor-not-allowed' : '';

  return (
    <button
      onClick={onClick}
      className={`${baseClasses} ${hoverClasses} ${disabledClasses} ${className}`}
      title={title}
      disabled={disabled}
    >
      <Icon className="w-3 h-3" />
    </button>
  );
}
