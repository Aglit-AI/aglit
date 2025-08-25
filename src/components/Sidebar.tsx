import React from 'react';
import { Home, MessageSquare, Plug, Settings, Wrench, Bot, ListChecks } from 'lucide-react';
import { BrandIcon } from './BrandIcon';
import { RailButton } from './RailButton';
import { View } from '../stores/chatStore';

interface SidebarProps {
  onNavigate?: (view: View) => void;
  currentView?: View;
  className?: string;
}

export function Sidebar({ 
  onNavigate,
  currentView = 'home',
  className = "" 
}: SidebarProps) {
  return (
    <div className={`h-full w-24 px-6 py-8 relative ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      <div className="h-full rounded-[32px] bg-[#141418]/90 border border-[#2b2b2e] flex flex-col items-center py-4 gap-3 text-white shadow-xl">
        <BrandIcon small />
        <RailButton 
          Icon={Home} 
          label="Home" 
          selected={currentView === 'home'}
          onClick={() => onNavigate?.('home')}
        />
        <RailButton 
          Icon={MessageSquare} 
          label="Chat" 
          selected={currentView === 'chat-list' || currentView === 'chat'}
          onClick={() => onNavigate?.('chat-list')}
        />
        <RailButton 
          Icon={Wrench} 
          label="Tools" 
          selected={currentView === 'tools'}
          onClick={() => onNavigate?.('tools')}
        />
        <RailButton 
          Icon={Bot} 
          label="Agents" 
          selected={currentView === 'agents'}
          onClick={() => onNavigate?.('agents')}
        />
        <RailButton 
          Icon={ListChecks} 
          label="Tasks" 
          selected={currentView === 'tasks'}
          onClick={() => onNavigate?.('tasks')}
        />
        <div className="mt-auto w-full flex flex-col items-center gap-2">
          <div className="h-px w-8 bg-[#2b2b2e]" />
          <RailButton Icon={Settings} label="Settings" />
        </div>
      </div>
    </div>
  );
}
