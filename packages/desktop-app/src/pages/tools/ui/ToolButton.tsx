import React from 'react';

import { LucideIcon } from 'lucide-react';

interface ToolButtonProps {
  onClick: () => void;
  icon?: LucideIcon;
  children: React.ReactNode;
  variant?: 'primary' | 'secondary' | 'success' | 'warning' | 'danger';
  size?: 'sm' | 'xs';
  className?: string;
  title?: string;
  disabled?: boolean;
}

export function ToolButton({
  onClick,
  icon: Icon,
  children,
  variant = 'secondary',
  size = 'xs',
  className = '',
  title,
  disabled = false,
}: ToolButtonProps) {
  const baseClasses =
    'inline-flex items-center font-medium rounded transition-colors focus:outline-none focus:ring-2 focus:ring-offset-1';

  const sizeClasses = {
    xs: 'px-2 py-1 text-xs space-x-1',
    sm: 'px-3 py-1.5 text-sm space-x-2',
  };

  const variantClasses = {
    primary: 'bg-blue-600 hover:bg-blue-700 text-white focus:ring-blue-500 disabled:bg-blue-300',
    secondary:
      'bg-warm-100 dark:bg-dark-surface-100 hover:bg-warm-200 dark:hover:bg-dark-surface-200 text-warm-700 dark:text-dark-surface-700 focus:ring-warm-500 disabled:bg-warm-50 disabled:text-warm-400',
    success:
      'bg-green-100 dark:bg-green-900/20 hover:bg-green-200 dark:hover:bg-green-900/30 text-green-700 dark:text-green-300 focus:ring-green-500 disabled:bg-green-50 disabled:text-green-400',
    warning:
      'bg-orange-100 dark:bg-orange-900/20 hover:bg-orange-200 dark:hover:bg-orange-900/30 text-orange-700 dark:text-orange-300 focus:ring-orange-500 disabled:bg-orange-50 disabled:text-orange-400',
    danger:
      'bg-red-100 dark:bg-red-900/20 hover:bg-red-200 dark:hover:bg-red-900/30 text-red-700 dark:text-red-300 focus:ring-red-500 disabled:bg-red-50 disabled:text-red-400',
  };

  const iconSize = size === 'xs' ? 'w-3 h-3' : 'w-4 h-4';

  return (
    <button
      onClick={onClick}
      className={`${baseClasses} ${sizeClasses[size]} ${variantClasses[variant]} ${className}`}
      title={title}
      disabled={disabled}
    >
      {Icon && <Icon className={iconSize} />}
      <span>{children}</span>
    </button>
  );
}
