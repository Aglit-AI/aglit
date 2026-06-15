import { useAuth } from '@/hooks/useAuth';
import { useSettingsStore } from '@/stores/settingsStore';

import React from 'react';

import { ListTodo, MessageSquare } from 'lucide-react';

import { SettingsDialog } from '../settings/SettingsDialog';

type RemoteWorkspaceHeaderProps = {
  selector: React.ReactNode;
  chatsOpen: boolean;
  tasksOpen?: boolean;
  onToggleChats: () => void;
  onToggleTasks?: () => void;
  onNewTask?: () => void;
  newTaskHref?: string;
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
  onToggleChats,
  onToggleTasks,
  onNewTask,
  newTaskHref,
  todoCount = 0,
  chatMode,
}: RemoteWorkspaceHeaderProps) {
  const { user } = useAuth();
  const openSettings = useSettingsStore(state => state.openSettings);
  const closeSettings = useSettingsStore(state => state.closeSettings);
  const showSettingsDialog = useSettingsStore(state => state.isOpen && state.defaultTab !== 'menu');
  const remoteUserEmail = readRemoteUserEmail();
  const accountName =
    user && (user.firstName || user.lastName)
      ? [user.firstName, user.lastName].filter(Boolean).join(' ')
      : user?.email || remoteUserEmail || 'Account';
  const accountSubtitle = user?.email || remoteUserEmail || '';
  const initials = getInitials(accountName);

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-4">
        <a
          href={newTaskHref ?? '#'}
          onClick={event => {
            if (!onNewTask || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
              return;
            }
            event.preventDefault();
            onNewTask();
          }}
          className="select-none text-[18px] font-medium uppercase tracking-[0.32em] text-neutral-950 no-underline transition hover:text-neutral-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
          aria-label={chatMode === 'existing' ? 'Start a new task' : 'New task'}
        >
          Aglit
        </a>
        <div className="h-9 w-px bg-neutral-200" />
        <div className="min-w-0">{selector}</div>
        <div className="ml-auto flex items-center gap-3">
          {onToggleTasks ? (
            <button
              type="button"
              onClick={onToggleTasks}
              className={`aglit-remote-header-icon-button relative ${tasksOpen ? 'is-active' : ''}`}
              aria-label="Tasks"
              aria-pressed={tasksOpen}
              title="Tasks"
            >
              <ListTodo className="h-4 w-4" />
              {todoCount > 0 ? (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-neutral-950 px-1 text-[10px] font-semibold leading-none text-white ring-2 ring-white">
                  {todoCount > 9 ? '9+' : todoCount}
                </span>
              ) : null}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onToggleChats}
            className={`aglit-remote-header-icon-button ${chatsOpen ? 'is-active' : ''}`}
            aria-label="Chats"
            aria-pressed={chatsOpen}
          >
            <MessageSquare className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => openSettings('account')}
            className="aglit-new-chat-account-button"
            aria-label={accountSubtitle ? `Account: ${accountSubtitle}` : 'Account'}
            title={accountSubtitle || accountName}
          >
            <span className="aglit-new-chat-account-avatar">{initials}</span>
          </button>
        </div>
      </header>
      <SettingsDialog isOpen={showSettingsDialog} onClose={closeSettings} />
    </>
  );
}
