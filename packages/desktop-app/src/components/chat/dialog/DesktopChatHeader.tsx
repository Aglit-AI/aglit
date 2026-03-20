import { memo, useCallback, useEffect, useRef, useState } from 'react';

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
} from 'lucide-react';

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
  variant?: 'default' | 'publicChat' | 'windowed';
  onBack?: (() => void) | null;
  chatTitle?: string;
  chatSubtitle?: string;
  onOpenSettings?: () => void;
  onOpenMemory?: () => void;
  onOpenComputer?: () => void;
  computerDisabled?: boolean;
  onOpenTerminal?: () => void;
  terminalDisabled?: boolean;
  onExpand?: () => void;
  showDeveloperControls: boolean;
  readActionsAutoApproved?: boolean;
  onToggleReadActionsAutoApprove?: () => void;
  onOpenPermissionsDialog?: () => void;
  onOpenIntelligenceDialog?: () => void;
  onReportIssue?: () => void;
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
  variant = 'default',
  onBack,
  chatTitle,
  chatSubtitle,
  onOpenSettings,
  onOpenMemory,
  onOpenComputer,
  computerDisabled = false,
  onOpenTerminal,
  terminalDisabled = false,
  onExpand,
  showDeveloperControls,
  readActionsAutoApproved = false,
  onToggleReadActionsAutoApprove,
  onOpenPermissionsDialog,
  onOpenIntelligenceDialog,
  onReportIssue,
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
  const subtitleText =
    normalizedChatSubtitle ||
    normalizedChatTitle ||
    agent?.shortDescription ||
    agent?.description ||
    t('chatHeader.interactiveSession');
  const useCompactSizing = isPublicChat || isWindowed;
  const showDocsButton = !isPublicChat && typeof onDocsClick === 'function';
  const showPublishButton = !isPublicChat;
  const publishDisabled = publishLoading || !allowSessionActions;
  const showAutopilotToggle = typeof onAutopilotToggle === 'function';
  const iconSize = useCompactSizing ? 'h-9 w-9' : 'h-12 w-12';
  const iconInnerSize = useCompactSizing ? 'h-4 w-4' : 'h-5 w-5';
  const iconRounding = 'rounded-xl';
  const headerPadding = useCompactSizing ? 'px-3 py-2' : 'px-6 py-4';
  const textSize = useCompactSizing ? 'text-sm' : 'text-xl';
  const stackSpacing = useCompactSizing ? 'space-y-0' : 'space-y-1';
  const showBackButton = isPublicChat && typeof onBack === 'function';
  const headerContentGap = useCompactSizing ? (showBackButton ? 'gap-2' : 'gap-3') : 'gap-3';

  const headerHeightClass = isPublicChat || isWindowed ? 'flex items-center' : '';
  // Add safe area padding for phone island/notch on public chat
  const safeAreaClass = isPublicChat
    ? 'pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)]'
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
                className={`flex-shrink-0 inline-flex items-center justify-center rounded-lg bg-slate-700/50 p-1.5 text-slate-300 transition hover:bg-slate-600/70 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 ${
                  computerDisabled ? 'cursor-not-allowed opacity-50 hover:bg-slate-700/50' : ''
                }`}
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
  'publishLoading' | 'onPublish' | 'onDocsClick' | 'onOpenSettings' | 'showDeveloperControls'
> & {
  loadPublishAgent: () => Promise<ApiAgent | null>;
  docsBaseUrl?: string | null;
  sessionId?: string | null;
  /** External handler for opening settings - allows opening before session exists */
  onOpenSettings?: () => void;
  /** External handler for starting an issue-report chat with Lucas */
  onReportIssue?: () => void;
};

export function DesktopChatHeader({
  agent,
  agentId,
  allowSessionActions,
  metadataTooltip,
  variant = 'default',
  onBack,
  chatTitle,
  chatSubtitle,
  onExpand,
  onAgentClick,
  loadPublishAgent,
  docsBaseUrl,
  sessionId,
  onOpenSettings: externalOpenSettings,
  onReportIssue,
  onOpenComputer,
  computerDisabled,
  onOpenTerminal,
  terminalDisabled,
  autopilotEnabled,
  onAutopilotToggle,
}: DesktopChatHeaderProps) {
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

  // Use external handler if provided (allows opening before session exists)
  // Otherwise fall back to internal handler that requires a real session
  const internalOpenSettings = useCallback(() => {
    if (!sessionId) return;
    if (!allowSessionActions) return;
    openSettings(sessionId);
  }, [allowSessionActions, openSettings, sessionId]);

  const handleOpenSettings = externalOpenSettings ?? internalOpenSettings;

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
        onDocsClick={docsBaseUrl ? () => setDocsDialogOpen(true) : undefined}
        onAgentClick={onAgentClick}
        autopilotEnabled={autopilotEnabled}
        onAutopilotToggle={onAutopilotToggle}
        metadataTooltip={metadataTooltip}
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
        onOpenTerminal={onOpenTerminal}
        terminalDisabled={terminalDisabled}
        onExpand={onExpand}
        showDeveloperControls={developerModeEnabled}
        readActionsAutoApproved={readActionsAutoApproved}
        onToggleReadActionsAutoApprove={handleToggleReadApprovals}
        onOpenPermissionsDialog={() => setActiveAgentDialog('security')}
        onOpenIntelligenceDialog={() => setActiveAgentDialog('intelligence')}
        onReportIssue={onReportIssue}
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
