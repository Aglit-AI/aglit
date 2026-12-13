import { mobileNativeAccountSignIn, mobileNativeRuntimeBridge } from '@/api/private-native-runtime';
import { isElectronDesktopContext } from '@/config/app-execution-context';
import { isMobileLayoutViewport } from '@/constants/responsiveLayout';
import { useAuth } from '@/hooks/useAuth';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';
import { useRemoteBootstrapStore } from '@/stores/remoteBootstrapStore';
import { detectMobileEmbed } from '@/utils/mobileEmbed';
import { useSettingsStore } from '@/stores/settingsStore';
import { useRecentConversationsPreload } from '@/hooks/useRecentConversationsPreload';
import { getRememberedProjectsHost, runRouteTransition } from '@/utils/appNavigation';

import React, { useCallback, useRef, useState } from 'react';

import { isBrowserHostedAppHostname } from '@aglit-ai/types';
import { Check, Link2, FolderOpen, ListTodo, Menu, Plus, Search, SquarePen, User, Users } from 'lucide-react';
import { requestConversationSearch } from '@/utils/conversationSearchHandoff';
import { ChatSearchInput } from '../chat/search/ChatSearchInput';



import { AnchoredMenu } from '../AnchoredMenu';
import { ApprovalOversightLauncher } from '../ApprovalOversightLauncher';
import { ResponsiveOverlayMenuItem } from '../ResponsiveOverlay';
import { UpgradeToProButton } from './UpgradeToProButton';
import aglitWordmark from './aglit-wordmark.svg?inline';


type EmployeePageHeaderProps = {
  selector: React.ReactNode;
  chatsOpen: boolean;
  chatsPanel?: React.ReactNode;
  recentChatDeviceId?: string;
  tasksOpen?: boolean;
  showChatToggle?: boolean;
  brandHref?: string;
  onBrandClick?: () => void;
  onNewChat?: () => void;
  newChatHref?: string;
  onToggleChats?: () => void;
  onToggleTasks?: () => void;
  tasksHref?: string;
  onNewTask?: () => void;
  newTaskHref?: string;
  reviewSummary?: React.ReactNode;
  todoCount?: number;
  chatMode: 'new' | 'existing';
};

const isModifiedClick = (event: React.MouseEvent) =>
  event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

export function EmployeePageHeader({
  selector,
  chatsOpen,
  chatsPanel,
  recentChatDeviceId,
  tasksOpen = false,
  showChatToggle = true,
  brandHref,
  onBrandClick,
  onNewChat,
  newChatHref,
  onToggleChats,
  onToggleTasks,
  tasksHref,
  onNewTask,
  newTaskHref,
  reviewSummary,
  chatMode,
}: EmployeePageHeaderProps) {
  useRecentConversationsPreload(showChatToggle && Boolean(chatsPanel), recentChatDeviceId);
  const openSettings = useSettingsStore(state => state.openSettings);
  const previewDevices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const account = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const { user } = useAuth();
  const isConsoleWeb = typeof window !== 'undefined' && isBrowserHostedAppHostname(window.location.hostname)
    && !isElectronDesktopContext() && !detectMobileEmbed();
  const chatsMenuRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useRef<HTMLButtonElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const chatSearchRef = useRef<HTMLDivElement | null>(null);
  const chatSearchTimer = useRef<number | undefined>(undefined);
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  // Phones have no room for the search bar; they get a search button instead.
  const [compactHeader, setCompactHeader] = useState(
    () => typeof window !== 'undefined' && isMobileLayoutViewport(window)
  );
  React.useEffect(() => {
    const update = () => setCompactHeader(isMobileLayoutViewport(window));
    update();
    window.addEventListener('resize', update);
    window.addEventListener('aglitMobileBridgeReady', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('aglitMobileBridgeReady', update);
    };
  }, []);
  const closeChatsMenu = useCallback(() => {
    if (chatsOpen) {
      onToggleChats?.();
    }
  }, [chatsOpen, onToggleChats]);

  useEscapeToClose(Boolean(chatsOpen && chatsPanel), closeChatsMenu, 1050);
  const openAccount = () => {
    // Native exposes signIn only while the Aglit account is signed out.
    const signIn = mobileNativeAccountSignIn();
    if (signIn) void signIn().catch(() => openSettings('account'));
    else openSettings('account');
  };

  const showProjects = Boolean(account || user);
  // Menu choices change the URL in place and let the app router follow, so
  // picking Tasks or Projects never reloads the page.
  const navigateTo = (href: string) => {
    const target = new URL(href, window.location.href);
    if (target.origin !== window.location.origin) {
      window.location.assign(target.href);
      return;
    }
    const path = `${target.pathname}${target.search}${target.hash}`;
    if (path === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
    const scope = window.history.state?.aglitRemoteRouteScope;
    const projectHost = target.pathname === '/projects' ? getRememberedProjectsHost() : undefined;
    const deviceId = projectHost ?? recentChatDeviceId ?? scope?.deviceId ?? null;
    window.history.pushState({
      aglitRemoteRouteScope: {
        deviceId,
        employeeId: scope?.deviceId === deviceId ? scope?.employeeId ?? null : null,
        sessionId: null,
      },
    }, '', path);
    const state = window.history.state;
    runRouteTransition(() => {
      // Remote Console follows the URL event; the local app follows popstate.
      window.dispatchEvent(new Event('aglit:remote-url-changed'));
      window.dispatchEvent(new PopStateEvent('popstate', { state }));
    });
  };
  const moreItems: { id: string; label: string; icon: React.ReactNode; href?: string; run: () => void; active?: boolean }[] = [];
  moreItems.push({
    id: 'account', label: 'Account',
    icon: <User className="h-4 w-4" aria-hidden="true" />, href: '/?settings=account', run: openAccount,
  });
  moreItems.push({
    id: 'teams', label: 'Teams',
    icon: <Users className="h-4 w-4" aria-hidden="true" />, href: '/?settings=teams', run: () => openSettings('teams'),
  });
  if (onNewTask || newTaskHref) {
    moreItems.push({
      id: 'new-task', label: 'New task', icon: <SquarePen className="h-4 w-4" aria-hidden="true" />,
      run: () => onNewTask ? onNewTask() : navigateTo(newTaskHref!),
    });
  }
  if (onToggleTasks || tasksHref) {
    moreItems.push({
      id: 'tasks', label: 'Tasks', icon: <ListTodo className="h-4 w-4" aria-hidden="true" />, active: tasksOpen,
      href: tasksHref || '/tasks',
      run: () => onToggleTasks ? onToggleTasks() : navigateTo(tasksHref || '/tasks'),
    });
  }
  if (showProjects) {
    moreItems.push({
      id: 'projects', label: 'Projects', icon: <FolderOpen className="h-4 w-4" aria-hidden="true" />,
      href: '/projects',
      run: () => navigateTo('/projects'),
    });
  }

  const recentChats = showChatToggle && onToggleChats && (compactHeader || !React.isValidElement(chatsPanel)) ? (
    <div className="relative">
      <button
        ref={chatsMenuRef}
        type="button"
        onClick={onToggleChats}
        className={`aglit-remote-header-icon-button relative ${chatsOpen ? 'is-active' : ''}`}
        aria-label="Search chats"
        aria-expanded={chatsOpen}
        aria-haspopup="dialog"
        title="Search chats"
      >
        <Search className="h-4 w-4" aria-hidden="true" />
      </button>
      <AnchoredMenu
        isOpen={Boolean(chatsOpen && chatsPanel)}
        onClose={closeChatsMenu}
        anchorRef={chatsMenuRef}
        side="bottom"
        align="end"
        widthClassName="w-[min(440px,calc(100vw-1.5rem))]"
        bodyClassName="aglit-header-chat-panel flex h-[min(680px,calc(100dvh-7rem))] min-h-[420px] flex-col p-0"
        hideHeader={false}
        title="Recent chats"
        description="Search and continue your conversations"
        zIndex={100140}
      >
        {chatsPanel ? (
          <div
            className="flex min-h-0 flex-1 flex-col"
            role="dialog"
            aria-label="Recent chats"
          >
            {compactHeader && React.isValidElement<{ autoFocusSearch?: boolean; pickerLayout?: boolean }>(chatsPanel)
              ? React.cloneElement(chatsPanel, { autoFocusSearch: false, pickerLayout: true })
              : chatsPanel}
          </div>
        ) : null}
      </AnchoredMenu>
    </div>
  ) : null;

  // The chat search bar is the way into Recent chats: clicking it opens the
  // panel (stars, filters, list) under it, and typing searches that panel.
  const updateChatSearch = (value: string) => {
    setChatSearchQuery(value);
    window.clearTimeout(chatSearchTimer.current);
    if (!chatsOpen) onToggleChats?.();
    const query = value.trim();
    chatSearchTimer.current = window.setTimeout(() => requestConversationSearch(query), query ? 120 : 0);
  };
  const searchPanel = React.isValidElement<{ externalSearch?: boolean; pickerLayout?: boolean }>(chatsPanel)
    ? React.cloneElement(chatsPanel, { externalSearch: true, pickerLayout: true })
    : null;
  const chatSearch = showChatToggle && onToggleChats && searchPanel && !compactHeader ? (
    <div className="aglit-header-chat-search-slot flex min-w-0 flex-1 justify-center"
      style={isElectronDesktopContext() ? { WebkitAppRegion: 'no-drag' } as React.CSSProperties : undefined}>
      <div ref={chatSearchRef} className="aglit-header-chat-search w-full max-w-[420px]">
        <ChatSearchInput
          value={chatSearchQuery}
          onChange={updateChatSearch}
          onClear={() => updateChatSearch('')}
          onFocus={() => {
            if (chatsOpen) return;
            onToggleChats();
            // A reopened panel starts empty; give it the query still in the bar.
            if (chatSearchQuery.trim()) requestConversationSearch(chatSearchQuery.trim());
          }}
          onKeyDown={event => {
            if (event.key === 'Escape' && chatsOpen) onToggleChats();
          }}
          placeholder="Search chats"
          ariaLabel="Search chats"
          inputClassName="h-9 text-sm"
        />
      </div>
      <AnchoredMenu
        isOpen={chatsOpen}
        onClose={closeChatsMenu}
        anchorRef={chatSearchRef}
        side="bottom"
        align="center"
        mobilePresentation="popover"
        widthClassName="w-[min(440px,calc(100vw-1.5rem))]"
        bodyClassName="aglit-header-chat-panel flex h-[min(640px,calc(100dvh-6rem))] min-h-[320px] flex-col p-0"
        hideHeader={true}
        title="Recent chats"
        zIndex={100140}
      >
        <div className="flex min-h-0 flex-1 flex-col" role="dialog" aria-label="Recent chats">
          {searchPanel}
        </div>
      </AnchoredMenu>
    </div>
  ) : null;

  const newChat = onNewChat || newChatHref ? (
    <a
      href={newChatHref ?? '#'}
      onClick={event => {
        if (!onNewChat || isModifiedClick(event)) return;
        event.preventDefault();
        onNewChat();
      }}
      className="aglit-remote-header-icon-button aglit-header-new-chat-icon relative no-underline"
      aria-label="New chat"
      aria-current={chatMode === 'new' && !tasksOpen ? 'page' : undefined}
      title="New chat"
    >
      <Plus className="h-4 w-4" aria-hidden="true" />
    </a>
  ) : null;

  const copyRoomLink = mobileNativeRuntimeBridge()?.copyRoomLink;
  const [copyStatus, setCopyStatus] = useState('');
  React.useEffect(() => {
    if (!copyStatus) return;
    const timeout = setTimeout(() => setCopyStatus(''), 3000);
    return () => clearTimeout(timeout);
  }, [copyStatus]);
  const notifications = copyRoomLink ? (
    <button type="button" className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium hover:bg-neutral-500/10"
      title="Anyone with the link on the private network can edit the sample files"
      onClick={() => void copyRoomLink().then(() => setCopyStatus('Copied'), () => setCopyStatus('Copy failed'))}>
      {copyStatus === 'Copied' ? <Check size={16} /> : <Link2 size={16} />}
      <span aria-live="polite">{copyStatus || 'Copy room link'}</span>
    </button>
  ) : (
    <ApprovalOversightLauncher devices={recentChatDeviceId && !previewDevices.some(device => device.deviceId === recentChatDeviceId)
      ? [...previewDevices, { deviceId: recentChatDeviceId }]
      : previewDevices} />
  );

  const more = moreItems.length ? (
    <div className="relative">
      <button
        ref={moreMenuRef}
        type="button"
        onClick={() => setMoreOpen(open => !open)}
        className={`aglit-remote-header-icon-button relative ${moreOpen || tasksOpen ? 'is-active' : ''}`}
        aria-label="Menu"
        aria-expanded={moreOpen}
        aria-haspopup="menu"
        title="Menu"
      >
        <Menu className="h-4 w-4" aria-hidden="true" />
      </button>
      <AnchoredMenu
        isOpen={moreOpen}
        onClose={() => setMoreOpen(false)}
        anchorRef={moreMenuRef}
        side="bottom"
        align="end"
        widthClassName="w-[220px]"
        bodyClassName="p-1"
        mobilePresentation="popover"
        zIndex={100140}
      >
        <div role="menu" aria-label="Menu">
          {moreItems.map(item => (
            <ResponsiveOverlayMenuItem key={item.id} icon={item.icon} label={item.label} href={item.href}
              onClick={() => {
                setMoreOpen(false);
                item.run();
              }} />
          ))}
        </div>
      </AnchoredMenu>
    </div>
  ) : null;

  return (
    <>
      <header
        className={'aglit-remote-workspace-header flex h-auto min-h-14 shrink-0 flex-wrap items-center'
          + (compactHeader ? ' gap-2' : ' gap-4')
          + (isConsoleWeb ? ' is-console-web' : '')
          + (chatSearch ? ' has-chat-search' : '')}
        style={isElectronDesktopContext() ? { WebkitAppRegion: 'drag' } as React.CSSProperties : undefined}
      >
        <div className={chatSearch ? 'flex min-w-0 items-center gap-2 xl:gap-4' : 'contents'}>
          <a
            href={brandHref ?? newChatHref ?? newTaskHref ?? '#'}
            onClick={event => {
              const handler = onBrandClick;
              if (!handler || isModifiedClick(event)) {
                return;
              }
              event.preventDefault();
              handler();
            }}
            className="aglit-remote-workspace-brand inline-flex h-9 shrink-0 select-none items-center text-inherit no-underline transition hover:opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
            aria-label="Go to Aglit"
          >
            <span
              aria-hidden="true"
              className={`aglit-remote-workspace-wordmark aspect-[1583/152] bg-current ${compactHeader ? 'w-[84px]' : 'w-[105px]'}`}
              style={{ mask: `url(${JSON.stringify(aglitWordmark)}) center / contain no-repeat` }}
            />
          </a>
          {isConsoleWeb && !compactHeader ? <UpgradeToProButton /> : null}
          {selector && !isConsoleWeb && !compactHeader ? <div className="h-9 w-px bg-neutral-200" /> : null}
          {selector ? <div className={`aglit-remote-workspace-selector min-w-0 flex-1 ${chatSearch ? '' : 'lg:w-[220px] lg:flex-none'} ${compactHeader ? 'hidden' : 'block'}`}>
            {selector}
          </div> : null}
          {!copyRoomLink && !isConsoleWeb && !compactHeader ? <UpgradeToProButton /> : null}
        </div>
        {chatSearch}
        <div className={chatSearch ? 'flex min-w-0 items-center justify-end gap-2' : 'contents'}>
          {reviewSummary && !compactHeader ? (
            <div className="flex min-w-0 items-center justify-center gap-2 lg:flex-1">
              {reviewSummary}
            </div>
          ) : null}
          <div className="aglit-remote-workspace-actions aglit-header-segment ml-auto flex shrink-0 items-center">
            {newChat}
            {recentChats}
            {notifications}
            {copyRoomLink ? null : more}
          </div>
        </div>
      </header>
    </>
  );
}
