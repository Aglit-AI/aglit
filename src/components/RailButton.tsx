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
      className={`grid place-items-center size-11 rounded-2xl transition ${selected ? "bg-[#b71c2b]/20 border border-[#b71c2b] shadow-sm" : "hover:border hover:border-[#b71c2b]"} ${className}`}
      title={label}
    >
      <Icon size={18} className="text-white" />
    </button>
  );
}
