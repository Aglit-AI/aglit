import React from 'react';

import { LucideIcon } from 'lucide-react';

interface ToolSectionHeaderProps {
  icon: LucideIcon;
  title: string;
  count?: number;
  className?: string;
}

export function ToolSectionHeader({
  icon: Icon,
  title,
  count,
  className = '',
}: ToolSectionHeaderProps) {
  return (
    <h5
      className={`text-xs font-medium text-warm-800 dark:text-dark-surface-800 mb-2 flex items-center space-x-2 ${className}`}
    >
      <Icon className="w-4 h-4" />
      <span>
        {title}
        {count !== undefined && ` (${count})`}
      </span>
    </h5>
  );
}
