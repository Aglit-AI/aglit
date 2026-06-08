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
  onBack?: () => void;
  compact?: boolean;
}

export const TerminalSessionHeader = memo(function TerminalSessionHeader({
  sessions,
  selectedKey,
  getSessionKey,
  onSelectSession,
  onBack,
  compact = false,
}: TerminalSessionHeaderProps) {
  const hasSessions = sessions.length > 0;
  const selectWidthClass = compact
    ? 'w-[min(14rem,calc(100vw-6.5rem))] min-w-[7rem] max-w-[16rem]'
    : 'w-[min(18rem,64vw)] min-w-[11rem] max-w-[22rem]';

  return (
    <div
      className={`flex w-full min-w-0 flex-none items-center overflow-hidden border-b border-slate-800/80 bg-slate-950/95 text-xs text-slate-300 ${
        compact
          ? 'pb-2 pl-[max(env(safe-area-inset-left),0.75rem)] pr-[max(env(safe-area-inset-right),0.75rem)] pt-[calc(env(safe-area-inset-top)+0.5rem)]'
          : 'pb-2.5 pl-[max(env(safe-area-inset-left),1rem)] pr-[max(env(safe-area-inset-right),1rem)] pt-[calc(env(safe-area-inset-top)+0.75rem)] sm:px-4'
      }`}
    >
      <div
        className={`-mx-1 flex min-w-0 flex-1 items-center overflow-x-auto overscroll-x-contain whitespace-nowrap px-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
          compact ? 'gap-1.5' : 'gap-2'
        }`}
      >
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-700/80 bg-slate-900/90 text-xl leading-none text-slate-100 outline-none transition hover:border-slate-500 hover:bg-slate-800 focus:ring-2 focus:ring-sky-400/20"
            aria-label="Go back"
            title="Go back"
          >
            ‹
          </button>
        ) : null}
        <span className="shrink-0 whitespace-nowrap rounded border border-slate-800/90 bg-slate-900/70 px-2 py-1 font-semibold uppercase tracking-[0.12em] text-slate-400">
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
          className={`h-8 ${selectWidthClass} flex-none truncate whitespace-nowrap rounded-md border border-slate-700/80 bg-slate-900/95 px-2 text-xs font-medium text-slate-100 outline-none transition focus:border-sky-400/80 focus:ring-2 focus:ring-sky-400/20 disabled:cursor-default disabled:text-slate-500 sm:px-2.5`}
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
      </div>
    </div>
  );
});
