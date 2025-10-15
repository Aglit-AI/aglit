import { Bot, Video, X } from 'lucide-react';

import type { SessionAgentSummary } from './types';

type SessionDialogHeaderProps = {
  agent: SessionAgentSummary | null;
  agentId: string;
  allowSessionActions: boolean;
  publishLoading: boolean;
  onPublish: () => void;
  onClose: () => void;
};

export function SessionDialogHeader({
  agent,
  agentId,
  allowSessionActions,
  publishLoading,
  onPublish,
  onClose,
}: SessionDialogHeaderProps) {
  const avatarSrc = agent?.picture || null;

  return (
    <header className="flex items-center justify-between gap-4 border-b border-slate-800 px-6 py-4">
      <div className="flex items-center gap-3">
        {avatarSrc ? (
          <img
            src={avatarSrc}
            alt={agent?.name ?? agentId}
            className="h-10 w-10 rounded-full border border-slate-500/40 object-cover"
          />
        ) : (
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-sky-500/20 text-sky-200">
            <Bot className="h-5 w-5" />
          </div>
        )}
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold text-slate-100">
            {agent?.name ?? agentId}
          </h2>
          <p className="truncate text-xs text-slate-400">
            {agent?.shortDescription || agent?.description || 'Interactive session'}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        {allowSessionActions ? (
          <button
            type="button"
            onClick={onPublish}
            disabled={publishLoading}
            className="inline-flex items-center gap-2 rounded-full border border-sky-400/50 px-4 py-2 text-sm font-medium text-sky-100 transition hover:bg-sky-500/10 disabled:opacity-60"
          >
            <Video className="h-4 w-4" />
            Publish
          </button>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          className="rounded-full border border-slate-600/60 p-2 text-slate-200 transition hover:bg-slate-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}
