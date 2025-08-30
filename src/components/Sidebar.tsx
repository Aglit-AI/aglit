import React from 'react';
import { MessagesSquare, Settings, Bot, ChevronRight, Home, Bug } from 'lucide-react';
import { View, useChatStore } from '../stores/chatStore';

interface SidebarProps {
  onNavigate?: (view: View) => void;
  currentView?: View;
  className?: string;
}

export function Sidebar({ onNavigate, currentView = 'home', className = '' }: SidebarProps) {
  const { chats, createChat, selectChat, setCurrentView } = useChatStore();

  const isActiveView = (view: View | 'conversations') => {
    if (view === 'conversations') return currentView === 'chat-list' || currentView === 'chat';
    return currentView === view;
  };

  return (
    <aside className={`h-full w-72 px-4 py-6 border-r border-warm-300 dark:border-dark-surface-400 bg-cream-100/80 dark:bg-dark-surface-200/80 backdrop-blur ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>

      <nav className="mt-4 space-y-1">
        <button
          onClick={() => onNavigate?.('home')}
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition ${isActiveView('home') ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'}`}
        >
          <Home size={16} />
          Home
        </button>
        <button
          onClick={() => onNavigate?.('chat-list')}
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition ${isActiveView('conversations') ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'}`}
        >
          <MessagesSquare size={16} />
          All Chats
        </button>
        <button
          onClick={() => onNavigate?.('agents')}
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition ${isActiveView('agents') ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'}`}
        >
          <Bot size={16} />
          Agents
        </button>
        <button
          onClick={() => onNavigate?.('agents-debug')}
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm transition ${isActiveView('agents-debug' as any) ? 'bg-warm-200 dark:bg-dark-surface-300 text-warm-900 dark:text-dark-bg-800' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700'}`}
        >
          <Bug size={16} />
          Agents Debug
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
        <div className="space-y-1 overflow-auto max-h-[50vh] pr-1">
          {chats.length === 0 ? (
            <div className="text-xs text-warm-600 dark:text-dark-surface-600 px-3">No conversations yet</div>
          ) : (
            chats.map((c) => (
              <button
                key={c.id}
                onClick={() => { selectChat(c.id); setCurrentView('chat'); }}
                className="w-full flex items-center gap-2 px-2 py-2 rounded-md text-sm hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70 text-warm-800 dark:text-dark-surface-700 transition"
                title={c.title}
              >
                <ChevronRight size={14} className="opacity-60" />
                <span className="line-clamp-1 text-left">{c.title}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </aside>
  );
}
