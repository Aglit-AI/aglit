import { Loader2 } from 'lucide-react';

import { handleRemoteSurfaceBackNavigation } from '../../utils/mobileEmbed';

interface RemoteSurfaceStatusScreenProps {
  title: string;
  message: string;
  busy?: boolean;
  actionLabel?: string | null;
  onAction?: (() => void) | null;
  showBack?: boolean;
}

export function RemoteSurfaceStatusScreen({
  title,
  message,
  busy = false,
  actionLabel = null,
  onAction = null,
  showBack = false,
}: RemoteSurfaceStatusScreenProps) {
  return (
    <div className="relative flex h-full w-full items-center justify-center bg-slate-950 text-slate-200">
      {showBack ? (
        <button
          type="button"
          onClick={handleRemoteSurfaceBackNavigation}
          className="absolute left-[calc(env(safe-area-inset-left)+1rem)] top-[calc(env(safe-area-inset-top)+0.75rem)] z-10 rounded-full border border-slate-700/70 bg-slate-900/80 px-3 py-1.5 text-xs font-semibold text-slate-100 transition hover:bg-slate-800"
        >
          Back
        </button>
      ) : null}
      <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
        <Loader2 className={`h-8 w-8 text-slate-300 ${busy ? 'animate-spin' : ''}`} />
        <div className="text-sm font-medium">{title}</div>
        <div className="text-xs text-slate-400">{message}</div>
        {actionLabel && onAction ? (
          <button
            type="button"
            onClick={onAction}
            disabled={busy}
            className="mt-1 rounded-full border border-slate-700/70 bg-slate-900/70 px-4 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-800 disabled:opacity-60"
          >
            {actionLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}
