import React from 'react';
import { Settings, Bot, Home, Bug, Wrench, Plus, MessageSquare, Clock } from 'lucide-react';
import { View, useChatStateStore } from '../stores/chatStateStore';
import { useAgentStore } from '../stores/agentStore';

interface SidebarProps {
  onNavigate?: (view: View) => void;
  currentView?: View;
  className?: string;
}

export function Sidebar({ onNavigate, currentView = 'home', className = '' }: SidebarProps) {
  const { chats, currentChatId, createChat, selectChat, setCurrentView } = useChatStateStore();
  const { agents, currentAgentId, setCurrentAgent } = useAgentStore();

  const isActiveView = (view: View) => currentView === view && currentView !== 'chat';

  // Helper to format relative time similar to previous implementation
  const formatRelativeTime = (date: Date | string | number | undefined) => {
    if (!date) return '';
    const d = date instanceof Date ? date : new Date(date);
    const now = new Date();
    const diff = now.getTime() - d.getTime();
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 7) return `${days} days ago`;
    return d.toLocaleDateString();
  };

  return (
    <aside className={`h-full w-72 px-4 py-6 border-r border-warm-300 dark:border-dark-surface-400 bg-cream-100/80 dark:bg-dark-surface-200/80 backdrop-blur ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      
      {/* Navigation - including New Agent */}

      <nav className="space-y-1 pt-4">

        <button
          onClick={() => onNavigate?.('home')}
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition ${isActiveView('home') ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'}`}
        >
          <Home size={16} />
          Home
        </button>
        <button
          onClick={() => onNavigate?.('agents')}
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition ${isActiveView('agents') ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'}`}
        >
          <Bot size={16} />
          Agents
        </button>
        <button
          onClick={() => onNavigate?.('tools')}
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition ${isActiveView('tools') ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'}`}
        >
          <Wrench size={16} />
          Tools
        </button>
        <button
          onClick={() => onNavigate?.('debug')}
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition ${isActiveView('debug') ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'}`}
        >
          <Bug size={16} />
          Debug
        </button>
        <button
          onClick={() => onNavigate?.('settings')}
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition ${isActiveView('settings') ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'}`}
        >
          <Settings size={16} />
          Settings
        </button>
      </nav>

      <div className="mt-6">
        <div className="text-xs uppercase tracking-wide text-warm-600 dark:text-dark-surface-600 mb-2">Recent Conversations</div>
        <div className="space-y-0.5 overflow-auto max-h-[60vh] pr-1">
          {chats.length === 0 ? (
            <div className="text-xs text-warm-600 dark:text-dark-surface-600 px-3">No conversations yet</div>
          ) : (
            chats.map((c) => {
              const updatedAt = (c as any).updatedAt || (c as any).lastUpdated || (c as any).createdAt;
              const messageCount = (c as any).messageCount ?? ((c as any).messages?.length ?? 0);
              const isSelected = currentChatId === c.id && currentView === 'chat';
              return (
                <button
                  key={c.id}
                  onClick={() => { selectChat(c.id); setCurrentView('chat'); }}
                  className={`w-full flex items-start gap-2 px-2 py-1.5 rounded-md text-sm transition text-left ${
                    isSelected
                      ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800'
                      : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'
                  }`}
                  title={c.title}
                >
                  <MessageSquare size={14} className={`mt-0.5 flex-shrink-0 ${isSelected ? 'opacity-100' : 'opacity-60'}`} />
                  <div className="flex-1 min-w-0">
                    <div className={`line-clamp-1 font-medium leading-snug ${isSelected ? '' : ''}`}>{c.title}</div>
                    <div className={`flex items-center gap-2 mt-0.5 text-xs ${isSelected ? 'text-warm-700 dark:text-dark-surface-400' : 'text-warm-500 dark:text-dark-surface-500'}`}>
                      <Clock size={12} />
                      <span>{formatRelativeTime(updatedAt)}</span>
                      {messageCount > 0 && (
                        <>
                          <span>•</span>
                          <span>{messageCount} messages</span>
                        </>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </aside>
  );
}
