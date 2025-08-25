import React, { useState } from 'react';
import { Home, MessageSquare, Plug, Settings, Wrench } from 'lucide-react';
import { BrandIcon } from './BrandIcon';
import { RailButton } from './RailButton';
import { Assistant, RecentItem } from './types';

type View = 'home' | 'chat-list' | 'chat' | 'tools' | 'browser-automation';

interface SidebarProps {
  assistants?: Assistant[];
  recentItems?: RecentItem[];
  onAssistantSelect?: (_assistant: string) => void;
  onRecentItemSelect?: (_item: string) => void;
  onNavigate?: (view: View) => void;
  currentView?: View;
  className?: string;
}

export function Sidebar({ 
  assistants = [
    { name: "Default", isActive: true },
    { name: "Oncall" },
    { name: "Sales Ops" }
  ],
  recentItems = [
    { title: "Draft exec update" },
    { title: "PR triage for web" },
    { title: "Spend anomaly report" }
  ],
  onAssistantSelect,
  onRecentItemSelect,
  onNavigate,
  currentView = 'home',
  className = "" 
}: SidebarProps) {
  const [panelVisible, setPanelVisible] = useState(false);

  return (
    <div className={`h-full w-24 px-6 py-8 relative group ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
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
        <RailButton Icon={Plug} label="Integrations" />
        <div className="mt-auto w-full flex flex-col items-center gap-2">
          <div className="h-px w-8 bg-[#2b2b2e]" />
          <RailButton Icon={Settings} label="Settings" />
        </div>
      </div>
      
      {/* Hover‑reveal panel */}
      <aside
        onMouseEnter={() => setPanelVisible(true)}
        onMouseLeave={() => setPanelVisible(false)}
        className={`absolute left-20 top-0 h-full transition-all duration-300 ${panelVisible ? 'w-64 opacity-100' : 'w-0 opacity-0'} overflow-hidden border-r border-[#2b2b2e] bg-[#141418]/95 backdrop-blur-sm shadow-2xl`}
      >
        <div className="p-6">
          <section>
            <h2 className="text-sm font-semibold text-[#b71c2b] mb-2 tracking-wide uppercase">Assistants</h2>
            <div className="space-y-2">
              {assistants.map((assistant) => (
                <button 
                  key={assistant.name} 
                  onClick={() => onAssistantSelect?.(assistant.name)}
                  className="w-full flex items-center gap-2 rounded-xl bg-[#1c1c1f] px-3 py-2 text-sm text-zinc-200 hover:bg-[#2a2a2d]"
                >
                  <span className="h-[6px] w-[6px] rounded-full bg-[#b71c2b]" /> 
                  {assistant.name}
                </button>
              ))}
              <button className="w-full rounded-xl border border-[#2b2b2e] px-3 py-2 text-sm text-zinc-400 hover:bg-[#2a2a2d]">
                + New assistant
              </button>
            </div>
          </section>

          <section className="mt-6">
            <h2 className="text-sm font-semibold text-[#b71c2b] mb-2 tracking-wide uppercase">Recent</h2>
            <div className="space-y-2">
              {recentItems.map((item) => (
                <button 
                  key={item.title} 
                  onClick={() => onRecentItemSelect?.(item.title)}
                  className="w-full text-left rounded-xl bg-[#1c1c1f] px-3 py-2 text-sm text-zinc-200 hover:bg-[#2a2a2d]"
                >
                  {item.title}
                </button>
              ))}
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
