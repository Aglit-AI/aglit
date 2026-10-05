import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef } from 'react';

import {
  type LiveStream,
  ProviderModelSettings,
  normalizeProviderInput,
  providerDisplayLabel,
} from '@aglit-ai/types';
import { Download, ShieldCheck, Trash2, Users, X } from 'lucide-react';

import analyticsService from '../../../analytics';
import { useChatSettingsIdentity } from '../../../hooks/useChatSettingsIdentity';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { buildSessionExportData, downloadJson } from '../../../utils/downloadUtils';
import { Dialog } from '../../Dialog';
import { GlassSelectMenu } from '../../shared/GlassSelectMenu';
import { SecureImage } from '../../shared/SecureMedia';
import { ProjectSettingsTasksTab } from '../ProjectSettingsTasksTab';
import { CollapsedStreamPreview } from '../live-stream/CollapsedStreamPreview';
import type { ToolSummaryItem } from '../shared/ToolSummaryRow';
import { ToolSummaryList } from '../shared/ToolSummaryRow';
import { SessionAudioTab } from './SessionAudioTab';
import type { SessionConfigSummary } from './SessionDetailsTab';
import { SessionDetailsTab } from './SessionDetailsTab';
import { SessionModelsTab } from './SessionModelsTab';
import { SessionNameTab } from './SessionNameTab';
import type { ProfileSecurityData, SessionProfilesSummary } from './SessionSecurityTab';
import { SessionSecurityTab } from './SessionSecurityTab';

// Re-export types for backwards compatibility
export type { SessionConfigSummary, ProfileSecurityData, SessionProfilesSummary };

export type ChatSessionSettingsTab =
  | 'name'
  | 'tasks'
  | 'participants'
  | 'approval'
  | 'audit'
  | 'details'
  | 'models'
  | 'audio'
  | 'session'
  | 'tools'
  | 'profiles';
/** @deprecated Use ChatSessionSettingsTab instead */
export type ChatConfigSection = 'session' | 'tools' | 'profiles';
export type RecordingLikeState =
  | 'idle'
  | 'recording'
  | 'connecting'
  | 'processing'
  | 'starting'
  | 'error';

export interface VoiceControls {
  isVoiceMode: boolean;
  isMicMuted: boolean;
  recordingState: RecordingLikeState;
  micAudioLevel: number;
  isWakeWordListening?: boolean;
  isApprovalListening?: boolean;
  selectedAudioDeviceId?: string;
  onSelectDevice: (deviceId: string) => void;
  onToggleMic: () => void;
  ttsVolume: number;
  onTtsVolumeChange: (value: number) => void;
  selectedAudioOutputDeviceId?: string;
  onSelectAudioOutputDevice?: (deviceId: string) => void;
}

interface ChatSessionSettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  activeTab: ChatSessionSettingsTab;
  onTabChange: (tab: ChatSessionSettingsTab) => void;
  sessionId?: string | null;
  sessionConfigSummary: SessionConfigSummary;
  /** @deprecated No longer used - tabs are flattened */
  configSection?: ChatConfigSection;
  /** @deprecated No longer used - tabs are flattened */
  onConfigSectionChange?: (section: ChatConfigSection) => void;
  toolSummary: ToolSummaryItem[];
  sessionProfiles: SessionProfilesSummary;
  autoApproveTools: boolean;
  onAutoApproveChange: (value: boolean) => void;
  allowAgentViewUserActions: boolean;
  onAgentViewUserActionsChange: (value: boolean) => void;
  /** Show hidden/thought messages for debugging */
  showHiddenMessages: boolean;
  onShowHiddenMessagesChange: (value: boolean) => void;
  onCloseResources?: () => void;
  closeResourcesLoading?: boolean;
  /**
   * If true, closing the dialog (via X button, backdrop, or escape) will also
   * trigger onCloseResources to clean up session resources.
   * Defaults to false.
   */
  closeResourcesOnDialogClose?: boolean;
  /** Current chat title for inline editing */
  chatTitle?: string;
  /** Callback to save the new chat title */
  onSaveChatTitle?: (title: string) => Promise<void>;
  /** Whether the rename operation is in progress */
  renameSaving?: boolean;
  onDeleteChat?: () => void;
  deleteDisabled?: boolean;
  /** Callback to navigate to a browser profile page */
  onNavigateToBrowserProfile?: (profileId: string) => void;
  /** Callback to navigate to a terminal profile page */
  onNavigateToTerminalProfile?: (profileId: string) => void;
  /** Callback when a tool row is clicked */
  onToolClick?: (toolId: string) => void;
  sessionProviderSettings?: ProviderModelSettings | null;
  onProviderSettingsChange?: (settings: ProviderModelSettings) => Promise<void>;
  providerSettingsDisabled?: boolean;
  providerSettingsDisabledReason?: string;
  voiceControls?: VoiceControls;
  analyticsContext?: {
    chatSurface?: string;
    chatMode?: 'text' | 'voice';
    sessionId?: string | null;
    agentId?: string | null;
  };
  participants?: readonly ChatSettingsParticipant[];
  auditStreams?: readonly LiveStream[];
  onOpenAuditStream?: (stream: LiveStream) => void;
  workspaceId?: string | null;
  deviceId?: string | null;
}

export type ChatSettingsParticipant = {
  agentId: string;
  deviceId: string;
  sessionId: string;
  displayName: string;
  desktopLabel: string;
  thumbnailUri?: string | null;
  isActive?: boolean;
};

export const ChatSessionSettingsDialog = memo(function ChatSessionSettingsDialog({
  isOpen,
  onClose,
  activeTab,
  onTabChange,
  sessionId,
  sessionConfigSummary,
  toolSummary,
  sessionProfiles,
  autoApproveTools,
  onAutoApproveChange,
  onCloseResources,
  closeResourcesLoading = false,
  closeResourcesOnDialogClose = false,
  chatTitle,
  onSaveChatTitle,
  renameSaving = false,
  onDeleteChat,
  deleteDisabled = false,
  onNavigateToBrowserProfile: _onNavigateToBrowserProfile,
  onNavigateToTerminalProfile: _onNavigateToTerminalProfile,
  onToolClick,
  sessionProviderSettings,
  onProviderSettingsChange,
  providerSettingsDisabled = false,
  providerSettingsDisabledReason,
  voiceControls,
  analyticsContext,
  participants = [],
  auditStreams = [],
  onOpenAuditStream,
  workspaceId,
  deviceId,
}: ChatSessionSettingsDialogProps) {
  const { t } = useTypedTranslation();
  const identity = useChatSettingsIdentity({
    sessionId,
    agentId: analyticsContext?.agentId,
    deviceId,
    workspaceId,
  });
  // Suppress unused variable warnings - these may be used in future iterations
  void _onNavigateToBrowserProfile;
  void _onNavigateToTerminalProfile;

  const closeReasonRef = useRef<'header_close' | 'dialog_dismiss' | 'unknown'>('unknown');
  const previousIsOpenRef = useRef(isOpen);

  const trackSettingsEvent = useCallback(
    (eventName: string, params?: Record<string, unknown>) => {
      analyticsService.trackEvent(eventName, {
        chat_surface: analyticsContext?.chatSurface,
        chat_mode: analyticsContext?.chatMode,
        session_id: analyticsContext?.sessionId ?? sessionId ?? undefined,
        agent_id: analyticsContext?.agentId ?? undefined,
        active_tab: activeTab,
        ...params,
      });
    },
    [
      activeTab,
      analyticsContext?.agentId,
      analyticsContext?.chatMode,
      analyticsContext?.chatSurface,
      analyticsContext?.sessionId,
      sessionId,
    ]
  );

  useEffect(() => {
    const wasOpen = previousIsOpenRef.current;
    if (!wasOpen && isOpen) {
      closeReasonRef.current = 'unknown';
      trackSettingsEvent('chat_settings_dialog_opened');
    } else if (wasOpen && !isOpen) {
      trackSettingsEvent('chat_settings_dialog_closed', {
        close_reason: closeReasonRef.current,
      });
      closeReasonRef.current = 'unknown';
    }
    previousIsOpenRef.current = isOpen;
  }, [isOpen, trackSettingsEvent]);

  // Handle dialog close with optional resource cleanup
  const handleDialogClose = useCallback(
    (reason: 'header_close' | 'dialog_dismiss' = 'dialog_dismiss') => {
      closeReasonRef.current = reason;
      trackSettingsEvent('chat_settings_close_clicked', { close_reason: reason });
      // If closeResourcesOnDialogClose is enabled and we have a cleanup function,
      // call it before closing the dialog
      if (closeResourcesOnDialogClose && onCloseResources) {
        onCloseResources();
      }
      onClose();
    },
    [closeResourcesOnDialogClose, onCloseResources, onClose, trackSettingsEvent]
  );

  // Get session from store for export functionality
  const currentSession = useSessionConversationStore(
    state => (sessionId ? state.conversations[sessionId] : null) ?? null
  );

  // Derive provider label for export
  const providerLabel = (() => {
    const raw = currentSession?.sessionContext?.providerSettings?.chatProvider ?? null;
    if (!raw) return null;
    const normalized = typeof raw === 'string' ? normalizeProviderInput(raw) : raw;
    return providerDisplayLabel(normalized);
  })();

  // Check if we have export data available
  const hasExportData = currentSession !== null;

  // Handle download export
  const handleDownloadExport = useCallback(() => {
    if (!currentSession) return;
    const exportData = buildSessionExportData(currentSession, providerLabel);
    downloadJson(exportData, `session-${currentSession.id}.json`);
  }, [currentSession, providerLabel]);

  const handleDownloadExportClick = useCallback(() => {
    trackSettingsEvent('chat_settings_export_clicked');
    handleDownloadExport();
  }, [handleDownloadExport, trackSettingsEvent]);

  const handleDeleteChatClick = useCallback(() => {
    trackSettingsEvent('chat_settings_delete_clicked');
    onDeleteChat?.();
  }, [onDeleteChat, trackSettingsEvent]);

  const handleTabChange = useCallback(
    (tab: ChatSessionSettingsTab) => {
      trackSettingsEvent('chat_settings_tab_changed', {
        from_tab: activeTab,
        to_tab: tab,
      });
      onTabChange(tab);
    },
    [activeTab, onTabChange, trackSettingsEvent]
  );

  const handleToolClick = useCallback(
    (tool: ToolSummaryItem) => {
      trackSettingsEvent('chat_settings_tool_card_clicked', {
        tool_id: tool.name,
        tool_display_name: tool.displayName,
        tool_count: tool.count,
      });
      onToolClick?.(tool.name);
    },
    [onToolClick, trackSettingsEvent]
  );

  const handleToolExpandChange = useCallback(
    (tool: ToolSummaryItem, expanded: boolean) => {
      trackSettingsEvent('chat_settings_tool_card_toggled', {
        tool_id: tool.name,
        tool_display_name: tool.displayName,
        expanded: expanded ? 1 : 0,
      });
    },
    [trackSettingsEvent]
  );

  const handleToolPageChange = useCallback(
    (page: number, direction: 'next' | 'prev') => {
      trackSettingsEvent('chat_settings_tool_page_changed', {
        page_index: page,
        page_number: page + 1,
        direction,
        total_tools: toolSummary.length,
      });
    },
    [toolSummary.length, trackSettingsEvent]
  );

  const tabs: { id: ChatSessionSettingsTab; label: string }[] = [
    { id: 'name', label: 'Name' },
    { id: 'participants', label: 'Participants' },
    { id: 'approval', label: 'Approval method' },
    { id: 'audit', label: 'Audit' },
    { id: 'details', label: identity.label },
    ...(identity.kind === 'project' ? [{ id: 'tasks' as const, label: 'Tasks' }] : []),
    { id: 'models', label: 'Models' },
    { id: 'audio', label: t('common.sessionSettings.tabs.audio') },
    { id: 'tools', label: t('common.sessionSettings.tabs.tools') },
    { id: 'profiles', label: t('common.sessionSettings.tabs.security') },
  ];

  const toolApprovalMode = useProviderSettingsStore(state => state.toolApprovalMode);
  const setToolApprovalMode = useProviderSettingsStore(state => state.setToolApprovalMode);
  const approvalModeValue = autoApproveTools
    ? 'approve-all'
    : toolApprovalMode === 'all'
      ? 'manual'
      : toolApprovalMode;
  const approvalModeOptions = useMemo(
    () => [
      { value: 'intelligent', label: 'Smart selection' },
      { value: 'manual', label: t('common.sessionSettings.manual') },
      { value: 'read_only', label: t('common.sessionSettings.perToolConfig') },
      { value: 'approve-all', label: t('common.sessionSettings.approveAll') },
    ],
    [t]
  );
  const handleApprovalModeChange = useCallback(
    (value: string) => {
      trackSettingsEvent('chat_approval_mode_changed', { approval_mode: value });
      if (value === 'approve-all') {
        onAutoApproveChange(true);
        return;
      }
      onAutoApproveChange(false);
      if (value === 'manual') {
        void setToolApprovalMode('all');
      } else if (value === 'intelligent' || value === 'read_only') {
        void setToolApprovalMode(value);
      }
    },
    [onAutoApproveChange, setToolApprovalMode, trackSettingsEvent]
  );

  const displaySessionId = sessionId ?? t('common.sessionSettings.unavailable');

  const renderToolsTab = () => (
    <div className="space-y-2 text-xs sm:text-sm text-slate-200">
      <ToolSummaryList
        tools={toolSummary}
        filterInternal
        pageSize={3}
        onToolClick={handleToolClick}
        onToolExpandChange={handleToolExpandChange}
        onPageChange={handleToolPageChange}
      />
    </div>
  );

  const customHeader = (
    <div className="flex items-center justify-between px-3 sm:px-4 py-2 sm:py-2.5 bg-slate-800/60 border-b border-slate-700/40 flex-shrink-0">
      <h2 className="text-[11px] sm:text-xs font-semibold text-slate-200">
        {identity.settingsLabel}
      </h2>
      <div className="flex items-center gap-1">
        {hasExportData && (
          <button
            type="button"
            onClick={handleDownloadExportClick}
            className="p-1 rounded hover:bg-slate-700/50 text-slate-400 hover:text-slate-200 transition-colors"
            aria-label={t('common.sessionSettings.download')}
            title={t('common.sessionSettings.download')}
          >
            <Download size={14} />
          </button>
        )}
        {onDeleteChat && (
          <button
            type="button"
            onClick={handleDeleteChatClick}
            disabled={deleteDisabled}
            className="p-1 rounded hover:bg-slate-700/50 text-slate-400 hover:text-rose-400 transition-colors disabled:opacity-50"
            aria-label={t('common.sessionSettings.delete')}
            title={t('common.sessionSettings.delete')}
          >
            <Trash2 size={14} />
          </button>
        )}
        <button
          type="button"
          onClick={() => handleDialogClose('header_close')}
          className="p-1 rounded hover:bg-slate-700/50 text-slate-400 hover:text-slate-200 transition-colors"
          aria-label={t('dialogs.closeDialog')}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => handleDialogClose('dialog_dismiss')}
      headerContent={customHeader}
      maxWidth="5xl"
      zIndex={100015}
      showCloseButton={false}
      variant="floating-window"
      overlayClassName="pointer-events-none"
      contentClassName="pointer-events-auto px-3 sm:px-4 py-3 sm:py-4"
    >
      <div className="space-y-3 text-xs sm:text-sm">
        <div className="overflow-x-auto -mx-3 sm:-mx-6 px-3 sm:px-6">
          <div className="flex border-b border-slate-700 min-w-max">
            {tabs.map(tab => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleTabChange(tab.id)}
                  className={`px-3 py-1.5 text-[11px] sm:text-xs font-semibold transition-colors border-b-2 whitespace-nowrap ${
                    isActive
                      ? 'text-sky-400 border-sky-400'
                      : 'text-slate-400 border-transparent hover:text-slate-200 hover:border-slate-600'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {activeTab === 'participants' ? (
          <div className="space-y-2">
            {participants.length > 0 ? (
              participants.map(participant => (
                <div
                  key={`${participant.agentId}:${participant.deviceId}:${participant.sessionId}`}
                  className="flex items-center gap-3 rounded-lg border border-slate-700/70 bg-slate-950/45 p-2.5"
                >
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-700 bg-slate-900 text-slate-400">
                    {participant.thumbnailUri ? (
                      <SecureImage
                        src={participant.thumbnailUri}
                        alt=""
                        className="h-full w-full object-cover"
                        fallback={<Users className="h-4 w-4" />}
                      />
                    ) : (
                      <Users className="h-4 w-4" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-slate-100">
                      {participant.displayName}
                    </div>
                    <div className="truncate text-[11px] text-slate-400">
                      {participant.desktopLabel}
                    </div>
                  </div>
                  <span
                    className={`h-2 w-2 rounded-full ${participant.isActive ? 'bg-emerald-400' : 'bg-slate-600'}`}
                    aria-label={participant.isActive ? 'Active' : 'Inactive'}
                  />
                </div>
              ))
            ) : (
              <div className="rounded-lg border border-slate-700/70 bg-slate-950/45 p-4 text-center text-xs text-slate-400">
                No additional participants are connected to this chat.
              </div>
            )}
          </div>
        ) : null}
        {activeTab === 'approval' ? (
          <div className="rounded-lg border border-slate-700/70 bg-slate-950/45 p-3">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-500/10 text-sky-300">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-slate-100">Approval method</div>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  Smart selection asks only when an action needs your review.
                </p>
                <GlassSelectMenu
                  value={approvalModeValue}
                  options={approvalModeOptions}
                  onChange={handleApprovalModeChange}
                  ariaLabel="Approval method"
                  align="start"
                  buttonClassName="mt-3 min-w-[12rem] justify-between px-2.5 py-1.5 text-xs font-medium text-white"
                />
              </div>
            </div>
          </div>
        ) : null}
        {activeTab === 'audit' ? (
          <div className="space-y-2">
            <p className="text-[11px] leading-5 text-slate-400">
              Open a preview to review its frames, actions, and focus controls.
            </p>
            {auditStreams.length > 0 ? (
              <div className="flex max-w-full flex-wrap gap-2">
                {auditStreams.map(stream => (
                  <CollapsedStreamPreview
                    key={`${stream.sessionId}:${stream.streamId}`}
                    sessionId={stream.sessionId}
                    streamId={stream.streamId}
                    stream={stream}
                    displayName={
                      stream.displayName ?? stream.tabName ?? stream.windowName ?? stream.appName
                    }
                    workspaceId={workspaceId}
                    deviceId={deviceId}
                    allowLiveWebRtcPreview={false}
                    onExpand={() => onOpenAuditStream?.(stream)}
                    onOpenAudit={() => onOpenAuditStream?.(stream)}
                  />
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-slate-700/70 bg-slate-950/45 p-4 text-center text-xs text-slate-400">
                No auditable stream activity has been recorded yet.
              </div>
            )}
          </div>
        ) : null}
        {activeTab === 'tasks' && identity.kind === 'project' ? (
          <ProjectSettingsTasksTab
            projectId={identity.taskId}
            agentId={identity.agentId || 'root-agent'}
            deviceId={deviceId}
            workspaceId={workspaceId}
            onClose={onClose}
          />
        ) : null}
        {activeTab === 'name' ? (
          <SessionNameTab
            label={identity.label}
            displaySessionId={displaySessionId}
            chatTitle={chatTitle}
            onSaveChatTitle={onSaveChatTitle}
            renameSaving={renameSaving}
          />
        ) : null}
        {activeTab === 'details' || activeTab === 'session' ? (
          <SessionDetailsTab
            sessionConfigSummary={sessionConfigSummary}
            displaySessionId={displaySessionId}
            autoApproveTools={autoApproveTools}
            onAutoApproveChange={onAutoApproveChange}
            onCloseResources={onCloseResources}
            closeResourcesLoading={closeResourcesLoading}
            hasExportData={hasExportData}
            onDownloadExport={handleDownloadExport}
            onDeleteChat={onDeleteChat}
            deleteDisabled={deleteDisabled}
            deviceId={deviceId}
            workspaceId={workspaceId}
          />
        ) : null}
        {activeTab === 'models' ? (
          <SessionModelsTab
            settings={sessionProviderSettings}
            onChange={onProviderSettingsChange}
            disabled={providerSettingsDisabled}
            disabledReason={providerSettingsDisabledReason}
          />
        ) : null}
        {activeTab === 'audio' ? <SessionAudioTab voiceControls={voiceControls} /> : null}
        {activeTab === 'tools' ? renderToolsTab() : null}
        {activeTab === 'profiles' ? <SessionSecurityTab sessionProfiles={sessionProfiles} /> : null}
      </div>
    </Dialog>
  );
});
