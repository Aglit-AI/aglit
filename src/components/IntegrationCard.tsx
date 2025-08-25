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
      className={`text-left rounded-[22px] border border-[#2b2b2e] bg-[#141418]/90 shadow-lg px-5 py-6 hover:bg-[#1c1c1f] transition flex flex-col gap-2 ${className}`}
    >
      <div className="flex items-center gap-2">
        <Logo />
        <div className="text-[15px] font-semibold text-zinc-100">{title}</div>
      </div>
      <div className="text-sm text-zinc-400">{desc}</div>
    </button>
  );
}
