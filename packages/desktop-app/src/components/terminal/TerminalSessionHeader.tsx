import { memo } from 'react';

import type { TerminalSessionDescriptor } from './InteractiveTerminal';

export interface TerminalSessionOption {
  label: string;
  descriptor: TerminalSessionDescriptor;
  updatedAt: number;
  status: string | null;
}

interface TerminalSessionHeaderProps {
  sessions: TerminalSessionOption[];
  selectedKey: string;
  getSessionKey: (descriptor: TerminalSessionDescriptor) => string;
  onSelectSession: (key: string) => void;
  chatOpen?: boolean;
  onToggleChat?: () => void;
  compact?: boolean;
}

export const TerminalSessionHeader = memo(function TerminalSessionHeader({
  sessions,
  selectedKey,
  getSessionKey,
  onSelectSession,
  chatOpen = false,
  onToggleChat,
  compact = false,
}: TerminalSessionHeaderProps) {
  const hasSessions = sessions.length > 0;

  return (
    <div
      className={`flex flex-none items-center border-b border-slate-800/80 bg-slate-950/95 text-xs text-slate-300 ${
        compact
          ? 'py-2 pl-[max(env(safe-area-inset-left),0.625rem)] pr-[max(env(safe-area-inset-right),0.625rem)]'
          : 'py-2.5 pl-[max(env(safe-area-inset-left),0.75rem)] pr-[max(env(safe-area-inset-right),0.75rem)] sm:px-4'
      }`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto overscroll-x-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <span className="shrink-0 font-semibold uppercase tracking-[0.12em] text-slate-500">
          PTY
        </span>
        <label className="sr-only" htmlFor="remote-terminal-session-select">
          Terminal session
        </label>
        <select
          id="remote-terminal-session-select"
          value={hasSessions ? selectedKey : ''}
          onChange={event => onSelectSession(event.target.value)}
          disabled={!hasSessions}
          className="h-9 min-w-[11rem] flex-1 rounded-md border border-slate-700/80 bg-slate-900/95 px-2.5 text-xs font-medium text-slate-100 outline-none transition focus:border-sky-400/80 focus:ring-2 focus:ring-sky-400/20 disabled:cursor-default disabled:text-slate-500"
        >
          {hasSessions ? (
            sessions.map(({ label, descriptor, status }) => {
              const key = getSessionKey(descriptor);
              return (
                <option key={key} value={key}>
                  {status === 'running' ? `${label} - Running` : label}
                </option>
              );
            })
          ) : (
            <option value="">Starting terminal...</option>
          )}
        </select>
        {onToggleChat ? (
          <button
            type="button"
            onClick={onToggleChat}
            className={`h-9 shrink-0 rounded-md border px-3 text-xs font-semibold outline-none transition focus:ring-2 focus:ring-sky-400/20 ${
              chatOpen
                ? 'border-sky-400/80 bg-sky-500/15 text-sky-50'
                : 'border-slate-700/80 bg-slate-900/90 text-slate-200 hover:border-slate-500 hover:bg-slate-800'
            }`}
            aria-pressed={chatOpen}
            aria-label={chatOpen ? 'Close chat' : 'Open chat'}
            title={chatOpen ? 'Close chat' : 'Open chat'}
          >
            Chat
          </button>
        ) : null}
      </div>
    </div>
  );
});
