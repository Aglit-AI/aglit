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
  tone?: 'dark' | 'light';
  /** Skip overlay safe-area padding so the picker can sit in a shared Dialog header. */
  flush?: boolean;
}

export const TerminalSessionHeader = memo(function TerminalSessionHeader({
  sessions,
  selectedKey,
  getSessionKey,
  onSelectSession,
  onBack,
  compact = false,
  tone = 'dark',
  flush = false,
}: TerminalSessionHeaderProps) {
  const hasSessions = sessions.length > 0;
  const isLight = tone === 'light';


  return (
    <div
      className={`flex w-full min-w-0 flex-none items-center overflow-hidden text-xs ${
        flush
          ? isLight
            ? 'bg-transparent text-neutral-700'
            : 'bg-transparent text-slate-300'
          : isLight
            ? 'border-b border-neutral-200 bg-white text-neutral-700'
            : 'border-b border-slate-800/80 bg-slate-950/95 text-slate-300'
      } ${
        flush
          ? 'p-0'
          : compact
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
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-xl leading-none outline-none transition ${
              isLight
                ? 'border border-neutral-300 bg-white text-neutral-800 hover:bg-neutral-50 focus-visible:ring-2 focus-visible:ring-neutral-900'
                : 'border border-slate-700/80 bg-slate-900/90 text-slate-100 hover:border-slate-500 hover:bg-slate-800 focus-visible:ring-2 focus-visible:ring-sky-400'
            }`}
            aria-label="Go back"
            title="Go back"
          >
            ‹
          </button>
        ) : null}
        <div role="tablist" aria-label="Terminal sessions" className="flex min-w-max items-center gap-1">
          {hasSessions ? sessions.map(({ label, descriptor, status }) => {
            const key = getSessionKey(descriptor);
            const selected = key === selectedKey;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected || (!selectedKey && key === getSessionKey(sessions[0].descriptor)) ? 0 : -1}
                onKeyDown={event => {
                  const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                  if (!direction && event.key !== 'Home' && event.key !== 'End') return;
                  event.preventDefault();
                  const index = sessions.findIndex(session => getSessionKey(session.descriptor) === key);
                  const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? sessions.length - 1 : (index + direction + sessions.length) % sessions.length;
                  onSelectSession(getSessionKey(sessions[nextIndex].descriptor));
                  const tabs = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                  tabs?.[nextIndex]?.focus();
                }}
                onClick={() => onSelectSession(key)}
                className={`max-w-64 shrink-0 truncate border-b-2 px-3 py-2 text-sm font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-sky-500 ${
                  selected
                    ? isLight ? 'border-neutral-950 text-neutral-950' : 'border-sky-400 text-sky-100'
                    : isLight ? 'border-transparent text-neutral-500 hover:text-neutral-900' : 'border-transparent text-slate-400 hover:text-white'
                }`}
                title={status === 'running' ? `${label} - Running` : label}
              >
                {label}
              </button>
            );
          }) : <span className="px-3 py-2 text-sm">Starting terminal...</span>}
        </div>
      </div>
    </div>
  );
});
