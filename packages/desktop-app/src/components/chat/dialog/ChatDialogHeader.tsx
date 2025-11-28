import { memo, useCallback, useEffect, useRef, useState } from 'react';

import { BookOpen, Bot, Download, MoreVertical, Pencil, Trash2, XCircle } from 'lucide-react';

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
  onDownload?: () => void;
  canDownload?: boolean;
  metadataTooltip?: string | null;
  variant?: 'default' | 'publicChat';
  onBack?: (() => void) | null;
  onOpenLocalRemoteChat?: () => void;
  onCloseResources?: () => void;
  onRenameChat?: () => void;
  onDeleteChat?: () => void;
  chatTitle?: string;
  onViewConfig?: () => void;
  isRemotePublic?: boolean;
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
  onDownload,
  canDownload = true,
  metadataTooltip = null,
  variant = 'default',
  onBack,
  onOpenLocalRemoteChat,
  onCloseResources,
  onRenameChat,
  onDeleteChat,
  chatTitle,
  onViewConfig,
  isRemotePublic = false,
  showLocalRemoteChatButton = false,
}: ChatDialogHeaderProps) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const toggleMenu = useCallback(() => {
    setIsMenuOpen(prev => !prev);
  }, []);

  const closeMenu = useCallback(() => {
    setIsMenuOpen(false);
  }, []);

  // Close menu when clicking outside
  useEffect(() => {
    if (!isMenuOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        closeMenu();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isMenuOpen, closeMenu]);

  const handleCloseResources = useCallback(() => {
    closeMenu();
    onCloseResources?.();
  }, [closeMenu, onCloseResources]);

  const handleRenameChat = useCallback(() => {
    closeMenu();
    onRenameChat?.();
  }, [closeMenu, onRenameChat]);

  const handleDeleteChat = useCallback(() => {
    closeMenu();
    onDeleteChat?.();
  }, [closeMenu, onDeleteChat]);
  const handleDownload = useCallback(() => {
    closeMenu();
    if (canDownload) {
      onDownload?.();
    }
  }, [canDownload, closeMenu, onDownload]);

  const avatarSrc = agent?.picture || null;
  const agentDisplayName = agent?.name ?? agentId;
  const subtitleText = agent?.shortDescription || agent?.description || 'Interactive session';
  const hasMenuActions =
    !isRemotePublic &&
    (onCloseResources || onRenameChat || onDeleteChat || onDownload || onViewConfig);
  const menuLabel = chatTitle ? `Chat options for ${chatTitle}` : 'Chat options';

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
                {hasMenuActions && !isPublicChat ? (
                  <div className="relative" ref={menuRef}>
                    <button
                      type="button"
                      onClick={toggleMenu}
                      className="inline-flex items-center justify-center self-center text-slate-300 transition hover:text-white focus:outline-none focus:ring-2 focus:ring-sky-400/60 rounded p-1 flex-shrink-0 cursor-pointer"
                      title={menuLabel}
                      aria-label={menuLabel}
                      aria-expanded={isMenuOpen}
                      aria-haspopup="true"
                    >
                      <MoreVertical className="h-4 w-4" />
                    </button>
                    {isMenuOpen ? (
                      <div className="absolute right-0 top-full mt-1 z-50 min-w-[220px] rounded-lg border border-slate-700/60 bg-slate-900/95 backdrop-blur-sm shadow-xl py-1">
                        {onViewConfig ? (
                          <button
                            type="button"
                            onClick={() => {
                              closeMenu();
                              onViewConfig();
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800/80 hover:text-white transition-colors text-left"
                          >
                            <BookOpen className="h-4 w-4 text-slate-400" />
                            View Config
                          </button>
                        ) : null}
                        {onDownload ? (
                          <button
                            type="button"
                            onClick={handleDownload}
                            disabled={!canDownload}
                            className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800/80 hover:text-white transition-colors text-left disabled:cursor-not-allowed disabled:opacity-50"
                            title={metadataTooltip ?? 'Download session transcript'}
                          >
                            <Download className="h-4 w-4 text-slate-400" />
                            Download Transcript
                          </button>
                        ) : null}
                        {onCloseResources ? (
                          <button
                            type="button"
                            onClick={handleCloseResources}
                            className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800/80 hover:text-white transition-colors text-left"
                          >
                            <XCircle className="h-4 w-4 text-slate-400" />
                            Close Resources
                          </button>
                        ) : null}
                        {onRenameChat ? (
                          <button
                            type="button"
                            onClick={handleRenameChat}
                            className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800/80 hover:text-white transition-colors text-left"
                          >
                            <Pencil className="h-4 w-4 text-slate-400" />
                            Rename Chat
                          </button>
                        ) : null}
                        {onDeleteChat ? (
                          <>
                            <div className="my-1 border-t border-slate-700/60" />
                            <button
                              type="button"
                              onClick={handleDeleteChat}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-rose-400 hover:bg-rose-500/10 hover:text-rose-300 transition-colors text-left"
                            >
                              <Trash2 className="h-4 w-4" />
                              Delete Chat
                            </button>
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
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
