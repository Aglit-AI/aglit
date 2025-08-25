import React, { useState, useRef, useEffect } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  RefreshCw,
  Search,
  Star,
  Plus,
  Settings,
  Download,
  MoreVertical,
  X,
  Bot,
  ListChecks,
} from 'lucide-react';

interface Tab {
  id: string;
  title: string;
  url: string;
  favicon?: string;
  isLoading: boolean;
  isSecure: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

interface ToolbarProps {
  tabs: Tab[];
  activeTab: Tab | null;
  activeTabId: string | null;
  onTabActivate: (tabId: string) => void;
  onTabCreate: () => void;
  onTabClose: (tabId: string) => void;
  onNavigate: (url: string) => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onReload: () => void;
  onStop: () => void;
  onBookmark: () => void;
  assistantExpanded?: boolean;
  onAssistantToggle?: () => void;
  tasksOpen?: boolean;
  onTasksToggle?: () => void;
  extensions?: string[];
}

export const Toolbar: React.FC<ToolbarProps> = ({
  tabs,
  activeTab,
  activeTabId,
  onTabActivate,
  onTabCreate,
  onTabClose,
  onNavigate,
  onGoBack,
  onGoForward,
  onReload,
  onStop,
  onBookmark,
  assistantExpanded = false,
  onAssistantToggle,
  tasksOpen = false,
  onTasksToggle,
  extensions = [],
}) => {
  const [urlInput, setUrlInput] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const urlInputRef = useRef<HTMLInputElement>(null);

  // Update URL input when active tab changes
  useEffect(() => {
    if (activeTab) {
      setUrlInput(activeTab.url);
    }
  }, [activeTab?.url]);

  const handleUrlSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setIsEditing(false);
    if (urlInput.trim()) {
      onNavigate(urlInput.trim());
    }
  };

  const handleUrlFocus = () => {
    setIsEditing(true);
    urlInputRef.current?.select();
  };

  const handleUrlBlur = () => {
    setIsEditing(false);
    if (activeTab) {
      setUrlInput(activeTab.url);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setIsEditing(false);
      if (activeTab) {
        setUrlInput(activeTab.url);
      }
      urlInputRef.current?.blur();
    }
  };

  const handleTabClick = (tabId: string, event: React.MouseEvent) => {
    event.preventDefault();
    onTabActivate(tabId);
  };

  const handleTabClose = (tabId: string, event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onTabClose(tabId);
  };

  const handleNewTabClick = (event: React.MouseEvent) => {
    event.preventDefault();
    onTabCreate();
  };

  const getSecurityIcon = () => {
    if (!activeTab?.url.startsWith('http')) return null;
    
    if (activeTab.isSecure) {
      return (
        <div className="h-4 w-4 text-green-400" title="Secure connection">
          🔒
        </div>
      );
    }
    
    return (
      <div className="h-4 w-4 text-red-400" title="Insecure connection">
        ⚠️
      </div>
    );
  };

  const getLoadingIcon = () => {
    if (activeTab?.isLoading) {
      return (
        <RefreshCw className="h-4 w-4 animate-spin text-slate-700" />
      );
    }
    return (
      <RefreshCw className="h-4 w-4 text-slate-700" />
    );
  };

  return (
    <div className="flex flex-col bg-[#1a1a1d] border-b border-[#2b2b2e]">
      {/* Tabs in title bar area */}
      <div className="flex h-10 items-end gap-1 border-b border-[#2b2b2e] bg-[#141418] px-2" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={(e) => handleTabClick(tab.id, e)}
            className={`group relative flex h-8 min-w-[140px] max-w-[260px] items-center gap-2 rounded-t-lg px-3 text-sm transition-all duration-200 ${
              activeTabId === tab.id
                ? "bg-[#1a1a1d] text-zinc-300 shadow-[0_-1px_0_0_#2b2b2e_inset]"
                : "bg-[#0a0a0a] text-zinc-500 hover:bg-[#1a1a1d] hover:text-zinc-300"
            }`}
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            title={tab.title || tab.url}
          >
            {/* Tab Icon */}
            {tab.isLoading ? (
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#2b2b2e] border-t-zinc-400" />
            ) : tab.favicon ? (
              <img 
                src={tab.favicon} 
                alt="" 
                className="h-4 w-4 object-contain"
                onError={(e) => {
                  (e.target as HTMLImageElement).style.display = 'none';
                }}
              />
            ) : (
              <div className="h-4 w-4 rounded bg-[#2b2b2e]" />
            )}

            {/* Tab Title */}
            <span className="min-w-0 flex-1 truncate">
              {tab.title || 'New Tab'}
            </span>

            {/* Security Icon */}
            {tab.url.startsWith('http') && (
              <div className="h-3 w-3 text-green-400" title={tab.isSecure ? "Secure connection" : "Insecure connection"}>
                {tab.isSecure ? "🔒" : "⚠️"}
              </div>
            )}

            {/* Close Button */}
            <button
              onClick={(e) => handleTabClose(tab.id, e)}
              className="ml-1 rounded-sm p-0.5 opacity-0 group-hover:opacity-100 hover:bg-[#2b2b2e] transition-all"
              title="Close tab"
            >
              <X className="h-3 w-3 text-zinc-500" />
            </button>
          </button>
        ))}

        {/* New Tab Button */}
        <button
          onClick={handleNewTabClick}
          className="flex h-8 w-8 items-center justify-center rounded-t-lg bg-[#0a0a0a] text-zinc-500 hover:bg-[#1a1a1d] hover:text-zinc-300 transition-colors"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          title="New tab"
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>

      {/* Toolbar */}
      <div className="flex h-12 items-center gap-2 bg-[#1a1a1d] px-3">
        {/* Navigation Controls */}
        <button 
          onClick={onGoBack}
          disabled={!activeTab?.canGoBack}
          className="rounded-md p-2 hover:bg-[#2a2a2d] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          aria-label="Go back"
          title="Go back"
        >
          <ArrowLeft className="h-4 w-4 text-zinc-300" />
        </button>

        <button 
          onClick={onGoForward}
          disabled={!activeTab?.canGoForward}
          className="rounded-md p-2 hover:bg-[#2a2a2d] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          aria-label="Go forward"
          title="Go forward"
        >
          <ArrowRight className="h-4 w-4 text-zinc-300" />
        </button>

        <button 
          onClick={activeTab?.isLoading ? onStop : onReload}
          className="rounded-md p-2 hover:bg-[#2a2a2d] transition-colors"
          aria-label={activeTab?.isLoading ? "Stop loading" : "Reload"}
          title={activeTab?.isLoading ? "Stop loading" : "Reload"}
        >
          {activeTab?.isLoading ? (
            <RefreshCw className="h-4 w-4 animate-spin text-zinc-300" />
          ) : (
            <RefreshCw className="h-4 w-4 text-zinc-300" />
          )}
        </button>

        {/* URL Address Bar */}
        <form onSubmit={handleUrlSubmit} className="flex min-w-0 grow items-center gap-2 rounded-full border border-[#2b2b2e] bg-[#0a0a0a] px-3 py-1.5 shadow-sm focus-within:border-[#9c1c2a] focus-within:ring-2 focus-within:ring-[#9c1c2a]/20 transition-all">
          {getSecurityIcon()}
          <Search className="h-4 w-4 text-zinc-500" />
          <input
            ref={urlInputRef}
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onFocus={handleUrlFocus}
            onBlur={handleUrlBlur}
            onKeyDown={handleKeyDown}
            className="w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-zinc-500 text-zinc-300"
            placeholder="Search or type a URL"
            spellCheck={false}
          />
        </form>

        {/* Bookmark Button */}
        <button
          onClick={onBookmark}
          className="rounded-md p-2 hover:bg-[#2a2a2d] transition-colors"
          aria-label="Bookmark this page"
          title="Bookmark this page"
        >
          <Star className="h-4 w-4 text-zinc-300" />
        </button>

        {/* Extensions */}
        <div className="hidden items-center gap-1 sm:flex" aria-label="Extensions">
          {extensions.map((ext) => (
            <div
              key={ext}
              title={ext}
              className="flex h-7 w-7 items-center justify-center rounded-md border border-[#2b2b2e] bg-[#0a0a0a] text-[10px] font-semibold text-zinc-300 hover:bg-[#1a1a1d] transition-colors cursor-pointer"
            >
              {ext.slice(0, 2)}
            </div>
          ))}
        </div>

        {/* Tasks Button */}
        {onTasksToggle && (
          <button
            onClick={onTasksToggle}
            className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              tasksOpen 
                ? "bg-[#9c1c2a] text-white" 
                : "bg-[#0a0a0a] text-zinc-300 hover:bg-[#1a1a1d] border border-[#2b2b2e]"
            }`}
            title={tasksOpen ? "Hide Tasks" : "Show Tasks"}
          >
            <ListChecks className="h-4 w-4" /> 
            Tasks
          </button>
        )}

        {/* Assistant Button */}
        {onAssistantToggle && (
          <button
            onClick={onAssistantToggle}
            className={`rounded-md p-2 transition-colors ${
              assistantExpanded
                ? "bg-[#9c1c2a] text-white hover:bg-[#b71c2a]"
                : "hover:bg-[#2a2a2d] text-zinc-300"
            }`}
            aria-label="Assistant"
            title={assistantExpanded ? "Hide Assistant" : "Show Assistant"}
          >
            <Bot className="h-4 w-4" />
          </button>
        )}

        {/* Downloads Button */}
        <button 
          className="rounded-md p-2 hover:bg-[#2a2a2d] transition-colors" 
          aria-label="Downloads"
          title="Downloads"
        >
          <Download className="h-4 w-4 text-zinc-300" />
        </button>

        {/* Settings Button */}
        <button 
          className="rounded-md p-2 hover:bg-[#2a2a2d] transition-colors" 
          aria-label="Settings"
          title="Settings"
        >
          <Settings className="h-4 w-4 text-zinc-300" />
        </button>

        {/* More Options */}
        <button 
          className="rounded-md p-2 hover:bg-[#2a2a2d] transition-colors" 
          aria-label="More options"
          title="More options"
        >
          <MoreVertical className="h-4 w-4 text-zinc-300" />
        </button>
      </div>
    </div>
  );
};
