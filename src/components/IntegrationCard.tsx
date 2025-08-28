import React from 'react';
import { IntegrationCard as IntegrationCardType } from './types';

interface IntegrationCardProps extends IntegrationCardType {
  onClick?: () => void;
  className?: string;
}

export function IntegrationCard({ 
  key, 
  title, 
  desc, 
  Logo, 
  onClick,
  className = "" 
}: IntegrationCardProps) {
  return (
    <button 
      key={key}
      onClick={onClick}
      className={`text-left rounded-[22px] border border-warm-300 dark:border-dark-surface-400 bg-cream-100/90 dark:bg-dark-surface-200/90 shadow-lg px-5 py-6 hover:bg-warm-200 dark:hover:bg-dark-surface-300 transition flex flex-col gap-2 ${className}`}
    >
      <div className="flex items-center gap-2">
        <Logo />
        <div className="text-[15px] font-semibold text-warm-900 dark:text-dark-bg-800">{title}</div>
      </div>
      <div className="text-sm text-warm-600 dark:text-dark-surface-600">{desc}</div>
    </button>
  );
}
