import { useAuth } from '@/hooks/useAuth';
import { useAgentConfigStore } from '@/stores/agentConfigStore';
import { useSettingsStore } from '@/stores/settingsStore';

import React from 'react';

import { Bot, ListTodo, MessageSquare, Plus, SquarePen } from 'lucide-react';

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

const REMOTE_USER_EMAIL_STORAGE_KEY = 'aglit.remoteUser.email';

const readRemoteUserEmail = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const explicit = (window as Window & { __AGLIT_REMOTE_USER_EMAIL__?: unknown })
    .__AGLIT_REMOTE_USER_EMAIL__;
  if (typeof explicit === 'string' && explicit.trim()) {
    return explicit.trim().toLowerCase();
  }
  try {
    const stored = window.localStorage.getItem(REMOTE_USER_EMAIL_STORAGE_KEY);
    return stored?.trim() ? stored.trim().toLowerCase() : null;
  } catch {
    return null;
  }
};

const getInitials = (input: string): string => {
  const normalized = input.trim();
  if (!normalized) {
    return 'A';
  }
  const nameParts = normalized
    .replace(/@.*/, '')
    .split(/[^a-z0-9]+/i)
    .filter(Boolean);
  const initials = nameParts
    .slice(0, 2)
    .map(part => part[0]?.toUpperCase() ?? '')
    .join('');
  return initials || normalized[0]?.toUpperCase() || 'A';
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
  const { user } = useAuth();
  const agentConfigTarget = useAgentConfigStore(state => state.target);
  const agentConfigOpen = useAgentConfigStore(state => state.isOpen);
  const openAgentConfig = useAgentConfigStore(state => state.open);
  const closeAgentConfig = useAgentConfigStore(state => state.close);
  const openSettings = useSettingsStore(state => state.openSettings);
  const closeSettings = useSettingsStore(state => state.closeSettings);
  const showSettingsDialog = useSettingsStore(state => state.isOpen && state.defaultTab !== 'menu');
  const remoteUserEmail = readRemoteUserEmail();
  const accountName =
    user && (user.firstName || user.lastName)
      ? [user.firstName, user.lastName].filter(Boolean).join(' ')
      : user?.email || remoteUserEmail || 'Account';
  const initials = getInitials(accountName);
  const newChatActive = chatMode === 'new' && !tasksOpen;

  return (
    <>
      <header className="aglit-remote-workspace-header flex h-14 shrink-0 items-center gap-2 sm:gap-4">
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
        {reviewSummary ? (
          <div className="hidden min-w-0 flex-1 items-center justify-center gap-2 lg:flex">
            {reviewSummary}
          </div>
        ) : null}
        <div className="aglit-remote-workspace-actions ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
          {(onNewChat || newChatHref) && !newChatActive ? (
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
                <span
                  className="aglit-remote-header-todo-count absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-white px-1 text-[10px] font-semibold leading-none text-neutral-950 ring-2 ring-neutral-950/15"
                  style={{ backgroundColor: '#fff', color: '#0a0a0a' }}
                >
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
            <span className="aglit-new-chat-account-avatar">{initials}</span>
          </button>
        </div>
      </header>
      {mobileReviewSummary ? <div className="mt-3 lg:hidden">{mobileReviewSummary}</div> : null}
      <SettingsDialog isOpen={showSettingsDialog} onClose={closeSettings} />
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
