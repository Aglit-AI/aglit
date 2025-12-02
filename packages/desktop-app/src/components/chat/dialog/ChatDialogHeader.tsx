import { memo } from 'react';

import { BookOpen, Bot, MoreVertical } from 'lucide-react';

import { GradientButton } from '../../GradientButton';
import type { ChatAgentSummary } from './types';

type ChatDialogHeaderProps = {
  agent: ChatAgentSummary | null;
  agentId: string;
  allowSessionActions: boolean;
  publishLoading: boolean;
  onPublish: () => void;
  onDocsClick?: () => void;
  onAgentClick?: () => void;
  metadataTooltip?: string | null;
  variant?: 'default' | 'publicChat';
  onBack?: (() => void) | null;
  onOpenLocalRemoteChat?: () => void;
  chatTitle?: string;
  onOpenSettings?: () => void;
  showLocalRemoteChatButton?: boolean;
};

export const ChatDialogHeader = memo(function ChatDialogHeader({
  agent,
  agentId,
  allowSessionActions,
  publishLoading,
  onPublish,
  onDocsClick,
  onAgentClick,
  metadataTooltip = null,
  variant = 'default',
  onBack,
  onOpenLocalRemoteChat,
  chatTitle,
  onOpenSettings,
  showLocalRemoteChatButton = false,
}: ChatDialogHeaderProps) {
  const avatarSrc = agent?.picture || null;
  const agentDisplayName = agent?.name ?? agentId;
  const subtitleText = agent?.shortDescription || agent?.description || 'Interactive session';
  const showSettingsButton = typeof onOpenSettings === 'function';
  const settingsLabel = chatTitle ? `Chat settings for ${chatTitle}` : 'Chat settings';

  const isPublicChat = variant === 'publicChat';
  const showDocsButton = !isPublicChat && typeof onDocsClick === 'function';
  const showPublishButton = !isPublicChat;
  const publishDisabled = publishLoading || !allowSessionActions;
  const iconSize = isPublicChat ? 'h-10 w-10' : 'h-12 w-12';
  const iconInnerSize = 'h-5 w-5';
  const iconRounding = 'rounded-2xl';
  const headerPadding = isPublicChat ? 'px-4 py-2.5' : 'px-6 py-4';
  const textSize = isPublicChat ? 'text-lg' : 'text-xl';
  const stackSpacing = isPublicChat ? 'space-y-0' : 'space-y-1';
  const showBackButton = isPublicChat && typeof onBack === 'function';
  const headerContentGap = isPublicChat ? (showBackButton ? 'gap-3' : 'gap-2.5') : 'gap-3';

  const headerHeightClass = isPublicChat ? 'min-h-[10vh] flex items-center' : '';

  return (
    <header
      className={`flex-none border-b border-slate-800/60 bg-slate-900/70 transition-all duration-300 ${headerPadding} ${headerHeightClass}`.trim()}
      data-chat-dialog-header="true"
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
                {showSettingsButton ? (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="inline-flex items-center justify-center rounded-full border border-slate-700/60 bg-slate-900/60 p-2 text-slate-300 transition hover:border-sky-400/40 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                    title={settingsLabel}
                    aria-label={settingsLabel}
                  >
                    <MoreVertical className="h-4 w-4" />
                  </button>
                ) : null}
              </div>
              <p className="text-xs text-slate-400 leading-tight whitespace-normal break-words">
                {subtitleText}
              </p>
            </>
          </div>
        </div>

        {showDocsButton || showPublishButton ? (
          <div className="flex items-center gap-2">
            {showLocalRemoteChatButton && onOpenLocalRemoteChat ? (
              <button
                type="button"
                onClick={onOpenLocalRemoteChat}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-sm font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-sky-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                title="Open local remote chat (localhost, no Cloudflare)"
              >
                Local
              </button>
            ) : null}
            {showDocsButton ? (
              <button
                type="button"
                onClick={onDocsClick}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-sm font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-sky-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
              >
                <BookOpen className="h-4 w-4" />
                Docs
              </button>
            ) : null}
            {showPublishButton ? (
              <GradientButton
                onClick={onPublish}
                disabled={publishDisabled}
                size="md"
                className="px-3 py-2 shadow-[0_0_28px_rgba(59,130,246,0.35)]"
              >
                {publishLoading ? 'Preparing…' : 'Publish'}
              </GradientButton>
            ) : null}
          </div>
        ) : null}
      </div>
    </header>
  );
});
