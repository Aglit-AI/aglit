import { memo, useCallback, useState } from 'react';

import { Bot, Maximize2, Mic, MicOff, MoreVertical } from 'lucide-react';

import type { ApiAgent } from '../../../types/api';
import { DocsButton } from '../../DocsButton';
import { GradientButton } from '../../GradientButton';
import { ChatPublishDialog } from '../ChatPublishDialog';
import { ChatDocsDialog } from './ChatDocsDialog';
import { ChatSettingsDialogPortal } from './ChatSettingsDialogPortal';
import { useChatSettingsStore } from './chatSettingsStore';
import type { ChatAgentSummary } from './types';

type ChatDialogHeaderBarProps = {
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
  chatTitle?: string;
  onOpenSettings?: () => void;
  onExpand?: () => void;
  // Mic button props for public chat voice mode
  isVoiceMode?: boolean;
  isMicMuted?: boolean;
  onMicClick?: () => void;
};

const ChatDialogHeaderBar = memo(function ChatDialogHeaderBar({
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
  chatTitle,
  onOpenSettings,
  onExpand,
  isVoiceMode = false,
  isMicMuted = false,
  onMicClick,
}: ChatDialogHeaderBarProps) {
  const avatarSrc = agent?.picture || null;
  const agentDisplayName = agent?.name ?? agentId;
  const subtitleText = agent?.shortDescription || agent?.description || 'Interactive session';
  const showSettingsButton = typeof onOpenSettings === 'function';
  const settingsLabel = chatTitle ? `Chat settings for ${chatTitle}` : 'Chat settings';

  const isPublicChat = variant === 'publicChat';
  const showDocsButton = !isPublicChat && typeof onDocsClick === 'function';
  const showPublishButton = !isPublicChat;
  const publishDisabled = publishLoading || !allowSessionActions;
  const iconSize = isPublicChat ? 'h-8 w-8' : 'h-12 w-12';
  const iconInnerSize = isPublicChat ? 'h-4 w-4' : 'h-5 w-5';
  const iconRounding = 'rounded-xl';
  const headerPadding = isPublicChat ? 'px-3 sm:px-5 py-2 sm:py-3' : 'px-6 py-4';
  const textSize = isPublicChat ? 'text-base' : 'text-xl';
  const stackSpacing = isPublicChat ? 'space-y-0' : 'space-y-1';
  const showBackButton = isPublicChat && typeof onBack === 'function';
  const headerContentGap = isPublicChat ? (showBackButton ? 'gap-2' : 'gap-2') : 'gap-3';

  const headerHeightClass = isPublicChat ? 'flex items-center' : '';
  // Add safe area padding for phone island/notch on public chat
  const safeAreaClass = isPublicChat
    ? 'pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)]'
    : '';

  return (
    <header
      className={`flex-none border-b border-slate-800/60 bg-slate-900/70 transition-all duration-300 ${headerPadding} ${headerHeightClass} ${safeAreaClass}`.trim()}
      data-chat-dialog-header="true"
    >
      <div className="flex items-center justify-between gap-4">
        <div className={`flex items-center ${headerContentGap} min-w-0`}>
          {showBackButton ? (
            <button
              type="button"
              onClick={onBack!}
              className="inline-flex items-center justify-center text-slate-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 text-xl leading-none px-3 py-1"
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
          <div className={`min-w-0 flex-1 ${stackSpacing}`}>
            <>
              <div className="flex items-center gap-2 min-w-0">
                {onAgentClick ? (
                  <button
                    type="button"
                    onClick={onAgentClick}
                    className={`text-left font-semibold text-sky-100 hover:text-white focus:outline-none focus:ring-2 focus:ring-sky-400/60 transition-all duration-300 ${textSize} truncate`}
                    title={metadataTooltip ?? agentDisplayName}
                  >
                    {agentDisplayName}
                  </button>
                ) : (
                  <span
                    className={`text-left font-semibold text-sky-100 transition-all duration-300 ${textSize} truncate`}
                    title={metadataTooltip ?? agentDisplayName}
                  >
                    {agentDisplayName}
                  </span>
                )}
                {showSettingsButton ? (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="flex-shrink-0 inline-flex items-center justify-center rounded-full border border-slate-700/60 bg-slate-900/60 p-1.5 text-slate-300 transition hover:border-sky-400/40 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                    title={settingsLabel}
                    aria-label={settingsLabel}
                  >
                    <MoreVertical className="h-3.5 w-3.5" />
                  </button>
                ) : null}
                {onExpand ? (
                  <button
                    type="button"
                    onClick={onExpand}
                    className="flex-shrink-0 inline-flex items-center justify-center rounded-full border border-slate-700/60 bg-slate-900/60 p-1.5 text-slate-300 transition hover:border-sky-400/40 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                    title="Pop out to overlay"
                    aria-label="Pop out to overlay"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
                {/* Mic button for public chat voice mode - green when listening, red when muted */}
                {isPublicChat && isVoiceMode && onMicClick ? (
                  <button
                    type="button"
                    onClick={onMicClick}
                    className={`flex-shrink-0 inline-flex items-center justify-center rounded-full p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 ${
                      isMicMuted
                        ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30 border border-red-500/40'
                        : 'bg-green-500/20 text-green-400 hover:bg-green-500/30 border border-green-500/40'
                    }`}
                    title={isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
                    aria-label={isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
                  >
                    {isMicMuted ? (
                      <MicOff className="h-3.5 w-3.5" />
                    ) : (
                      <Mic className="h-3.5 w-3.5" />
                    )}
                  </button>
                ) : null}
              </div>
              <p
                className={`leading-tight truncate ${isPublicChat ? 'text-[10px] text-slate-400/80' : 'text-xs text-slate-400'}`}
                title={subtitleText}
              >
                {subtitleText}
              </p>
            </>
          </div>
        </div>

        {showDocsButton || showPublishButton ? (
          <div className="flex items-center gap-2">
            {showDocsButton ? <DocsButton onClick={onDocsClick} variant="header" /> : null}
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

type SettingsHandlerProps = {
  onCloseResources?: () => void;
  onSaveChatTitle?: (title: string) => Promise<void>;
  onDeleteChat?: () => void;
  onToolClick?: (toolId: string) => void;
  onAutoApproveChange?: (value: boolean) => void;
  onAgentViewUserActionsChange?: (value: boolean) => void;
  onShowHiddenMessagesChange?: (value: boolean) => void;
};

type ChatDialogHeaderProps = Omit<
  ChatDialogHeaderBarProps,
  'publishLoading' | 'onPublish' | 'onDocsClick' | 'onOpenSettings'
> & {
  loadPublishAgent: () => Promise<ApiAgent | null>;
  docsBaseUrl?: string | null;
  sessionId?: string | null;
  settingsHandlers?: SettingsHandlerProps;
};

export function ChatDialogHeader({
  agent,
  agentId,
  allowSessionActions,
  metadataTooltip,
  variant = 'default',
  onBack,
  chatTitle,
  onExpand,
  isVoiceMode = false,
  isMicMuted = false,
  onMicClick,
  onAgentClick,
  loadPublishAgent,
  docsBaseUrl,
  sessionId,
  settingsHandlers,
}: ChatDialogHeaderProps) {
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publishApiAgent, setPublishApiAgent] = useState<ApiAgent | null>(null);
  const [publishLoading, setPublishLoading] = useState(false);
  const [docsDialogOpen, setDocsDialogOpen] = useState(false);

  const openSettings = useChatSettingsStore(state => state.openSettings);

  const handlePublish = useCallback(async () => {
    if (!allowSessionActions) return;
    setPublishLoading(true);
    try {
      const agentData = await loadPublishAgent();
      if (agentData) {
        setPublishApiAgent(agentData);
        setPublishDialogOpen(true);
      }
    } finally {
      setPublishLoading(false);
    }
  }, [allowSessionActions, loadPublishAgent]);

  const handleOpenSettings = useCallback(() => {
    if (!sessionId || !allowSessionActions) return;
    openSettings(sessionId);
  }, [allowSessionActions, openSettings, sessionId]);

  return (
    <>
      <ChatDialogHeaderBar
        agent={agent}
        agentId={agentId}
        allowSessionActions={allowSessionActions}
        publishLoading={publishLoading}
        onPublish={handlePublish}
        onDocsClick={docsBaseUrl ? () => setDocsDialogOpen(true) : undefined}
        onAgentClick={onAgentClick}
        metadataTooltip={metadataTooltip}
        variant={variant}
        onBack={onBack ?? undefined}
        chatTitle={chatTitle}
        onOpenSettings={allowSessionActions && sessionId ? handleOpenSettings : undefined}
        onExpand={onExpand}
        isVoiceMode={isVoiceMode}
        isMicMuted={isMicMuted}
        onMicClick={onMicClick}
      />

      <ChatPublishDialog
        isOpen={publishDialogOpen}
        agent={publishApiAgent}
        onClose={() => setPublishDialogOpen(false)}
      />

      {docsBaseUrl ? (
        <ChatDocsDialog
          isOpen={docsDialogOpen}
          onClose={() => setDocsDialogOpen(false)}
          baseUrl={docsBaseUrl}
        />
      ) : null}

      <ChatSettingsDialogPortal
        sessionId={sessionId}
        onCloseResources={settingsHandlers?.onCloseResources}
        onSaveChatTitle={settingsHandlers?.onSaveChatTitle}
        onDeleteChat={settingsHandlers?.onDeleteChat}
        onToolClick={settingsHandlers?.onToolClick}
        onAutoApproveChange={settingsHandlers?.onAutoApproveChange}
        onAgentViewUserActionsChange={settingsHandlers?.onAgentViewUserActionsChange}
        onShowHiddenMessagesChange={settingsHandlers?.onShowHiddenMessagesChange}
      />
    </>
  );
}
