import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';
import { normalizeProviderInput, providerDisplayLabel } from '@aglit-ai/types';
import {
  Bot,
  Brain,
  BrainCircuit,
  Bug,
  Maximize2,
  Monitor,
  MoreHorizontal,
  Settings,
  Shield,
  Terminal,
  X,
} from 'lucide-react';

import analyticsService from '../../../analytics';
import { useToast } from '../../../hooks/useToast';
import { executeTool } from '../../../hooks/useToolsAPI';
import { useTypedTranslation } from '../../../i18n';
import { type Agent as LocalAgent, useAgentStore } from '../../../stores/agentStore';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import type { ApiAgent } from '../../../types/api';
import { AnchoredLauncherMenu, LauncherMenuItem } from '../../AnchoredLauncherMenu';
import { DocsButton } from '../../DocsButton';
import { GradientButton } from '../../GradientButton';
import {
  type HomeAgentSettingsDialogKey,
  HomeAgentSettingsDialogs,
} from '../../home/HomeAgentSettingsDialogs';
import { ChatPublishDialog } from '../ChatPublishDialog';
import { stripPastedTags } from '../PastedContentInput';
import { AgentMemoryDialog } from './AgentMemoryDialog';
import { ChatDocsDialog } from './ChatDocsDialog';
import { useChatSettingsStore } from './chatSettingsStore';
import type { ChatAgentSummary } from './types';

type DesktopChatHeaderBarProps = {
  agent: ChatAgentSummary | null;
  agentId: string;
  allowSessionActions: boolean;
  publishLoading: boolean;
  onPublish: () => void;
  onDocsClick?: () => void;
  onAgentClick?: () => void;
  autopilotEnabled?: boolean;
  onAutopilotToggle?: (enabled: boolean) => void;
  metadataTooltip?: string | null;
  currentSession?: SessionConversation | null;
  initialSession?: SessionConversation | null;
  variant?: 'default' | 'publicChat' | 'windowed';
  onBack?: (() => void) | null;
  chatTitle?: string;
  chatSubtitle?: string;
  onOpenSettings?: () => void;
  onOpenMemory?: () => void;
  onOpenComputer?: () => void;
  computerDisabled?: boolean;
  computerActive?: boolean;
  onOpenTerminal?: () => void;
  terminalDisabled?: boolean;
  onExpand?: () => void;
  showDeveloperControls: boolean;
  readActionsAutoApproved?: boolean;
  onToggleReadActionsAutoApprove?: () => void;
  onOpenPermissionsDialog?: () => void;
  onOpenIntelligenceDialog?: () => void;
  onReportIssue?: () => void;
  onCloseWindow?: () => void;
};

const DesktopChatHeaderBar = memo(function DesktopChatHeaderBar({
  agent,
  agentId,
  allowSessionActions,
  publishLoading,
  onPublish,
  onDocsClick,
  onAgentClick,
  autopilotEnabled = false,
  onAutopilotToggle,
  metadataTooltip = null,
  currentSession = null,
  initialSession = null,
  variant = 'default',
  onBack,
  chatTitle,
  chatSubtitle,
  onOpenSettings,
  onOpenMemory,
  onOpenComputer,
  computerDisabled = false,
  computerActive = false,
  onOpenTerminal,
  terminalDisabled = false,
  onExpand,
  showDeveloperControls,
  readActionsAutoApproved = false,
  onToggleReadActionsAutoApprove,
  onOpenPermissionsDialog,
  onOpenIntelligenceDialog,
  onReportIssue,
  onCloseWindow,
}: DesktopChatHeaderBarProps) {
  const { t } = useTypedTranslation();
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const avatarSrc = agent?.picture || null;
  const agentDisplayName = agent?.name ?? agentId;
  const showSettingsButton = showDeveloperControls && typeof onOpenSettings === 'function';
  const showMemoryButton = showDeveloperControls && typeof onOpenMemory === 'function';
  const settingsLabel = chatTitle
    ? t('chatHeader.settingsForChat', { chatTitle })
    : t('chatHeader.settings');

  const isPublicChat = variant === 'publicChat';
  const isWindowed = variant === 'windowed';
  const normalizedChatSubtitle = typeof chatSubtitle === 'string' ? chatSubtitle.trim() : '';
  const normalizedChatTitle = typeof chatTitle === 'string' ? chatTitle.trim() : '';
  const normalizeHeaderSubtitleText = useCallback((value: unknown): string => {
    if (typeof value !== 'string') {
      return '';
    }
    const withoutTags = stripPastedTags(value);
    return withoutTags.replace(/\s+/g, ' ').trim();
  }, []);
  const isSyntheticUserMessageForHeader = useCallback(
    (message: SessionConversation['messages'][number]) => {
      if (message.hidden === true) {
        return true;
      }
      const metadata = message.metadata as Record<string, unknown> | undefined;
      if (!metadata) {
        return false;
      }
      if (metadata.synthetic === true || metadata.isSynthetic === true) {
        return true;
      }
      const source =
        typeof metadata.source === 'string' ? metadata.source.trim().toLowerCase() : '';
      if (!source) {
        return false;
      }
      return source.includes('synthetic') || source.includes('prewarm');
    },
    []
  );
  const firstActualUserMessage = useMemo(() => {
    const messages = currentSession?.messages ?? initialSession?.messages ?? [];
    for (const message of messages) {
      if (!message || message.role !== 'user') {
        continue;
      }
      if (isSyntheticUserMessageForHeader(message)) {
        continue;
      }
      const normalized = normalizeHeaderSubtitleText(message.content);
      if (normalized.length > 0) {
        return normalized;
      }
    }
    return '';
  }, [
    currentSession?.messages,
    initialSession?.messages,
    isSyntheticUserMessageForHeader,
    normalizeHeaderSubtitleText,
  ]);
  const agentDescriptionFallback = useMemo(
    () => normalizeHeaderSubtitleText(agent?.shortDescription ?? agent?.description),
    [agent?.description, agent?.shortDescription, normalizeHeaderSubtitleText]
  );
  const subtitleText =
    normalizedChatSubtitle ||
    normalizedChatTitle ||
    firstActualUserMessage ||
    agentDescriptionFallback ||
    t('chatHeader.interactiveSession');
  const useCompactSizing = isPublicChat || isWindowed;
  const showDocsButton = !isPublicChat && typeof onDocsClick === 'function';
  const showPublishButton = !isPublicChat;
  const publishDisabled = publishLoading || !allowSessionActions;
  const showAutopilotToggle = typeof onAutopilotToggle === 'function';
  const iconSize = useCompactSizing ? 'h-9 w-9' : 'h-12 w-12';
  const iconInnerSize = useCompactSizing ? 'h-4 w-4' : 'h-5 w-5';
  const iconRounding = 'rounded-xl';
  const headerPadding = isWindowed ? 'px-3 py-2' : isPublicChat ? 'px-5 py-3' : 'px-6 py-4';
  const textSize = useCompactSizing ? 'text-sm' : 'text-xl';
  const stackSpacing = useCompactSizing ? 'space-y-0' : 'space-y-1';
  const showBackButton = isPublicChat && typeof onBack === 'function';
  const headerContentGap = useCompactSizing ? (showBackButton ? 'gap-2' : 'gap-3') : 'gap-3';

  const headerHeightClass = isPublicChat || isWindowed ? 'flex items-center' : '';
  // Add safe area padding for phone island/notch on public chat
  const safeAreaClass = isPublicChat
    ? 'pt-[max(env(safe-area-inset-top),0.75rem)] pl-[max(env(safe-area-inset-left),1.25rem)] pr-[max(env(safe-area-inset-right),1.25rem)]'
    : '';
  const headerBackgroundClass = 'bg-slate-900/70';
  const dragStyle = isWindowed ? ({ WebkitAppRegion: 'drag' } as React.CSSProperties) : undefined;
  const noDrag = isWindowed ? ({ WebkitAppRegion: 'no-drag' } as React.CSSProperties) : undefined;
  const showComputerButton = Boolean(onOpenComputer);
  const showAgentMenu =
    typeof onToggleReadActionsAutoApprove === 'function' ||
    typeof onOpenPermissionsDialog === 'function' ||
    typeof onOpenIntelligenceDialog === 'function' ||
    typeof onReportIssue === 'function';
  const autopilotFlareClass = isWindowed && !autopilotEnabled ? 'autopilot-attention-flare' : '';
  const autopilotButtonClass = `group cursor-pointer flex-shrink-0 inline-flex items-center gap-2 overflow-hidden rounded-full border px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-[0.22em] transition disabled:cursor-not-allowed disabled:opacity-50 ${
    autopilotEnabled
      ? 'border-cyan-300/45 bg-[linear-gradient(135deg,rgba(34,211,238,0.24),rgba(59,130,246,0.2),rgba(16,185,129,0.16))] text-cyan-50 shadow-[0_0_28px_rgba(34,211,238,0.22),inset_0_1px_0_rgba(255,255,255,0.16)]'
      : 'border-slate-700/70 bg-[linear-gradient(135deg,rgba(15,23,42,0.96),rgba(30,41,59,0.82))] text-slate-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] hover:border-cyan-400/35 hover:text-sky-100'
  } ${autopilotFlareClass}`;
  const autopilotSignalClass = `h-2 w-2 rounded-full ${
    autopilotEnabled
      ? 'bg-cyan-200 shadow-[0_0_12px_rgba(34,211,238,0.95)]'
      : 'bg-slate-500 group-hover:bg-sky-300'
  }`;
  const resolvedMetadataTooltip = useMemo(() => {
    if (metadataTooltip) {
      return metadataTooltip;
    }
    const segments: string[] = [];
    const rawProvider = currentSession?.sessionContext?.providerSettings?.chatProvider ?? null;
    if (rawProvider) {
      const normalizedProvider =
        typeof rawProvider === 'string' ? normalizeProviderInput(rawProvider) : rawProvider;
      const providerLabel = providerDisplayLabel(normalizedProvider);
      if (providerLabel) {
        segments.push(`Provider: ${providerLabel}`);
      }
    }
    const chatModel = currentSession?.sessionContext?.providerSettings?.chatModel;
    if (chatModel) {
      segments.push(`Model: ${chatModel}`);
    }
    const sessionAgentVersion = currentSession?.sessionContext?.agentVersion;
    const agentVersion =
      typeof agent?.version === 'number'
        ? agent.version
        : typeof sessionAgentVersion === 'number'
          ? sessionAgentVersion
          : null;
    if (typeof agentVersion === 'number') {
      segments.push(`Version: v${agentVersion}`);
    }
    const toolNames = Array.from(
      new Set(
        (currentSession?.toolExecutions ?? [])
          .map((execution: ToolExecutionRecord) => {
            const name = execution.toolDisplayName || execution.toolName || execution.toolId;
            return typeof name === 'string' ? name.trim() : '';
          })
          .filter((name: string) => name.length > 0)
      )
    ).sort((left, right) => left.localeCompare(right));
    if (toolNames.length > 0) {
      segments.push(`Tools:\n${toolNames.map(name => `• ${name}`).join('\n')}`);
    }
    return segments.length > 0 ? segments.join('\n\n') : null;
  }, [
    agent?.version,
    currentSession?.sessionContext?.agentVersion,
    currentSession?.sessionContext?.providerSettings?.chatModel,
    currentSession?.sessionContext?.providerSettings?.chatProvider,
    currentSession?.toolExecutions,
    metadataTooltip,
  ]);

  return (
    <header
      className={`relative flex-none border-b border-slate-800/60 ${headerBackgroundClass} transition-all duration-300 ${headerPadding} ${headerHeightClass} ${safeAreaClass}`.trim()}
      data-chat-dialog-header="true"
      style={dragStyle}
    >
      {isWindowed ? (
        <div
          className="absolute inset-x-0 top-0 h-2 cursor-grab active:cursor-grabbing"
          style={dragStyle}
          aria-hidden="true"
        />
      ) : null}
      <div className="flex w-full items-center justify-between gap-4">
        <div className={`flex items-center ${headerContentGap} min-w-0 flex-1`}>
          {showBackButton ? (
            <button
              type="button"
              onClick={onBack!}
              className="inline-flex items-center justify-center text-slate-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 text-xl leading-none px-3 py-1"
              aria-label={t('chatHeader.goBack')}
              style={noDrag}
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
                    title={resolvedMetadataTooltip ?? agentDisplayName}
                  >
                    {agentDisplayName}
                  </button>
                ) : (
                  <span
                    className={`text-left font-semibold text-sky-100 transition-all duration-300 ${textSize} truncate`}
                    title={resolvedMetadataTooltip ?? agentDisplayName}
                  >
                    {agentDisplayName}
                  </span>
                )}
                {showAgentMenu ? (
                  <button
                    ref={menuButtonRef}
                    type="button"
                    onClick={() => setMenuOpen(open => !open)}
                    className="flex-shrink-0 inline-flex items-center justify-center rounded-full border border-slate-700/60 bg-slate-900/60 p-1.5 text-slate-300 transition hover:border-sky-400/40 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                    title="Open agent menu"
                    aria-label="Open agent menu"
                    style={noDrag}
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </button>
                ) : null}
                {/* Settings button for non-public chat variants (public chat shows it on the right) */}
                {showSettingsButton && !isPublicChat ? (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="flex-shrink-0 inline-flex items-center justify-center rounded-full border border-slate-700/60 bg-slate-900/60 p-1.5 text-slate-300 transition hover:border-sky-400/40 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                    title={settingsLabel}
                    aria-label={settingsLabel}
                    style={noDrag}
                  >
                    <Settings className="h-3.5 w-3.5" />
                  </button>
                ) : null}
                {onExpand ? (
                  <button
                    type="button"
                    onClick={onExpand}
                    className="flex-shrink-0 inline-flex items-center justify-center rounded-full border border-slate-700/60 bg-slate-900/60 p-1.5 text-slate-300 transition hover:border-sky-400/40 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                    title={t('chatHeader.popOutToOverlay')}
                    aria-label={t('chatHeader.popOutToOverlay')}
                    style={noDrag}
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              <p
                className={`leading-tight truncate ${useCompactSizing ? 'text-xs text-slate-400/80' : 'text-xs text-slate-400'}`}
                title={subtitleText}
              >
                {subtitleText}
              </p>
            </>
          </div>
        </div>

        {/* Right side controls */}
        {isPublicChat ? (
          <div className="flex items-center gap-1.5 shrink-0">
            {showAutopilotToggle ? (
              <button
                type="button"
                role="switch"
                aria-checked={autopilotEnabled}
                onClick={() => onAutopilotToggle?.(!autopilotEnabled)}
                disabled={!allowSessionActions}
                className={autopilotButtonClass}
                title={
                  autopilotEnabled ? t('chatHeader.autopilotOn') : t('chatHeader.autopilotOff')
                }
                aria-label={
                  autopilotEnabled ? t('chatHeader.autopilotOn') : t('chatHeader.autopilotOff')
                }
                style={noDrag}
              >
                {t('chatHeader.autopilot')}
                <span className={autopilotSignalClass} />
              </button>
            ) : null}
            {showMemoryButton ? (
              <button
                type="button"
                onClick={onOpenMemory}
                className="flex-shrink-0 inline-flex items-center justify-center rounded-lg bg-slate-700/50 p-1.5 text-slate-300 transition hover:bg-slate-600/70 hover:text-purple-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400/60"
                title={t('chatHeader.agentMemory')}
                aria-label={t('chatHeader.agentMemory')}
                style={noDrag}
              >
                <Brain className="h-4 w-4" />
              </button>
            ) : null}
            {showSettingsButton ? (
              <button
                type="button"
                onClick={onOpenSettings}
                className="flex-shrink-0 inline-flex items-center justify-center rounded-lg bg-slate-700/50 p-1.5 text-slate-300 transition hover:bg-slate-600/70 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                title={settingsLabel}
                aria-label={settingsLabel}
                style={noDrag}
              >
                <Settings className="h-4 w-4" />
              </button>
            ) : null}
            {onOpenTerminal ? (
              <button
                type="button"
                onClick={onOpenTerminal}
                disabled={terminalDisabled}
                className={`flex-shrink-0 inline-flex items-center justify-center rounded-lg bg-slate-700/50 p-1.5 text-slate-300 transition hover:bg-slate-600/70 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 ${
                  terminalDisabled ? 'cursor-not-allowed opacity-50 hover:bg-slate-700/50' : ''
                }`}
                title={t('chatHeader.openTerminal')}
                aria-label={t('chatHeader.openTerminal')}
                style={noDrag}
              >
                <Terminal className="h-4 w-4" />
              </button>
            ) : null}
            {showComputerButton ? (
              <button
                type="button"
                onClick={onOpenComputer!}
                disabled={computerDisabled}
                aria-pressed={computerActive}
                className={`flex-shrink-0 inline-flex items-center justify-center rounded-lg p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 ${
                  computerActive && !computerDisabled
                    ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-400/50 hover:bg-sky-500/25'
                    : 'bg-slate-700/50 text-slate-300 hover:bg-slate-600/70 hover:text-white'
                } ${computerDisabled ? 'cursor-not-allowed opacity-50 hover:bg-slate-700/50' : ''}`}
                title={t('chatHeader.openComputer')}
                aria-label={t('chatHeader.openComputer')}
                style={noDrag}
              >
                <Monitor className="h-4 w-4" />
              </button>
            ) : null}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            {/* Voice controls (temporarily hidden) */}
            {/*
          {onVoiceVolumeChange || onMicClick ? (
            <div className="flex items-center gap-1">
              {onVoiceVolumeChange ? (
                <div className="relative" ref={volumeRef}>
                  <button
                    type="button"
                    onClick={() => setVolumeOpen(open => !open)}
                    className="inline-flex items-center justify-center rounded-full border border-slate-700/60 bg-slate-900/60 p-1.5 text-slate-200 transition hover:border-sky-400/50 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                    title="Avatar volume"
                    aria-label="Avatar volume"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                  </button>
                  {volumeOpen ? (
                    <div className="absolute right-0 mt-2 w-44 rounded-lg border border-slate-700 bg-slate-900/95 px-3 py-2 shadow-xl">
                      <div className="mb-2 flex items-center justify-between text-[11px] font-semibold text-slate-200">
                        <span>Avatar volume</span>
                        <span>{Math.round(resolvedVolume * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={Math.round(resolvedVolume * 100)}
                        onChange={event => handleVolumeChange(Number(event.target.value) / 100)}
                        className="w-full accent-sky-400"
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
              {onMicClick ? (
                <button
                  type="button"
                  onClick={onMicClick}
                  className={`flex-shrink-0 inline-flex items-center justify-center rounded-full p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 ${
                    isMicMuted
                      ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30 border border-red-500/40'
                      : micActive
                        ? 'bg-green-500/20 text-green-400 hover:bg-green-500/30 border border-green-500/40'
                        : 'bg-slate-900/60 text-slate-300 hover:border-sky-400/40 hover:text-white border border-slate-700/60'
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
          ) : null}
          */}
            {showAutopilotToggle ? (
              <button
                type="button"
                role="switch"
                aria-checked={autopilotEnabled}
                onClick={() => onAutopilotToggle?.(!autopilotEnabled)}
                disabled={!allowSessionActions}
                className={autopilotButtonClass}
                title={
                  autopilotEnabled ? t('chatHeader.autopilotOn') : t('chatHeader.autopilotOff')
                }
                aria-label={
                  autopilotEnabled ? t('chatHeader.autopilotOn') : t('chatHeader.autopilotOff')
                }
                style={noDrag}
              >
                {t('chatHeader.autopilot')}
                <span className={autopilotSignalClass} />
              </button>
            ) : null}

            {/* Memory button - between Autopilot and Settings */}
            {showMemoryButton ? (
              <button
                type="button"
                onClick={onOpenMemory}
                className="flex-shrink-0 inline-flex items-center justify-center rounded-full border border-slate-700/60 bg-slate-900/60 p-1.5 text-slate-300 transition hover:border-purple-400/40 hover:text-purple-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400/60"
                title={t('chatHeader.agentMemory')}
                aria-label={t('chatHeader.agentMemory')}
                style={noDrag}
              >
                <Brain className="h-3.5 w-3.5" />
              </button>
            ) : null}
            {isWindowed && typeof onCloseWindow === 'function' ? (
              <button
                type="button"
                onClick={onCloseWindow}
                className="flex-shrink-0 inline-flex items-center justify-center rounded-full border border-slate-700/60 bg-slate-900/60 p-1.5 text-slate-400 transition hover:border-red-400/40 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60"
                title={t('chat.overlay.closeWindow')}
                aria-label={t('chat.overlay.closeWindow')}
                style={noDrag}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
            {showDocsButton ? <DocsButton onClick={onDocsClick} variant="header" /> : null}
            {showPublishButton ? (
              <GradientButton
                onClick={onPublish}
                disabled={publishDisabled}
                size="md"
                className="px-3 py-2 shadow-[0_0_28px_rgba(59,130,246,0.35)]"
              >
                {publishLoading ? t('chatHeader.preparing') : t('chatHeader.publish')}
              </GradientButton>
            ) : null}
          </div>
        )}
      </div>
      {showAgentMenu ? (
        <AnchoredLauncherMenu
          isOpen={menuOpen}
          onClose={() => setMenuOpen(false)}
          anchorRef={menuButtonRef}
          side="bottom"
          align="end"
          widthClassName="w-[280px]"
        >
          <div className="pb-1">
            {typeof onToggleReadActionsAutoApprove === 'function' ? (
              <div className="px-3 py-2">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-700/70 bg-slate-900/70 px-2.5 py-2">
                  <div className="min-w-0">
                    <div className="truncate text-[10px] font-medium text-slate-200">Approvals</div>
                    <div className="truncate text-[9px] text-slate-500">
                      Auto-approve read actions
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={readActionsAutoApproved}
                    aria-label="Toggle auto-approve read actions"
                    onClick={onToggleReadActionsAutoApprove}
                    disabled={autopilotEnabled}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition ${
                      readActionsAutoApproved
                        ? 'border-emerald-300/60 bg-emerald-400/30'
                        : 'border-slate-600/80 bg-slate-700/70'
                    } ${autopilotEnabled ? 'cursor-not-allowed opacity-45' : ''}`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                        readActionsAutoApproved ? 'translate-x-4' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>
              </div>
            ) : null}
            <div className="px-1">
              {typeof onOpenPermissionsDialog === 'function' ? (
                <LauncherMenuItem
                  icon={<Shield className="h-[11px] w-[11px]" />}
                  label="Permissions"
                  subtitle="Websites, folders, terminal, apps"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenPermissionsDialog();
                  }}
                />
              ) : null}
              {typeof onOpenIntelligenceDialog === 'function' ? (
                <LauncherMenuItem
                  icon={<BrainCircuit className="h-[11px] w-[11px]" />}
                  label="Intelligence"
                  subtitle="Memories and instructions"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenIntelligenceDialog();
                  }}
                />
              ) : null}
              {typeof onReportIssue === 'function' ? (
                <LauncherMenuItem
                  icon={<Bug className="h-[11px] w-[11px]" />}
                  label="Report Issue"
                  subtitle="Open Lucas with a debugging brief"
                  onClick={() => {
                    setMenuOpen(false);
                    onReportIssue();
                  }}
                />
              ) : null}
            </div>
          </div>
        </AnchoredLauncherMenu>
      ) : null}
    </header>
  );
});

type DesktopChatHeaderProps = Omit<
  DesktopChatHeaderBarProps,
  'publishLoading' | 'onPublish' | 'onDocsClick' | 'showDeveloperControls'
> & {
  loadPublishAgent?: () => Promise<ApiAgent | null>;
  docsBaseUrl?: string | null;
  sessionId?: string | null;
  isVoiceMode?: boolean;
  /** External handler for opening settings - allows opening before session exists */
  onOpenSettings?: () => void;
  /** External handler for starting an issue-report chat with Lucas */
  onReportIssue?: () => void;
  /** Optional close action shown for windowed chat headers */
  onCloseWindow?: () => void;
};

export function DesktopChatHeader({
  agent,
  agentId,
  allowSessionActions,
  metadataTooltip,
  currentSession,
  initialSession,
  variant = 'default',
  onBack,
  chatTitle,
  chatSubtitle,
  onExpand,
  onAgentClick,
  loadPublishAgent: externalLoadPublishAgent,
  docsBaseUrl,
  sessionId,
  isVoiceMode = false,
  onOpenSettings: externalOpenSettings,
  onReportIssue,
  onCloseWindow,
  onOpenComputer,
  computerDisabled,
  computerActive,
  onOpenTerminal,
  terminalDisabled,
  autopilotEnabled,
  onAutopilotToggle,
}: DesktopChatHeaderProps) {
  const { t } = useTypedTranslation();
  const { error: showError } = useToast();
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publishApiAgent, setPublishApiAgent] = useState<ApiAgent | null>(null);
  const [publishLoading, setPublishLoading] = useState(false);
  const [docsDialogOpen, setDocsDialogOpen] = useState(false);
  const [memoryDialogOpen, setMemoryDialogOpen] = useState(false);
  const [activeAgentDialog, setActiveAgentDialog] = useState<HomeAgentSettingsDialogKey>(null);

  const openSettings = useChatSettingsStore(state => state.openSettings);
  const developerModeEnabled = useProviderSettingsStore(state => state.developerModeEnabled);
  const providerSettingsInitialized = useProviderSettingsStore(state => state.isInitialized);
  const refreshProviderSettings = useProviderSettingsStore(state => state.refresh);
  const toolApprovalMode = useProviderSettingsStore(state => state.toolApprovalMode);
  const setToolApprovalMode = useProviderSettingsStore(state => state.setToolApprovalMode);
  const storedAgent = useAgentStore(state =>
    state.agents.find(candidate => candidate.id === agentId)
  );
  const readActionsAutoApproved = toolApprovalMode === 'read_only';
  const agentForDialogs: LocalAgent =
    storedAgent ??
    ({
      id: agentId,
      name: agent?.name ?? agentId,
      description: agent?.description,
      shortDescription: agent?.shortDescription,
      picture: agent?.picture ?? undefined,
      toolIds: agent?.toolIds,
      securityConfig: agent?.securityConfig,
      systemPrompt: '',
    } as LocalAgent);
  const resolvedDocsBaseUrl = useMemo(() => {
    if (docsBaseUrl && docsBaseUrl.trim().length > 0) {
      return docsBaseUrl;
    }
    const runtimePort = (
      window as Window & {
        AGLIT_SERVER_PORT?: string | number;
        __AGLIT_SERVER_PORT__?: string | number;
      }
    ).AGLIT_SERVER_PORT;
    const fallbackRuntimePort = (
      window as Window & {
        __AGLIT_SERVER_PORT__?: string | number;
      }
    ).__AGLIT_SERVER_PORT__;
    const fromWindow = runtimePort ?? fallbackRuntimePort;
    const fromViteEnv =
      typeof import.meta.env.VITE_API_PORT === 'string' ? import.meta.env.VITE_API_PORT.trim() : '';
    const docsServerPort =
      typeof fromWindow === 'string' && fromWindow.trim().length > 0
        ? fromWindow.trim()
        : typeof fromWindow === 'number'
          ? String(fromWindow)
          : fromViteEnv || '49117';
    return `http://localhost:${docsServerPort}`;
  }, [docsBaseUrl]);

  useEffect(() => {
    if (providerSettingsInitialized || typeof window === 'undefined') {
      return;
    }

    const isRemoteScoped =
      (window as any).__CHAT_MODE__ === 'public' ||
      (window as any).__CHAT_MODE__ === 'user' ||
      window.location?.pathname?.includes('/remote-access/');

    if (!isRemoteScoped) {
      return;
    }

    void refreshProviderSettings().catch(error => {
      console.warn('[DesktopChatHeader] Failed to refresh provider settings:', error);
    });
  }, [providerSettingsInitialized, refreshProviderSettings]);

  const loadPublishAgent = useCallback(async (): Promise<ApiAgent | null> => {
    if (!agentId) {
      showError(t('chat.dialogErrors.unableLoadAgentDetailsForPublishing'));
      return null;
    }
    try {
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'get', agentId },
        x_aglit_ai_tool_reason: `UI: Get agent ${agentId}`,
      });
      const agentData = result.data?.agent;
      if (!result.success || !agentData?.id) {
        throw new Error(result.error || 'Failed to load agent');
      }
      return agentData as ApiAgent & { id: string };
    } catch (error) {
      console.error('❌ Failed to open publish dialog', error);
      showError(t('chat.dialogErrors.unableOpenPublishDialog'));
      return null;
    }
  }, [agentId, showError, t]);

  const handlePublish = useCallback(async () => {
    if (!allowSessionActions) return;
    setPublishLoading(true);
    try {
      const agentData = externalLoadPublishAgent
        ? await externalLoadPublishAgent()
        : await loadPublishAgent();
      if (agentData) {
        setPublishApiAgent(agentData);
        setPublishDialogOpen(true);
      }
    } finally {
      setPublishLoading(false);
    }
  }, [allowSessionActions, externalLoadPublishAgent, loadPublishAgent]);

  // Use external handler if provided (allows opening before session exists)
  // Otherwise fall back to internal handler that requires a real session
  const internalOpenSettings = useCallback(() => {
    if (!sessionId) return;
    if (!allowSessionActions) return;
    analyticsService.trackEvent('chat_settings_opened', {
      chat_surface:
        variant === 'publicChat'
          ? 'remote_chat'
          : variant === 'windowed'
            ? 'desktop_windowed'
            : 'desktop',
      chat_mode: isVoiceMode ? 'voice' : 'text',
      agent_id: agentId || undefined,
      session_id: sessionId || undefined,
      settings_session_id: sessionId,
    });
    openSettings(sessionId);
  }, [agentId, allowSessionActions, isVoiceMode, openSettings, sessionId, variant]);

  const handleOpenSettings = externalOpenSettings ?? internalOpenSettings;
  const handleCloseWindow = useCallback(() => {
    analyticsService.trackEvent('chat_window_close_clicked', {
      source: 'windowed_header',
      chat_surface:
        variant === 'publicChat'
          ? 'remote_chat'
          : variant === 'windowed'
            ? 'desktop_windowed'
            : 'desktop',
      chat_mode: isVoiceMode ? 'voice' : 'text',
      agent_id: agentId || undefined,
      session_id: sessionId || undefined,
    });
    const avatarOverlayAPI = (
      window as Window & {
        avatarOverlayAPI?: { exit?: () => void };
      }
    ).avatarOverlayAPI;
    if (avatarOverlayAPI?.exit) {
      avatarOverlayAPI.exit();
      return;
    }
    onCloseWindow?.();
  }, [agentId, isVoiceMode, onCloseWindow, sessionId, variant]);

  const handleOpenMemory = useCallback(() => {
    setMemoryDialogOpen(true);
  }, []);
  const handleToggleReadApprovals = useCallback(() => {
    void setToolApprovalMode(readActionsAutoApproved ? 'all' : 'read_only');
  }, [readActionsAutoApproved, setToolApprovalMode]);

  return (
    <>
      <DesktopChatHeaderBar
        agent={agent}
        agentId={agentId}
        allowSessionActions={allowSessionActions}
        publishLoading={publishLoading}
        onPublish={handlePublish}
        onDocsClick={resolvedDocsBaseUrl ? () => setDocsDialogOpen(true) : undefined}
        onAgentClick={onAgentClick}
        autopilotEnabled={autopilotEnabled}
        onAutopilotToggle={onAutopilotToggle}
        metadataTooltip={metadataTooltip}
        currentSession={currentSession}
        initialSession={initialSession}
        variant={variant}
        onBack={onBack ?? undefined}
        chatTitle={chatTitle}
        chatSubtitle={chatSubtitle}
        onOpenSettings={
          externalOpenSettings ?? (allowSessionActions ? handleOpenSettings : undefined)
        }
        onOpenMemory={handleOpenMemory}
        onOpenComputer={onOpenComputer}
        computerDisabled={computerDisabled}
        computerActive={computerActive}
        onOpenTerminal={onOpenTerminal}
        terminalDisabled={terminalDisabled}
        onExpand={onExpand}
        showDeveloperControls={developerModeEnabled}
        readActionsAutoApproved={readActionsAutoApproved}
        onToggleReadActionsAutoApprove={handleToggleReadApprovals}
        onOpenPermissionsDialog={() => setActiveAgentDialog('security')}
        onOpenIntelligenceDialog={() => setActiveAgentDialog('intelligence')}
        onReportIssue={onReportIssue}
        onCloseWindow={handleCloseWindow}
      />

      <ChatPublishDialog
        isOpen={publishDialogOpen}
        agent={publishApiAgent}
        onClose={() => setPublishDialogOpen(false)}
      />

      {resolvedDocsBaseUrl ? (
        <ChatDocsDialog
          isOpen={docsDialogOpen}
          onClose={() => setDocsDialogOpen(false)}
          baseUrl={resolvedDocsBaseUrl}
        />
      ) : null}

      <AgentMemoryDialog
        isOpen={memoryDialogOpen}
        onClose={() => setMemoryDialogOpen(false)}
        agentId={agentId}
        agentName={agent?.name ?? agentId}
      />

      <HomeAgentSettingsDialogs
        agent={agentForDialogs}
        activeDialog={activeAgentDialog}
        onClose={() => setActiveAgentDialog(null)}
      />
    </>
  );
}
