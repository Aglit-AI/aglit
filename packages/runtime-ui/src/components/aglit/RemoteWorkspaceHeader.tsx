import { isElectronDesktopContext } from '@/config/app-execution-context';
import { mobileNativeRuntimeBridge } from '@/api/private-native-runtime';
import { customerHostEnvironmentLabel } from '@/api/customer-host-transport';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';
import { useAgentConfigStore } from '@/stores/agentConfigStore';
import { useRemoteBootstrapStore } from '@/stores/remoteBootstrapStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useRecentConversationsPreload } from '@/hooks/useRecentConversationsPreload';

import React, { useCallback, useRef } from 'react';

import { ListTodo, MessageCircle, Plus, SquarePen, User } from 'lucide-react';

import { AnchoredMenu } from '../AnchoredMenu';
import { EmployeeDesktopPreviewPrefetch } from './EmployeeStreamThumbnail';
import { UpgradeToProButton } from './UpgradeToProButton';

const AgentMemoryDialog = React.lazy(() => import('../chat/dialog/AgentMemoryDialog').then(module => ({ default: module.AgentMemoryDialog })));
const SettingsDialog = React.lazy(() => import('../settings/SettingsDialog').then(module => ({ default: module.SettingsDialog })));

type RemoteWorkspaceHeaderProps = {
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

export function RemoteWorkspaceHeader({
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
  todoCount = 0,
  chatMode,
}: RemoteWorkspaceHeaderProps) {
  useRecentConversationsPreload(showChatToggle && Boolean(chatsPanel), recentChatDeviceId);
  const environmentLabel=customerHostEnvironmentLabel();
  const agentConfigTarget = useAgentConfigStore(state => state.target);
  const agentConfigOpen = useAgentConfigStore(state => state.isOpen);
  const closeAgentConfig = useAgentConfigStore(state => state.close);
  const openSettings = useSettingsStore(state => state.openSettings);
  const closeSettings = useSettingsStore(state => state.closeSettings);
  const showSettingsDialog = useSettingsStore(state => state.isOpen && state.defaultTab !== 'menu');
  const remoteAccountLabel = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const onRemoteAccountLogout = useRemoteBootstrapStore(state => state.onRemoteAccountLogout);
  const previewDevices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const previewAuthReady = useRemoteBootstrapStore(state => state.remoteRuntimeAuthReady);
  const chatsMenuRef = useRef<HTMLButtonElement | null>(null);
  const closeChatsMenu = useCallback(() => {
    if (chatsOpen) {
      onToggleChats?.();
    }
  }, [chatsOpen, onToggleChats]);

  useEscapeToClose(Boolean(chatsOpen && chatsPanel), closeChatsMenu, 1050);

  return (
    <>
      {showChatToggle && previewAuthReady ? (
        <EmployeeDesktopPreviewPrefetch devices={previewDevices} />
      ) : null}
      <header
        className="aglit-remote-workspace-header flex h-auto min-h-14 shrink-0 flex-wrap items-center gap-2 sm:gap-4"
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
          className="aglit-remote-workspace-brand select-none text-[15px] font-medium uppercase tracking-[0.24em] text-neutral-950 no-underline transition hover:text-neutral-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20 sm:text-[18px] sm:tracking-[0.32em]"
          aria-label="Go to Aglit"
        >
          Aglit
        </a>
        {environmentLabel ? <span className="rounded border border-neutral-200 px-2 py-0.5 text-[11px] font-medium text-neutral-600">{environmentLabel}</span> : null}
        <div className="hidden h-9 w-px bg-neutral-200 sm:block" />
        <div className="aglit-remote-workspace-selector min-w-0 flex-1 lg:w-[220px] lg:flex-none">
          {selector}
        </div>
        <UpgradeToProButton />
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
                className={`aglit-remote-header-icon-button ${chatsOpen ? 'is-active' : ''}`}
                aria-label="Chat"
                aria-expanded={chatsOpen}
                aria-haspopup="dialog"
                title="Chat"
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
              {todoCount > 0 ? (
                <span className="aglit-remote-header-todo-count aglit-count-badge absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none">
                  {todoCount > 9 ? '9+' : todoCount}
                </span>
              ) : null}
            </a>
          ) : null}
          <button
            type="button"
            onClick={() => {
              const signIn = mobileNativeRuntimeBridge()?.signIn;
              if (signIn) void signIn().catch(error => console.warn('[account] Unable to open sign-in', error));
              else openSettings('account');
            }}
            className="aglit-new-chat-account-button"
            aria-label="Account"
            title="Account"
          >
            <span className="aglit-new-chat-account-avatar">
              <User className="h-4 w-4" aria-hidden="true" />
            </span>
          </button>
        </div>
      </header>
      {showSettingsDialog ? <React.Suspense fallback={null}><SettingsDialog
        isOpen={showSettingsDialog}
        onClose={closeSettings}
        remoteAccountLabel={remoteAccountLabel}
        onRemoteAccountLogout={onRemoteAccountLogout}
      /></React.Suspense> : null}
      {agentConfigTarget ? (
        <React.Suspense fallback={null}><AgentMemoryDialog
          isOpen={agentConfigOpen}
          onClose={closeAgentConfig}
          agentId={agentConfigTarget.agentId}
          agentName={agentConfigTarget.agentName ?? undefined}
          initialAgentConfig={agentConfigTarget.initialAgentConfig ?? null}
          equipmentDevices={agentConfigTarget.device ? [agentConfigTarget.device] : []}
        /></React.Suspense>
      ) : null}
    </>
  );
}
