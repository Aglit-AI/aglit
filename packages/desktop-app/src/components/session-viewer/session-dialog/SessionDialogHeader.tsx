import { memo } from 'react';

import { Bot, Download } from 'lucide-react';

import { GradientButton } from '../../GradientButton';
import type { SessionAgentSummary } from './types';
import { ROOT_AGENT_ID } from './types';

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
  onBack?: (() => void) | null;
};

export const SessionDialogHeader = memo(function SessionDialogHeader({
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
  onBack,
}: SessionDialogHeaderProps) {
  const avatarSrc = agent?.picture || null;
  const agentDisplayName = agent?.name ?? agentId;
  const subtitleText =
    variant === 'publicChat'
      ? 'Chatting with'
      : agent?.shortDescription || agent?.description || 'Interactive session';

  const isPublicChat = variant === 'publicChat';
  const isRootAgent = agentId === ROOT_AGENT_ID;
  const showPublishButton = allowSessionActions && !isRootAgent;
  const iconSize = isPublicChat ? 'h-10 w-10' : 'h-12 w-12';
  const iconInnerSize = 'h-5 w-5';
  const iconRounding = 'rounded-2xl';
  const headerPadding = isPublicChat ? 'px-4 py-2.5' : 'px-6 py-4';
  const textSize = isPublicChat ? 'text-lg' : 'text-xl';
  const stackSpacing = isPublicChat ? 'space-y-0' : 'space-y-1';
  const showBackButton = isPublicChat && typeof onBack === 'function';
  const headerContentGap = isPublicChat ? (showBackButton ? 'gap-3' : 'gap-2.5') : 'gap-3';

  return (
    <header
      className={`border-b border-slate-800/60 bg-slate-900/70 transition-all duration-300 ${headerPadding}`}
      data-session-dialog-header="true"
    >
      <div className="flex items-center justify-between gap-4">
        <div className={`flex items-center ${headerContentGap} min-w-0`}>
          {showBackButton ? (
            <button
              type="button"
              onClick={onBack!}
              className="inline-flex items-center justify-center text-slate-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 text-2xl leading-none -ml-1 px-4 py-2"
              aria-label="Go back"
            >
              ‹
            </button>
          ) : null}
          {avatarSrc ? (
            <img
              src={avatarSrc}
              alt={agentDisplayName}
              className={`flex-shrink-0 border border-slate-500/30 object-cover shadow-[0_0_35px_rgba(14,165,233,0.25)] transition-all duration-300 ${iconSize} ${iconRounding}`}
            />
          ) : (
            <div
              className={`flex flex-shrink-0 items-center justify-center border border-sky-400/40 bg-sky-500/15 text-sky-200 transition-all duration-300 ${iconSize} ${iconRounding}`}
            >
              <Bot className={`transition-all duration-300 ${iconInnerSize}`} />
            </div>
          )}
          <div className={`min-w-0 ${stackSpacing}`}>
            {isPublicChat ? (
              <>
                <p className="text-xs text-slate-400 leading-tight whitespace-normal break-words">
                  {subtitleText}
                </p>
                <div className="flex items-start gap-2 min-w-0">
                  {onAgentClick ? (
                    <button
                      type="button"
                      onClick={onAgentClick}
                      className={`text-left font-semibold text-sky-100 hover:text-white focus:outline-none focus:ring-2 focus:ring-sky-400/60 transition-all duration-300 ${textSize} break-words`}
                      title={metadataTooltip ?? undefined}
                    >
                      {agentDisplayName}
                    </button>
                  ) : (
                    <span
                      className={`text-left font-semibold text-sky-100 transition-all duration-300 ${textSize} break-words`}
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
                      className="inline-flex items-center justify-center text-slate-300 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-50 flex-shrink-0"
                      title={metadataTooltip ?? 'Download session transcript'}
                    >
                      <Download className="h-4 w-4" />
                    </button>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 min-w-0">
                  {onAgentClick ? (
                    <button
                      type="button"
                      onClick={onAgentClick}
                      className={`text-left font-semibold text-sky-100 hover:text-white focus:outline-none focus:ring-2 focus:ring-sky-400/60 transition-all duration-300 ${textSize} break-words`}
                      title={metadataTooltip ?? undefined}
                    >
                      {agentDisplayName}
                    </button>
                  ) : (
                    <span
                      className={`text-left font-semibold text-sky-100 transition-all duration-300 ${textSize} break-words`}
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
                      className="inline-flex items-center justify-center text-slate-300 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-50 flex-shrink-0"
                      title={metadataTooltip ?? 'Download session transcript'}
                    >
                      <Download className="h-4 w-4" />
                    </button>
                  ) : null}
                </div>
                <p className="text-xs text-slate-400 leading-tight whitespace-normal break-words">
                  {subtitleText}
                </p>
              </>
            )}
          </div>
        </div>

        {showPublishButton ? (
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
});
