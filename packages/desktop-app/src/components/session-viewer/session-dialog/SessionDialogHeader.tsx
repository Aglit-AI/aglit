import { Bot, Download } from 'lucide-react';

import { GradientButton } from '../../GradientButton';
import type { SessionAgentSummary } from './types';

type SessionDialogHeaderProps = {
  agent: SessionAgentSummary | null;
  agentId: string;
  allowSessionActions: boolean;
  publishLoading: boolean;
  onPublish: () => void;
  onAgentClick?: () => void;
  onDownload?: () => void;
  canDownload?: boolean;
  metadataTooltip?: string | null;
  variant?: 'default' | 'publicChat';
};

export function SessionDialogHeader({
  agent,
  agentId,
  allowSessionActions,
  publishLoading,
  onPublish,
  onAgentClick,
  onDownload,
  canDownload = true,
  metadataTooltip = null,
  variant = 'default',
}: SessionDialogHeaderProps) {
  const avatarSrc = agent?.picture || null;
  const agentDisplayName = agent?.name ?? agentId;
  const subtitleText =
    variant === 'publicChat'
      ? 'Chatting with'
      : agent?.shortDescription || agent?.description || 'Interactive session';

  return (
    <header className="border-b border-slate-800/60 bg-slate-900/70 px-6 py-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          {avatarSrc ? (
            <img
              src={avatarSrc}
              alt={agentDisplayName}
              className="h-12 w-12 flex-shrink-0 rounded-2xl border border-slate-500/30 object-cover shadow-[0_0_35px_rgba(14,165,233,0.25)]"
            />
          ) : (
            <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-2xl border border-sky-400/40 bg-sky-500/15 text-sky-200">
              <Bot className="h-5 w-5" />
            </div>
          )}
          <div className="min-w-0 space-y-1">
          {variant == "publicChat" && <p className="truncate text-xs text-slate-400">
              {subtitleText}
            </p>}
            <div className="flex items-center gap-2">
              {onAgentClick ? (
                <button
                  type="button"
                  onClick={onAgentClick}
                  className="truncate text-left text-xl font-semibold text-sky-100 hover:text-white focus:outline-none focus:ring-2 focus:ring-sky-400/60"
                  title={metadataTooltip ?? undefined}
                >
                  {agentDisplayName}
                </button>
              ) : (
                <span
                  className="truncate text-left text-xl font-semibold text-sky-100"
                  title={metadataTooltip ?? undefined}
                >
                  {agentDisplayName}
                </span>
              )}
              {onDownload ? (
                <button
                  type="button"
                  onClick={onDownload}
                  disabled={!canDownload}
                  className="inline-flex items-center justify-center text-slate-300 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                  title={metadataTooltip ?? 'Download session transcript'}
                >
                  <Download className="h-4 w-4" />
                </button>
              ) : null}
            </div>
            {variant == "default" && <p className="truncate text-xs text-slate-400">
              {subtitleText}
            </p>}
          </div>
        </div>

        {allowSessionActions ? (
          <GradientButton
            onClick={onPublish}
            disabled={publishLoading}
            size="md"
            className="py-2.5 px-5 shadow-[0_0_28px_rgba(59,130,246,0.35)]"
          >
            {publishLoading ? 'Preparing…' : 'Publish'}
          </GradientButton>
        ) : null}
      </div>
    </header>
  );
}
