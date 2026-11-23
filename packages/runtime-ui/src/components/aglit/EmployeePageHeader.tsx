import { mobileNativeAccountSignIn } from '@/api/private-native-runtime';
import { isElectronDesktopContext } from '@/config/app-execution-context';
import { useAuth } from '@/hooks/useAuth';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';
import { useRemoteBootstrapStore } from '@/stores/remoteBootstrapStore';
import { detectMobileEmbed } from '@/utils/mobileEmbed';
import { useSettingsStore } from '@/stores/settingsStore';
import { useRecentConversationsPreload } from '@/hooks/useRecentConversationsPreload';

import React, { useCallback, useRef } from 'react';

import { isBrowserHostedAppHostname } from '@aglit-ai/types';
import { FolderOpen, ListTodo, MessageCircle, Plus, SquarePen, User } from 'lucide-react';

import { AnchoredMenu } from '../AnchoredMenu';
import { ApprovalOversightLauncher } from '../ApprovalOversightLauncher';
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
  const chatsMenuRef = useRef<HTMLButtonElement | null>(null);
  const closeChatsMenu = useCallback(() => {
    if (chatsOpen) {
      onToggleChats?.();
    }
  }, [chatsOpen, onToggleChats]);

  useEscapeToClose(Boolean(chatsOpen && chatsPanel), closeChatsMenu, 1050);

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
            if (!handler || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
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
          {onNewChat || newChatHref ? (
            <a
              href={newChatHref ?? '#'}
              onClick={event => {
                if (
                  !onNewChat ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return;
                }
                event.preventDefault();
                onNewChat();
              }}
              className="aglit-remote-new-chat-link inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-neutral-950 px-3 text-[13px] font-semibold text-white no-underline shadow-sm transition hover:bg-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
              aria-label="New chat"
              aria-current={chatMode === 'new' && !tasksOpen ? 'page' : undefined}
              title="New chat"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span className="aglit-remote-new-chat-label">New Chat</span>
            </a>
          ) : null}
          {onNewTask || newTaskHref ? (
            <a
              href={newTaskHref ?? '#'}
              onClick={event => {
                if (
                  !onNewTask ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return;
                }
                event.preventDefault();
                onNewTask();
              }}
              className="aglit-remote-header-icon-button inline-flex no-underline"
              aria-label="New task"
              title="New task"
            >
              <SquarePen className="h-4 w-4" />
            </a>
          ) : null}
          {showChatToggle && onToggleChats ? (
            <div className="relative">
              <button
                ref={chatsMenuRef}
                type="button"
                onClick={onToggleChats}
                className={`aglit-remote-header-icon-button relative ${chatsOpen ? 'is-active' : ''}`}
                aria-label="Recent chats"
                aria-expanded={chatsOpen}
                aria-haspopup="dialog"
                title="Recent chats"
              >
                <MessageCircle className="h-4 w-4" />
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
                    {chatsPanel}
                  </div>
                ) : null}
              </AnchoredMenu>
            </div>
          ) : null}
          {onToggleTasks || tasksHref ? (
            <a
              href={tasksHref ?? '#'}
              onClick={event => {
                if (
                  !onToggleTasks ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return;
                }
                event.preventDefault();
                onToggleTasks();
              }}
              className={`aglit-remote-header-icon-button relative ${tasksOpen ? 'is-active' : ''}`}
              aria-label="Tasks"
              aria-pressed={tasksOpen}
              title="Tasks"
            >
              <ListTodo className="h-4 w-4" />
            </a>
          ) : null}
          {account || user ? (
            <a
              href="/projects"
              onClick={event => {
                if (!recentChatDeviceId || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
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
              }}
              className="aglit-remote-header-icon-button inline-flex no-underline"
              aria-label="Projects"
              title="Projects"
            >
              <FolderOpen className="h-4 w-4" aria-hidden="true" />
            </a>
          ) : null}
          <ApprovalOversightLauncher devices={previewDevices.length
            ? previewDevices
            : recentChatDeviceId ? [{ deviceId: recentChatDeviceId }] : []} />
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

    </>
  );
}
