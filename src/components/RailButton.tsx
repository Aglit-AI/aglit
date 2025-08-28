import React from 'react';
import { LucideIcon } from 'lucide-react';

interface RailButtonProps {
  Icon: LucideIcon;
  label: string;
  selected?: boolean;
  onClick?: () => void;
  className?: string;
}

export function RailButton({ 
  Icon, 
  label, 
  selected = false, 
  onClick,
  className = "" 
}: RailButtonProps) {
  return (
    <button
      onClick={onClick}
      className={`grid place-items-center size-12 rounded-2xl transition ${selected ? "bg-accent-yellow/20 border border-accent-yellow shadow-sm" : "hover:border hover:border-accent-yellow"} ${className}`}
      title={label}
    >
      <Icon size={22} className="text-warm-800 dark:text-dark-bg-700" />
    </button>
  );
}
