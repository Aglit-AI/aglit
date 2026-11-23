import { mobileNativeAccountSignIn } from '@/api/private-native-runtime';
import { isElectronDesktopContext } from '@/config/app-execution-context';
import { useAuth } from '@/hooks/useAuth';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';
import { useRemoteBootstrapStore } from '@/stores/remoteBootstrapStore';
import { detectMobileEmbed } from '@/utils/mobileEmbed';
import { useSettingsStore } from '@/stores/settingsStore';
import { useRecentConversationsPreload } from '@/hooks/useRecentConversationsPreload';

import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { isBrowserHostedAppHostname } from '@aglit-ai/types';
import { FolderOpen, ListTodo, MessageCircle, MoreHorizontal, Plus, SquarePen, User } from 'lucide-react';

import { AnchoredMenu } from '../AnchoredMenu';
import { ApprovalOversightLauncher } from '../ApprovalOversightLauncher';
import { ResponsiveOverlayMenuItem } from '../ResponsiveOverlay';
import { useEmployeeConnectionWarnings } from '@/hooks/useEmployeeConnectionWarnings';
import { EmployeeConnectionWarning } from './EmployeeConnectionWarning';
import { EmployeeDesktopPreviewPrefetch } from './EmployeeStreamThumbnail';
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

const CONTROL_PAD_QUERY = '(max-width: 639px)';

function subscribeControlPadQuery(onChange: () => void) {
  if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
  const query = window.matchMedia(CONTROL_PAD_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** Phone widths move the primary actions into a footer control pad. */
function useControlPadLayout() {
  return useSyncExternalStore(
    subscribeControlPadQuery,
    () => typeof window !== 'undefined' && Boolean(window.matchMedia?.(CONTROL_PAD_QUERY).matches),
    () => false,
  );
}

/** True while a text field has focus, when a phone's keyboard is normally open. */
function useTextEntryFocused(enabled: boolean) {
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setFocused(false);
      return;
    }
    const isTextEntry = (target: EventTarget | null) =>
      target instanceof HTMLElement && target.matches('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]), [contenteditable="true"]');
    const onFocusIn = (event: FocusEvent) => setFocused(isTextEntry(event.target));
    const onFocusOut = (event: FocusEvent) => {
      if (!isTextEntry(event.relatedTarget)) setFocused(false);
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    setFocused(isTextEntry(document.activeElement));
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, [enabled]);
  return focused;
}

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
  const connectionWarnings = useEmployeeConnectionWarnings(previewDevices);
  const accountWarning = connectionWarnings.size ? 'Some computers need attention in Teams.' : undefined;
  const account = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const { user } = useAuth();
  const isConsoleWeb = typeof window !== 'undefined' && isBrowserHostedAppHostname(window.location.hostname)
    && !isElectronDesktopContext() && !detectMobileEmbed();
  const controlPad = useControlPadLayout();
  const hideControlPad = useTextEntryFocused(controlPad);
  const chatsMenuRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useRef<HTMLButtonElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const closeChatsMenu = useCallback(() => {
    if (chatsOpen) {
      onToggleChats?.();
    }
  }, [chatsOpen, onToggleChats]);

  useEscapeToClose(Boolean(chatsOpen && chatsPanel), closeChatsMenu, 1050);
  useEffect(() => setMoreOpen(false), [controlPad]);

  const showProjects = Boolean(account || user);
  const openProjects = () => {
    if (window.location.pathname === '/projects') return;
    const scope = window.history.state?.aglitRemoteRouteScope;
    window.history.pushState({
      aglitRemoteRouteScope: {
        deviceId: recentChatDeviceId,
        employeeId: scope?.deviceId === recentChatDeviceId ? scope.employeeId : null,
        sessionId: null,
      },
    }, '', '/projects');
    window.dispatchEvent(new Event('aglit:remote-url-changed'));
  };
  const navigateTo = (href: string) => {
    window.location.assign(href);
  };
  const moreItems: { id: string; label: string; icon: React.ReactNode; run: () => void }[] = [];
  if (onNewTask || newTaskHref) {
    moreItems.push({
      id: 'new-task', label: 'New task', icon: <SquarePen className="h-4 w-4" aria-hidden="true" />,
      run: () => onNewTask ? onNewTask() : navigateTo(newTaskHref!),
    });
  }
  if (onToggleTasks || tasksHref) {
    moreItems.push({
      id: 'tasks', label: 'Tasks', icon: <ListTodo className="h-4 w-4" aria-hidden="true" />,
      run: () => onToggleTasks ? onToggleTasks() : navigateTo(tasksHref!),
    });
  }
  if (showProjects) {
    moreItems.push({
      id: 'projects', label: 'Projects', icon: <FolderOpen className="h-4 w-4" aria-hidden="true" />,
      run: () => recentChatDeviceId ? openProjects() : navigateTo('/projects'),
    });
  }

  const recentChats = showChatToggle && onToggleChats ? (
    <div className="relative">
      <button
        ref={chatsMenuRef}
        type="button"
        onClick={onToggleChats}
        className={controlPad
          ? `aglit-control-pad-button ${chatsOpen ? 'is-active' : ''}`
          : `aglit-remote-header-icon-button relative ${chatsOpen ? 'is-active' : ''}`}
        aria-label="Recent chats"
        aria-expanded={chatsOpen}
        aria-haspopup="dialog"
        title="Recent chats"
      >
        <MessageCircle className={controlPad ? 'h-5 w-5' : 'h-4 w-4'} />
      </button>
      <AnchoredMenu
        isOpen={Boolean(chatsOpen && chatsPanel)}
        onClose={closeChatsMenu}
        anchorRef={chatsMenuRef}
        side={controlPad ? 'top' : 'bottom'}
        align={controlPad ? 'start' : 'end'}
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
            {chatsPanel}
          </div>
        ) : null}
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
      className={controlPad
        ? 'aglit-control-pad-button aglit-control-pad-primary no-underline'
        : 'aglit-remote-new-chat-link inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-neutral-950 px-3 text-[13px] font-semibold text-white no-underline shadow-sm transition hover:bg-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20'}
      aria-label="New chat"
      aria-current={chatMode === 'new' && !tasksOpen ? 'page' : undefined}
      title="New chat"
    >
      <Plus className={controlPad ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden="true" />
      {controlPad ? null : <span className="aglit-remote-new-chat-label">New Chat</span>}
    </a>
  ) : null;

  const notifications = (
    <ApprovalOversightLauncher devices={previewDevices.length
      ? previewDevices
      : recentChatDeviceId ? [{ deviceId: recentChatDeviceId }] : []} />
  );

  const more = moreItems.length ? (
    <div className="relative">
      <button
        ref={moreMenuRef}
        type="button"
        onClick={() => setMoreOpen(open => !open)}
        className={controlPad
          ? `aglit-control-pad-button ${moreOpen || tasksOpen ? 'is-active' : ''}`
          : `aglit-remote-header-icon-button relative ${moreOpen || tasksOpen ? 'is-active' : ''}`}
        aria-label="More"
        aria-expanded={moreOpen}
        aria-haspopup="menu"
        title="More"
      >
        <MoreHorizontal className={controlPad ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden="true" />
      </button>
      <AnchoredMenu
        isOpen={moreOpen}
        onClose={() => setMoreOpen(false)}
        anchorRef={moreMenuRef}
        side={controlPad ? 'top' : 'bottom'}
        align="end"
        widthClassName="w-[220px]"
        bodyClassName="p-1"
        mobilePresentation="popover"
        zIndex={100140}
      >
        <div role="menu" aria-label="More">
          {moreItems.map(item => (
            <ResponsiveOverlayMenuItem key={item.id} icon={item.icon} label={item.label}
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
      {showChatToggle && account ? (
        <EmployeeDesktopPreviewPrefetch devices={previewDevices} />
      ) : null}
      <header
        className={'aglit-remote-workspace-header flex h-auto min-h-14 shrink-0 flex-wrap items-center gap-2 sm:gap-4'
          + (isConsoleWeb ? ' is-console-web' : '')}
        style={isElectronDesktopContext() ? { WebkitAppRegion: 'drag' } as React.CSSProperties : undefined}
      >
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
            className="aglit-remote-workspace-wordmark aspect-[1583/152] w-[84px] bg-current sm:w-[105px]"
            style={{ mask: `url(${JSON.stringify(aglitWordmark)}) center / contain no-repeat` }}
          />
        </a>
        {isConsoleWeb ? <UpgradeToProButton /> : null}
        {selector && !isConsoleWeb ? <div className="hidden h-9 w-px bg-neutral-200 sm:block" /> : null}
        {selector ? <div className="aglit-remote-workspace-selector hidden min-w-0 flex-1 sm:block lg:w-[220px] lg:flex-none">
          {selector}
        </div> : null}
        {!isConsoleWeb ? <UpgradeToProButton /> : null}
        {reviewSummary ? (
          <div className="hidden min-w-0 items-center justify-center gap-2 lg:flex lg:flex-1">
            {reviewSummary}
          </div>
        ) : null}
        <div className="aglit-remote-workspace-actions ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
          {controlPad ? null : <>
            {recentChats}
            {newChat}
            {notifications}
            {more}
          </>}
          <button
            type="button"
            onClick={() => {
              // Native exposes signIn only while the Aglit account is signed out.
              const signIn = mobileNativeAccountSignIn();
              if (signIn) void signIn().catch(() => openSettings('account'));
              else openSettings('account');
            }}
            className="aglit-new-chat-account-button relative"
            aria-label={accountWarning ? `Account. ${accountWarning}` : "Account"}
            title={accountWarning ?? "Account"}
          >
            <span className="aglit-new-chat-account-avatar">
              <User className="h-4 w-4" aria-hidden="true" />
            </span>
            {accountWarning && <EmployeeConnectionWarning message={accountWarning} className="absolute -right-1 -top-1 rounded-full bg-white p-0.5" />}
          </button>
        </div>
      </header>
      {controlPad ? (
        <nav
          aria-label="Primary"
          className="aglit-control-pad"
          data-hidden={hideControlPad ? 'true' : undefined}
        >
          {recentChats}
          {newChat}
          {notifications}
          {more}
        </nav>
      ) : null}
    </>
  );
}
