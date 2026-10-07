/* eslint-disable max-lines */
import {
  type MouseEvent as ReactMouseEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { SessionConversation, ToolApprovalMode, ToolExecutionRecord } from '@aglit-ai/types';
import { normalizeProviderInput, providerDisplayLabel } from '@aglit-ai/types';
import {
  Bot,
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
import { getRemoteRuntime } from '../../../config/remote-runtime';
import { useTypedTranslation } from '../../../i18n';
import { type Agent as LocalAgent, useAgentStore } from '../../../stores/agentStore';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { findManagedAgentByIdentity } from '../../../utils/aglitWorkspace';
import type { PersistedTaskPresentationMetadata } from '../../../utils/persistedTaskTitle';
import { AnchoredLauncherMenu, LauncherMenuItem } from '../../AnchoredLauncherMenu';
import {
  type HomeAgentSettingsDialogKey,
  HomeAgentSettingsDialogs,
} from '../../home/HomeAgentSettingsDialogs';
import { stripPastedTags } from '../PastedContentInput';
import { ChatHeaderStar } from '../shared/ChatHeaderStar';
import { HoverScrollTitle } from '../shared/HoverScrollTitle';
import { TaskHeaderIcon } from '../shared/TaskHeaderIcon';
import { ProjectHeaderIcon } from '../shared/ProjectHeaderIcon';
import { AgentMemoryDialog } from './AgentMemoryDialog';
import { useChatSettingsStore } from './chatSettingsStore';
import type { ChatAgentSummary } from './types';

type DesktopChatHeaderBarProps = {
  agent: ChatAgentSummary | null;
  resolvedAgentName?: string | null;
  allowSessionActions: boolean;
  onAgentClick?: () => void;
  logoHref?: string | null;
  onLogoClick?: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
  autopilotEnabled?: boolean;
  metadataTooltip?: string | null;
  currentSession?: SessionConversation | null;
  initialSession?: SessionConversation | null;
  variant?: 'default' | 'publicChat' | 'windowed';
  onBack?: (() => void) | null;
  chatTitle?: string;
  headerStar?: React.ReactNode;
  project?: PersistedTaskPresentationMetadata['project'];
  taskIcon?: PersistedTaskPresentationMetadata['icon'];
  onOpenProject?: () => void;
  projectPending?: boolean;
  chatSubtitle?: string;
  suppressSubtitleFallback?: boolean;
  onOpenSettings?: () => void;
  onOpenMemory?: () => void;
  onOpenComputer?: () => void;
  computerDisabled?: boolean;
  computerActive?: boolean;
  onOpenTerminal?: () => void;
  terminalActive?: boolean;
  terminalDisabled?: boolean;
  onExpand?: () => void;
  showDeveloperControls: boolean;
  toolApprovalMode?: ToolApprovalMode;
  onApprovalModeChange?: (mode: 'read_only' | 'intelligent' | 'approve-all') => void;
  stickyChatWindowEnabled?: boolean;
  onToggleStickyChatWindow?: () => void;
  stickyChatWindowToggleDisabled?: boolean;
  onOpenPermissionsDialog?: () => void;
  onOpenAgentSettingsDialog?: () => void;
  onReportIssue?: () => void;
  onCloseWindow?: () => void;
  suppressBorder?: boolean;
  compactMobilePublicHeader?: boolean;
};

const DesktopChatHeaderBar = memo(function DesktopChatHeaderBar({
  agent,
  resolvedAgentName = null,
  allowSessionActions,
  onAgentClick,
  logoHref = null,
  onLogoClick,
  autopilotEnabled = false,
  metadataTooltip = null,
  currentSession = null,
  initialSession = null,
  variant = 'default',
  onBack,
  chatTitle,
  headerStar,
  project,
  taskIcon,
  onOpenProject,
  projectPending = false,
  chatSubtitle,
  suppressSubtitleFallback = false,
  onOpenSettings,
  onOpenMemory,
  onOpenComputer,
  computerDisabled = false,
  computerActive = false,
  onOpenTerminal,
  terminalActive = false,
  terminalDisabled = false,
  onExpand,
  showDeveloperControls,
  toolApprovalMode = 'intelligent',
  onApprovalModeChange,
  stickyChatWindowEnabled = false,
  onToggleStickyChatWindow,
  stickyChatWindowToggleDisabled = false,
  onOpenPermissionsDialog,
  onOpenAgentSettingsDialog,
  onReportIssue,
  onCloseWindow,
  suppressBorder = false,
  compactMobilePublicHeader = false,
}: DesktopChatHeaderBarProps) {
  const { t } = useTypedTranslation();
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const avatarSrc = agent?.picture || null;
  const agentDisplayName =
    resolvedAgentName?.trim() || agent?.name?.trim() || agent?.id || 'Assistant';
  const showSettingsButton = showDeveloperControls && typeof onOpenSettings === 'function';
  const showMemoryButton = typeof onOpenMemory === 'function';
  const settingsLabel = t('chatHeader.agentConfigSettings');

  const isPublicChat = variant === 'publicChat';
  const isWindowed = variant === 'windowed';
  const normalizedChatSubtitle = typeof chatSubtitle === 'string' ? chatSubtitle.trim() : '';
  const normalizedChatTitle = typeof chatTitle === 'string' ? chatTitle.trim() : '';
  const normalizedTaskId =
    (typeof currentSession?.taskId === 'string' && currentSession.taskId.trim()) ||
    (typeof initialSession?.taskId === 'string' && initialSession.taskId.trim()) ||
    '';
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
  const subtitleText = suppressSubtitleFallback
    ? normalizedChatSubtitle || normalizedChatTitle
    : normalizedChatSubtitle ||
      normalizedChatTitle ||
      firstActualUserMessage ||
      agentDescriptionFallback ||
      t('chatHeader.interactiveSession');
  const headerMetadataTitle = [subtitleText, normalizedTaskId].filter(Boolean).join(' · ');
  const useCompactSizing = isWindowed;
  const iconSize = useCompactSizing ? 'h-9 w-9' : 'h-10 w-10';
  const iconRounding = 'rounded-xl';
  const headerPadding = compactMobilePublicHeader
    ? 'px-1.5 py-1'
    : isWindowed
      ? 'px-3 py-2'
      : 'px-4 py-2.5';
  const textSize = useCompactSizing ? 'text-sm' : 'text-lg';
  const stackSpacing = 'space-y-0';
  const showBackButton = isPublicChat && typeof onBack === 'function';
  const headerContentGap = compactMobilePublicHeader
    ? 'gap-1'
    : useCompactSizing
      ? showBackButton
        ? 'gap-2'
        : 'gap-3'
      : showBackButton
        ? 'gap-2'
        : 'gap-2.5';

  const headerHeightClass = isPublicChat || isWindowed ? 'flex items-center' : '';
  // Add safe area padding for phone island/notch on public chat
  const safeAreaClass = isPublicChat
    ? compactMobilePublicHeader
      ? 'pt-[calc(env(safe-area-inset-top)+0.75rem)] pl-[max(env(safe-area-inset-left),0.5rem)] pr-[max(env(safe-area-inset-right),0.5rem)]'
      : 'pt-[max(env(safe-area-inset-top),0.75rem)] pl-[max(env(safe-area-inset-left),1.25rem)] pr-[max(env(safe-area-inset-right),1.25rem)]'
    : '';
  const headerBackgroundClass = 'chat-dialog-header-theme';
  const shouldEnableDrag = !isPublicChat;
  const dragStyle = shouldEnableDrag
    ? ({ WebkitAppRegion: 'drag' } as React.CSSProperties)
    : undefined;
  const noDrag = shouldEnableDrag
    ? ({ WebkitAppRegion: 'no-drag' } as React.CSSProperties)
    : undefined;
  const showAgentMenu =
    typeof onToggleStickyChatWindow === 'function' ||
    typeof onApprovalModeChange === 'function' ||
    typeof onOpenPermissionsDialog === 'function' ||
    typeof onOpenAgentSettingsDialog === 'function' ||
    typeof onReportIssue === 'function';
  const whiteForegroundStyle = useMemo(
    () =>
      ({
        ...noDrag,
        color: '#ffffff',
      }) satisfies React.CSSProperties,
    [noDrag]
  );
  const approvalModeValue =
    autopilotEnabled || toolApprovalMode === 'none'
      ? 'approve-all'
      : toolApprovalMode === 'read_only'
        ? 'read_only'
        : 'intelligent';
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

  const beginManualWindowDrag = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (!isWindowed || event.button !== 0) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          'button, a, input, textarea, select, [role="button"], [data-no-window-drag="true"], .no-drag'
        )
      ) {
        return;
      }
      const overlayApi = (
        window as Window & {
          avatarOverlayAPI?: {
            beginWindowDrag?: (screenX: number, screenY: number) => Promise<{ success?: boolean }>;
            updateWindowDrag?: (screenX: number, screenY: number) => Promise<{ success?: boolean }>;
            endWindowDrag?: () => Promise<{ success?: boolean }>;
          };
        }
      ).avatarOverlayAPI;
      if (
        !overlayApi?.beginWindowDrag ||
        !overlayApi.updateWindowDrag ||
        !overlayApi.endWindowDrag
      ) {
        return;
      }

      dragCleanupRef.current?.();
      event.preventDefault();

      void overlayApi.beginWindowDrag(event.screenX, event.screenY);

      const handleMouseMove = (moveEvent: MouseEvent) => {
        void overlayApi.updateWindowDrag?.(moveEvent.screenX, moveEvent.screenY);
      };
      const handleMouseUp = () => {
        dragCleanupRef.current?.();
        dragCleanupRef.current = null;
        void overlayApi.endWindowDrag?.();
      };

      const cleanup = () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp, { once: true });
    },
    [isWindowed]
  );

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  return (
    <header
      className={`relative flex-none ${suppressBorder ? 'border-b-0' : 'border-b'} ${headerBackgroundClass} transition-all duration-300 ${headerPadding} ${headerHeightClass} ${safeAreaClass}`.trim()}
      data-chat-dialog-header="true"
      style={dragStyle}
      onMouseDown={beginManualWindowDrag}
    >
      {isWindowed ? (
        <div
          className="absolute inset-x-0 top-0 h-6 cursor-grab active:cursor-grabbing"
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
              className={`${compactMobilePublicHeader ? 'h-8 w-7' : 'h-10 w-10'} inline-flex flex-shrink-0 items-center justify-center text-3xl leading-none text-white drop-shadow-[0_1px_2px_rgba(2,6,23,0.72)] transition hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80`}
              aria-label={t('chatHeader.goBack')}
              style={noDrag}
            >
              ‹
            </button>
          ) : null}
          {avatarSrc ? (
            logoHref ? (
              <a
                href={logoHref}
                onClick={onLogoClick}
                className="inline-flex flex-shrink-0"
                aria-label="New chat"
                title="New chat"
                style={noDrag}
              >
                <img
                  src={avatarSrc}
                  alt={agentDisplayName}
                  className={`border object-cover shadow-[0_0_35px_rgb(var(--aglit-theme-primary-rgb,56_189_248)/0.25)] transition-all duration-300 ${iconSize} ${iconRounding}`}
                  style={{ borderColor: 'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.26)' }}
                />
              </a>
            ) : (
              <img
                src={avatarSrc}
                alt={agentDisplayName}
                className={`flex-shrink-0 border object-cover shadow-[0_0_35px_rgb(var(--aglit-theme-primary-rgb,56_189_248)/0.25)] transition-all duration-300 ${iconSize} ${iconRounding}`}
                style={{ borderColor: 'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.26)' }}
              />
            )
          ) : null}
          <div className={`min-w-0 flex-1 ${stackSpacing}`} style={dragStyle}>
            <>
              <div className="flex items-center gap-2 min-w-0">
                {onAgentClick ? (
                  <button
                    type="button"
                    onClick={onAgentClick}
                    className={`text-left font-semibold text-slate-100 hover:text-white focus:outline-none transition-all duration-300 ${textSize} truncate`}
                    title={resolvedMetadataTooltip ?? agentDisplayName}
                    style={dragStyle}
                  >
                    {agentDisplayName}
                  </button>
                ) : (
                  <span
                    className={`text-left font-semibold text-slate-100 transition-all duration-300 ${textSize} truncate`}
                    title={resolvedMetadataTooltip ?? agentDisplayName}
                    style={dragStyle}
                  >
                    {agentDisplayName}
                  </span>
                )}
                {onExpand ? (
                  <button
                    type="button"
                    onClick={onExpand}
                    className="aglit-accent-icon-button flex-shrink-0 inline-flex items-center justify-center rounded-full p-1.5"
                    title={t('chatHeader.popOutToOverlay')}
                    aria-label={t('chatHeader.popOutToOverlay')}
                    style={noDrag}
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              <div
                className={`flex min-w-0 items-center gap-1.5 leading-tight ${useCompactSizing ? 'text-xs text-slate-400/80' : 'text-xs text-slate-400'}`}
                title={headerMetadataTitle || undefined}
              >
                {project?.isSelf ? <ProjectHeaderIcon project={project} /> : taskIcon ? <TaskHeaderIcon icon={taskIcon} /> : null}
                {isWindowed ? <HoverScrollTitle className="flex-1">{subtitleText}</HoverScrollTitle> : <span className="min-w-0 truncate">{subtitleText}</span>}
                {headerStar}
                {normalizedTaskId ? (
                  <>
                    {project && !project.isSelf ? (
                      <ProjectHeaderIcon
                        project={project}
                        onOpen={onOpenProject}
                        pending={projectPending}
                      />
                    ) : null}
                    <span className="shrink-0 rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-slate-300">
                      {normalizedTaskId}
                    </span>
                  </>
                ) : null}
              </div>
            </>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Memory button */}
          {showMemoryButton ? (
            <button
              type="button"
              onClick={onOpenMemory}
              className="aglit-accent-icon-button flex-shrink-0 inline-flex items-center justify-center rounded-full p-1.5"
              title={settingsLabel}
              aria-label={settingsLabel}
              style={noDrag}
            >
              <Bot className="h-3.5 w-3.5" />
            </button>
          ) : null}
          {showSettingsButton ? (
            <button
              type="button"
              onClick={onOpenSettings}
              className="aglit-accent-icon-button flex-shrink-0 inline-flex items-center justify-center rounded-full p-1.5"
              title={settingsLabel}
              aria-label={settingsLabel}
              style={noDrag}
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          ) : null}
          {showAgentMenu ? (
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setMenuOpen(open => !open)}
              className="aglit-accent-icon-button flex-shrink-0 inline-flex items-center justify-center rounded-full p-1.5"
              title="Open agent menu"
              aria-label="Open agent menu"
              style={whiteForegroundStyle}
            >
              <MoreHorizontal className="h-3.5 w-3.5 text-white" />
            </button>
          ) : null}
          {onOpenComputer ? (
            <button
              type="button"
              onClick={onOpenComputer}
              disabled={computerDisabled}
              aria-pressed={computerActive}
              className={`flex-shrink-0 inline-flex items-center justify-center rounded-full border p-1.5 transition focus-visible:outline-none ${
                computerActive && !computerDisabled
                  ? 'aglit-accent-icon-button aglit-accent-icon-button-active'
                  : 'aglit-accent-icon-button'
              } ${computerDisabled ? 'cursor-not-allowed opacity-50 hover:text-slate-300' : ''}`}
              title={t('chatHeader.openComputer')}
              aria-label={t('chatHeader.openComputer')}
              style={noDrag}
            >
              <Monitor className="h-3.5 w-3.5 text-white" />
            </button>
          ) : null}
          {onOpenTerminal ? (
            <button
              type="button"
              onClick={onOpenTerminal}
              disabled={terminalDisabled}
              aria-pressed={terminalActive}
              className={`flex-shrink-0 inline-flex items-center justify-center rounded-full border p-1.5 transition focus-visible:outline-none ${
                terminalActive && !terminalDisabled
                  ? 'aglit-accent-icon-button aglit-accent-icon-button-active'
                  : 'aglit-accent-icon-button'
              } ${terminalDisabled ? 'cursor-not-allowed opacity-50 hover:text-slate-300' : ''}`}
              title={t('chatHeader.openTerminal')}
              aria-label={t('chatHeader.openTerminal')}
              style={noDrag}
            >
              <Terminal className="h-3.5 w-3.5 text-white" />
            </button>
          ) : null}
          {isWindowed && typeof onCloseWindow === 'function' ? (
            <button
              type="button"
              onClick={onCloseWindow}
              className="chat-dialog-action-theme flex-shrink-0 inline-flex items-center justify-center rounded-full p-1.5 text-slate-300 hover:border-red-400/40 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60"
              title={t('chat.overlay.closeWindow')}
              aria-label={t('chat.overlay.closeWindow')}
              style={noDrag}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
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
              {typeof onOpenAgentSettingsDialog === 'function' ? (
                <LauncherMenuItem
                  icon={<Bot className="h-[11px] w-[11px]" />}
                  label={settingsLabel}
                  subtitle="System prompt, memory, equipment, access"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenAgentSettingsDialog();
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
            {typeof onToggleStickyChatWindow === 'function' ||
            typeof onApprovalModeChange === 'function' ? (
              <div
                className="mt-1 px-3 py-2"
                style={{
                  borderTop: '1px solid rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.14)',
                }}
              >
                <div className="space-y-2">
                  {typeof onToggleStickyChatWindow === 'function' ? (
                    <div className="chat-dialog-card-theme flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2">
                      <div className="min-w-0">
                        <div className="truncate text-[10px] font-medium text-slate-200">
                          Sticky
                        </div>
                        <div className="truncate text-[9px] text-slate-500">Sticky chat window</div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={stickyChatWindowEnabled}
                        aria-label="Toggle sticky chat window"
                        onClick={onToggleStickyChatWindow}
                        disabled={stickyChatWindowToggleDisabled}
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition ${
                          stickyChatWindowEnabled
                            ? 'border-cyan-300/60 bg-cyan-400/30'
                            : 'chat-dialog-chip-theme'
                        } ${stickyChatWindowToggleDisabled ? 'cursor-not-allowed opacity-45' : ''}`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                            stickyChatWindowEnabled ? 'translate-x-4' : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                    </div>
                  ) : null}
                  {typeof onApprovalModeChange === 'function' ? (
                    <div className="chat-dialog-card-theme flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2">
                      <div className="min-w-0">
                        <div className="truncate text-[10px] font-medium text-slate-200">
                          Approvals
                        </div>
                        <div className="truncate text-[9px] text-slate-500">
                          Auto approve low risk actions
                        </div>
                      </div>
                      <select
                        aria-label="Approval mode"
                        value={approvalModeValue}
                        onChange={event =>
                          onApprovalModeChange(
                            event.target.value as 'read_only' | 'intelligent' | 'approve-all'
                          )
                        }
                        disabled={!allowSessionActions}
                        className="min-w-[118px] rounded-md border border-cyan-300/20 bg-slate-950/80 px-2 py-1 text-[10px] font-medium text-slate-100 outline-none transition focus:border-cyan-300/50 focus:ring-2 focus:ring-cyan-300/20 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <option value="read_only" className="bg-slate-950 text-slate-100">
                          Read only
                        </option>
                        <option value="intelligent" className="bg-slate-950 text-slate-100">
                          Intelligent
                        </option>
                        <option value="approve-all" className="bg-slate-950 text-slate-100">
                          Autopilot
                        </option>
                      </select>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </AnchoredLauncherMenu>
      ) : null}
    </header>
  );
});

type DesktopChatHeaderProps = Omit<DesktopChatHeaderBarProps, 'showDeveloperControls'> & {
  agentId: string;
  sessionId?: string | null;
  workspaceId?: string | null;
  deviceId?: string | null;
  isVoiceMode?: boolean;
  onAutopilotToggle?: (enabled: boolean) => void;
  /** External handler for opening settings - allows opening before session exists */
  onOpenSettings?: () => void;
  /** External handler for starting an issue-report chat with Lucas */
  onReportIssue?: () => void;
  /** Optional close action shown for windowed chat headers */
  onCloseWindow?: () => void;
  compactMobilePublicHeader?: boolean;
};

export function DesktopChatHeader({
  agent,
  agentId,
  resolvedAgentName = null,
  allowSessionActions,
  metadataTooltip,
  currentSession,
  initialSession,
  variant = 'default',
  onBack,
  logoHref,
  onLogoClick,
  chatTitle,
  project,
  taskIcon,
  onOpenProject,
  projectPending,
  chatSubtitle,
  suppressSubtitleFallback,
  onExpand,
  onAgentClick,
  sessionId,
  workspaceId,
  deviceId,
  isVoiceMode = false,
  onOpenSettings: externalOpenSettings,
  onReportIssue,
  onCloseWindow,
  suppressBorder = false,
  compactMobilePublicHeader = false,
  onOpenComputer,
  computerDisabled,
  computerActive,
  onOpenTerminal,
  terminalActive,
  terminalDisabled,
  autopilotEnabled,
  onAutopilotToggle,
}: DesktopChatHeaderProps) {
  const [memoryDialogOpen, setMemoryDialogOpen] = useState(false);
  const [activeAgentDialog, setActiveAgentDialog] = useState<HomeAgentSettingsDialogKey>(null);
  const [stickyChatWindowEnabled, setStickyChatWindowEnabled] = useState(false);
  const [stickyChatWindowLoading, setStickyChatWindowLoading] = useState(false);

  const openSettings = useChatSettingsStore(state => state.openSettings);
  const developerModeEnabled = useProviderSettingsStore(state => state.developerModeEnabled);
  const providerSettingsInitialized = useProviderSettingsStore(state => state.isInitialized);
  const refreshProviderSettings = useProviderSettingsStore(state => state.refresh);
  const toolApprovalMode = useProviderSettingsStore(state => state.toolApprovalMode);
  const setToolApprovalMode = useProviderSettingsStore(state => state.setToolApprovalMode);
  const storedAgent = useAgentStore(
    state =>
      state.agents.find(candidate => candidate.id === agentId) ??
      findManagedAgentByIdentity(state.agents, agentId)
  );
  const agentForDialogs: LocalAgent =
    storedAgent ??
    ({
      id: agentId,
      name: resolvedAgentName?.trim() || 'Assistant',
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

    const isRemoteScoped = getRemoteRuntime().enabled;

    if (!isRemoteScoped) {
      return;
    }

    void refreshProviderSettings().catch(error => {
      console.warn('[DesktopChatHeader] Failed to refresh provider settings:', error);
    });
  }, [providerSettingsInitialized, refreshProviderSettings]);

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
  const handleApprovalModeChange = useCallback(
    (mode: 'read_only' | 'intelligent' | 'approve-all') => {
      analyticsService.trackEvent('chat_header_approval_mode_changed', {
        chat_surface:
          variant === 'publicChat'
            ? 'remote_chat'
            : variant === 'windowed'
              ? 'desktop_windowed'
              : 'desktop',
        chat_mode: isVoiceMode ? 'voice' : 'text',
        agent_id: agentId || undefined,
        session_id: sessionId || undefined,
        approval_mode: mode,
      });
      if (mode === 'approve-all') {
        onAutopilotToggle?.(true);
        return;
      }
      onAutopilotToggle?.(false);
      void setToolApprovalMode(mode);
    },
    [agentId, isVoiceMode, onAutopilotToggle, sessionId, setToolApprovalMode, variant]
  );
  const supportsStickyChatWindow =
    variant === 'windowed' &&
    typeof window !== 'undefined' &&
    typeof (
      window as Window & {
        electronAPI?: { invoke?: (channel: string, data?: any) => Promise<any> };
      }
    ).electronAPI?.invoke === 'function';

  useEffect(() => {
    if (!supportsStickyChatWindow) {
      return;
    }
    let cancelled = false;
    setStickyChatWindowLoading(true);
    void (
      window as Window & {
        electronAPI?: { invoke?: (channel: string, data?: any) => Promise<any> };
      }
    ).electronAPI
      ?.invoke?.('session-overlay:get-sticky-chat-window')
      .then(result => {
        if (cancelled) {
          return;
        }
        if (result && typeof result.enabled === 'boolean') {
          setStickyChatWindowEnabled(result.enabled);
        }
      })
      .catch(error => {
        if (!cancelled) {
          console.warn('[DesktopChatHeader] Failed to read sticky chat window state:', error);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setStickyChatWindowLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [supportsStickyChatWindow]);

  const handleToggleStickyChatWindow = useCallback(() => {
    if (!supportsStickyChatWindow || stickyChatWindowLoading) {
      return;
    }
    const nextEnabled = !stickyChatWindowEnabled;
    setStickyChatWindowLoading(true);
    void (
      window as Window & {
        electronAPI?: { invoke?: (channel: string, data?: any) => Promise<any> };
      }
    ).electronAPI
      ?.invoke?.('session-overlay:set-sticky-chat-window', { enabled: nextEnabled })
      .then(result => {
        if (result && typeof result.enabled === 'boolean') {
          setStickyChatWindowEnabled(result.enabled);
          return;
        }
        setStickyChatWindowEnabled(nextEnabled);
      })
      .catch(error => {
        console.warn('[DesktopChatHeader] Failed to update sticky chat window state:', error);
      })
      .finally(() => {
        setStickyChatWindowLoading(false);
      });
  }, [stickyChatWindowEnabled, stickyChatWindowLoading, supportsStickyChatWindow]);

  const showLiveStreamControlsInHeader = Boolean(onOpenComputer || onOpenTerminal);

  return (
    <>
      <DesktopChatHeaderBar
        headerStar={variant === 'windowed' ? <ChatHeaderStar title={chatTitle || 'chat'}
          workspaceId={workspaceId} deviceId={deviceId} agentId={agentId} sessionId={sessionId}
          defaultStarred={(currentSession?.sessionContext ?? initialSession?.sessionContext)?.defaultStarred === true} /> : undefined}
        agent={agent}
        resolvedAgentName={resolvedAgentName ?? agent?.name ?? agentId}
        allowSessionActions={allowSessionActions}
        onAgentClick={onAgentClick}
        logoHref={logoHref}
        onLogoClick={onLogoClick}
        autopilotEnabled={autopilotEnabled}
        metadataTooltip={metadataTooltip}
        currentSession={currentSession}
        initialSession={initialSession}
        variant={variant}
        onBack={onBack ?? undefined}
        chatTitle={chatTitle}
        project={project}
        taskIcon={taskIcon}
        onOpenProject={onOpenProject}
        projectPending={projectPending}
        chatSubtitle={chatSubtitle}
        suppressSubtitleFallback={suppressSubtitleFallback}
        onOpenSettings={
          externalOpenSettings ?? (allowSessionActions ? handleOpenSettings : undefined)
        }
        onOpenMemory={handleOpenMemory}
        onOpenComputer={showLiveStreamControlsInHeader ? onOpenComputer : undefined}
        computerDisabled={showLiveStreamControlsInHeader ? computerDisabled : true}
        computerActive={showLiveStreamControlsInHeader ? computerActive : false}
        onOpenTerminal={showLiveStreamControlsInHeader ? onOpenTerminal : undefined}
        terminalActive={showLiveStreamControlsInHeader ? terminalActive : false}
        terminalDisabled={showLiveStreamControlsInHeader ? terminalDisabled : true}
        onExpand={onExpand}
        showDeveloperControls={developerModeEnabled}
        toolApprovalMode={toolApprovalMode}
        onApprovalModeChange={handleApprovalModeChange}
        stickyChatWindowEnabled={stickyChatWindowEnabled}
        onToggleStickyChatWindow={
          supportsStickyChatWindow ? handleToggleStickyChatWindow : undefined
        }
        stickyChatWindowToggleDisabled={stickyChatWindowLoading}
        onOpenPermissionsDialog={() => setActiveAgentDialog('security')}
        onOpenAgentSettingsDialog={handleOpenMemory}
        onReportIssue={onReportIssue}
        onCloseWindow={handleCloseWindow}
        suppressBorder={suppressBorder}
        compactMobilePublicHeader={compactMobilePublicHeader}
      />

      <AgentMemoryDialog
        isOpen={memoryDialogOpen}
        onClose={() => setMemoryDialogOpen(false)}
        agentId={agentId}
        agentName={resolvedAgentName?.trim() || 'Assistant'}
        initialAgentConfig={agentForDialogs}
      />

      <HomeAgentSettingsDialogs
        agent={agentForDialogs}
        activeDialog={activeAgentDialog}
        onClose={() => setActiveAgentDialog(null)}
      />
    </>
  );
}
