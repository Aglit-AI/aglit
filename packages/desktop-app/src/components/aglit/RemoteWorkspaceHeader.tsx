import { useAgentConfigStore } from '@/stores/agentConfigStore';
import { useRemoteBootstrapStore } from '@/stores/remoteBootstrapStore';
import { useSettingsStore } from '@/stores/settingsStore';

import React from 'react';

import { Bot, ListTodo, MessageSquare, Plus, SquarePen, User } from 'lucide-react';

import { AgentMemoryDialog } from '../chat/dialog/AgentMemoryDialog';
import { SettingsDialog } from '../settings/SettingsDialog';

type RemoteWorkspaceHeaderProps = {
  selector: React.ReactNode;
  chatsOpen: boolean;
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
  mobileReviewSummary?: React.ReactNode;
  todoCount?: number;
  chatMode: 'new' | 'existing';
};

export function RemoteWorkspaceHeader({
  selector,
  chatsOpen,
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
  mobileReviewSummary,
  todoCount = 0,
  chatMode,
}: RemoteWorkspaceHeaderProps) {
  const agentConfigTarget = useAgentConfigStore(state => state.target);
  const agentConfigOpen = useAgentConfigStore(state => state.isOpen);
  const openAgentConfig = useAgentConfigStore(state => state.open);
  const responsiveReviewSummary = mobileReviewSummary ?? reviewSummary;
  const closeAgentConfig = useAgentConfigStore(state => state.close);
  const openSettings = useSettingsStore(state => state.openSettings);
  const closeSettings = useSettingsStore(state => state.closeSettings);
  const showSettingsDialog = useSettingsStore(state => state.isOpen && state.defaultTab !== 'menu');
  const remoteAccountLabel = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const onRemoteAccountLogout = useRemoteBootstrapStore(state => state.onRemoteAccountLogout);

  return (
    <>
      <header className="aglit-remote-workspace-header flex h-auto min-h-14 shrink-0 flex-wrap items-center gap-2 sm:gap-4">
        <a
          href={brandHref ?? newChatHref ?? newTaskHref ?? '#'}
          onClick={event => {
            const handler = onBrandClick ?? onNewChat;
            if (!handler || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
              return;
            }
            event.preventDefault();
            handler();
          }}
          className="aglit-remote-workspace-brand select-none text-[15px] font-medium uppercase tracking-[0.24em] text-neutral-950 no-underline transition hover:text-neutral-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20 sm:text-[18px] sm:tracking-[0.32em]"
          aria-label={chatMode === 'existing' ? 'Open new chat' : 'New chat'}
        >
          Aglit
        </a>
        <div className="hidden h-9 w-px bg-neutral-200 sm:block" />
        <div className="aglit-remote-workspace-selector min-w-0 flex-1 lg:w-[220px] lg:flex-none">
          {selector}
        </div>
        {responsiveReviewSummary ? (
          <div className="order-last mt-3 flex w-full min-w-0 basis-full items-center justify-center gap-2 lg:order-none lg:mt-0 lg:w-auto lg:flex-1 lg:basis-auto">
            {responsiveReviewSummary}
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
          {agentConfigTarget ? (
            <button
              type="button"
              onClick={openAgentConfig}
              className="aglit-remote-header-icon-button"
              aria-label="Agent settings"
              title="Agent settings"
            >
              <Bot className="h-4 w-4" />
            </button>
          ) : null}
          {showChatToggle && onToggleChats ? (
            <button
              type="button"
              onClick={onToggleChats}
              className={`aglit-remote-header-icon-button ${chatsOpen ? 'is-active' : ''}`}
              aria-label="Chats"
              aria-pressed={chatsOpen}
            >
              <MessageSquare className="h-4 w-4" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => openSettings('account')}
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
      <SettingsDialog
        isOpen={showSettingsDialog}
        onClose={closeSettings}
        remoteAccountLabel={remoteAccountLabel}
        onRemoteAccountLogout={onRemoteAccountLogout}
      />
      {agentConfigTarget ? (
        <AgentMemoryDialog
          isOpen={agentConfigOpen}
          onClose={closeAgentConfig}
          agentId={agentConfigTarget.agentId}
          agentName={agentConfigTarget.agentName ?? undefined}
          initialAgentConfig={agentConfigTarget.initialAgentConfig ?? null}
        />
      ) : null}
    </>
  );
}
