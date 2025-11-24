import type { ReactNode } from 'react';

import { ExternalLink, Share2 } from 'lucide-react';

interface RemoteChatLinkCardProps {
  url?: string | null;
  isReady: boolean;
  copied: boolean;
  busy?: boolean;
  onCopy: () => void;
  onOpen: () => void;
  label?: string;
  placeholder?: string;
  className?: string;
  extraActions?: ReactNode;
  showOpenButton?: boolean;
}

/**
 * Shared UI block that displays the public chat URL with copy/open actions.
 */
export function RemoteChatLinkCard({
  url,
  isReady,
  copied,
  busy = false,
  onCopy,
  onOpen,
  label = 'Remote chat link',
  placeholder = 'Publish to generate a shareable link.',
  className = '',
  extraActions,
  showOpenButton = true,
}: RemoteChatLinkCardProps) {
  const trimmedUrl = (url ?? '').trim();
  const shareReady = isReady && trimmedUrl.length > 0;

  return (
    <div
      className={`rounded-xl border border-slate-700/40 bg-slate-950/60 px-4 py-3 ${className}`.trim()}
    >
      {shareReady ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-300">
              {label}
            </p>
            <p className="mt-1 truncate font-mono text-sm text-white">{trimmedUrl}</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
            <button
              type="button"
              onClick={onCopy}
              disabled={!shareReady || busy}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Share2 className="h-3 w-3" />
              {copied ? 'Copied!' : 'Copy'}
            </button>
            {showOpenButton ? (
              <button
                type="button"
                onClick={onOpen}
                disabled={!shareReady || busy}
                className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <ExternalLink className="h-3 w-3" />
                Open
              </button>
            ) : null}
            {extraActions ? <div className="flex-shrink-0">{extraActions}</div> : null}
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-3 text-xs text-slate-300/80">
          <Share2 className="h-3.5 w-3.5 text-slate-400" />
          <span>{placeholder}</span>
        </div>
      )}
    </div>
  );
}
