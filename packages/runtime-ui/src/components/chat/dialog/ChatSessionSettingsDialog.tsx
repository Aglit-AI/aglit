import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useRef, useState } from 'react';

import type { LiveStream, ProviderModelSettings } from '@aglit-ai/types';
import { ChatModelFields, type ChatModelPickerProps } from '../shared/ChatModelPicker';
import { ShieldCheck, Users } from 'lucide-react';

import analyticsService from '../../../analytics';
import { useChatSettingsIdentity } from '../../../hooks/useChatSettingsIdentity';
import { Dialog } from '../../Dialog';
import { ChatApprovalSettings } from '../ChatApprovalSettings';
import { SecureImage } from '../../shared/SecureMedia';
import { SessionSubtasksTab } from '../SessionSubtasksTab';
import { TaskReassignForm } from '../../tasks/TaskReassignForm';
import { CollapsedStreamPreview } from '../live-stream/CollapsedStreamPreview';
import type { ToolSummaryItem } from '../shared/ToolSummaryRow';
import type { SessionConfigSummary } from './SessionDetailsTab';
import { SessionTypeTab } from './SessionTypeTab';
import { SessionNameTab } from './SessionNameTab';
import { SessionParticipantsTab } from './SessionParticipantsTab';
import type { ProfileSecurityData, SessionProfilesSummary } from './SessionSecurityTab';

// Re-export types for backwards compatibility
export type { SessionConfigSummary, ProfileSecurityData, SessionProfilesSummary };

export type ChatSessionSettingsTab =
  | 'name'
  | 'settings'
  | 'tasks'
  | 'participants'
  | 'approval'
  | 'audit'
  | 'reassign'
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
  /** Callback when a tool row is clicked */
  onToolClick?: (toolId: string) => void;
  sessionProviderSettings?: ProviderModelSettings | null;
  chatModelPicker?: ChatModelPickerProps;
  onProviderSettingsChange?: (settings: ProviderModelSettings) => Promise<void>;
  providerSettingsDisabled?: boolean;
  providerSettingsDisabledReason?: string;
  voiceControls?: VoiceControls;
  analyticsContext?: {
    chatSurface?: string;
    chatMode?: 'text' | 'voice';
    sessionId?: string | null;
    employeeId?: string | null;
  };
  participants?: readonly ChatSettingsParticipant[];
  auditStreams?: readonly LiveStream[];
  onOpenAuditStream?: (stream: LiveStream) => void;
  deviceId?: string | null;
}

export type ChatSettingsParticipant = {
  employeeId: string;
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
  onCloseResources,
  closeResourcesOnDialogClose = false,
  chatTitle,
  onSaveChatTitle,
  renameSaving = false,
  onDeleteChat,
  deleteDisabled = false,
  onNavigateToBrowserProfile: _onNavigateToBrowserProfile,
  analyticsContext,
  participants = [],
  auditStreams = [],
  chatModelPicker,
  onOpenAuditStream,
  deviceId,
}: ChatSessionSettingsDialogProps) {
  const { t } = useTypedTranslation();
  const identityScope = JSON.stringify([deviceId, analyticsContext?.employeeId, sessionId]);
  const [savedTask, setSavedTask] = useState<{ scope: string; taskId: string } | null>(null);
  const identity = useChatSettingsIdentity({
    sessionId,
    taskId: savedTask?.scope === identityScope ? savedTask.taskId : undefined,
    employeeId: analyticsContext?.employeeId,
    deviceId,
  });
  // Suppress unused variable warnings - these may be used in future iterations
  void _onNavigateToBrowserProfile;

  const closeReasonRef = useRef<'header_close' | 'dialog_dismiss' | 'unknown'>('unknown');
  const previousIsOpenRef = useRef(false);

  const trackSettingsEvent = useCallback(
    (eventName: string, params?: Record<string, unknown>) => {
      analyticsService.trackEvent(eventName, {
        chat_surface: analyticsContext?.chatSurface,
        chat_mode: analyticsContext?.chatMode,
        session_id: analyticsContext?.sessionId ?? sessionId ?? undefined,
        employee_id: analyticsContext?.employeeId ?? undefined,
        active_tab: activeTab,
        ...params,
      });
    },
    [
      activeTab,
      analyticsContext?.employeeId,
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
      onTabChange('details');
      trackSettingsEvent('chat_settings_dialog_opened');
    } else if (wasOpen && !isOpen) {
      trackSettingsEvent('chat_settings_dialog_closed', {
        close_reason: closeReasonRef.current,
      });
      closeReasonRef.current = 'unknown';
    }
    previousIsOpenRef.current = isOpen;
  }, [isOpen, onTabChange, trackSettingsEvent]);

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

  const handleDeleteChatClick = useCallback(() => {
    trackSettingsEvent('chat_settings_delete_clicked');
    onClose();
    onDeleteChat?.();
  }, [onClose, onDeleteChat, trackSettingsEvent]);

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

  // A plain chat is reassigned too; the computer turns it into its own task first.
  const canReassign = Boolean(sessionId && identity.employeeId && deviceId);
  const tabs: { id: ChatSessionSettingsTab; label: string }[] = [
    { id: 'details', label: 'Name' },
    { id: 'settings', label: 'Settings' },
    { id: 'approval', label: 'Approval mode' },
    { id: 'participants', label: 'Participants' },
    { id: 'audit', label: 'Audit' },
    { id: 'tasks', label: 'Subtasks' },
    ...(canReassign ? [{ id: 'reassign' as const, label: 'Reassign' }] : []),
  ];

  // Legacy callers and persisted selections can still request retired tabs.
  const selectedTab = tabs.some(tab => tab.id === activeTab) ? activeTab : 'details';

  const displaySessionId = sessionId ?? t('common.sessionSettings.unavailable');

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => handleDialogClose('dialog_dismiss')}
      title={identity.settingsLabel}
      maxWidth="3xl"
      zIndex={100015}
      contentClassName="px-3 sm:px-4 py-3 sm:py-4"
    >
      <div className="grid gap-4 text-xs sm:text-sm sm:min-h-[320px] sm:grid-cols-[155px_minmax(0,1fr)]">
        <nav
          aria-label="Chat settings sections"
          className="flex flex-wrap gap-1 border-b border-neutral-200 pb-2 sm:flex-col sm:flex-nowrap sm:border-b-0 sm:border-r sm:pb-0 sm:pr-3"
        >
          {tabs.map(tab => {
            const isActive = selectedTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => handleTabChange(tab.id)}
                className={`flex min-h-10 shrink-0 items-center rounded-lg px-3 text-xs font-semibold whitespace-nowrap transition-colors ${
                  isActive
                    ? 'bg-neutral-950 text-white'
                    : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-950'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        <section className="min-w-0 text-neutral-950">
          {selectedTab === 'settings' ? (
            <div>
              {identity.error ? <p role="alert" className="mb-3 text-xs text-red-700">
                Unable to load settings. <button type="button" className="underline" onClick={() => void identity.refetch()}>Retry</button>
              </p> : null}
              <SessionTypeTab key={`${deviceId}:${identity.employeeId}:${sessionId}`}
                taskId={identity.taskId}
                sessionId={sessionId} employeeId={identity.employeeId} deviceId={deviceId}
                kind={identity.kind} loading={identity.isLoading || Boolean(identity.error)}
                onSaved={taskId => { if (sessionId && taskId) setSavedTask({ scope: identityScope, taskId }); }}
              />
              {chatModelPicker ? <div className="mt-4 rounded-lg border border-neutral-200 bg-white p-3">
                <ChatModelFields key={identityScope} {...chatModelPicker} />
              </div> : null}
            </div>
          ) : null}
          {selectedTab === 'participants' ? (
            <div className="space-y-4">
              <SessionParticipantsTab key={`${deviceId}:${identity.employeeId}:${sessionId}`}
                sessionId={sessionId} employeeId={identity.employeeId} deviceId={deviceId} taskId={identity.taskId} />
              {participants.length > 0 ? (
                participants.map(participant => (
                  <div
                    key={`${participant.employeeId}:${participant.deviceId}:${participant.sessionId}`}
                    className="flex items-center gap-3 rounded-lg border border-neutral-200 bg-white p-2.5"
                  >
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100 text-neutral-500">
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
                      <div className="truncate text-xs font-semibold text-neutral-950">
                        {participant.displayName}
                      </div>
                      <div className="truncate text-[11px] text-neutral-500">
                        {participant.desktopLabel}
                      </div>
                    </div>
                    <span
                      className={`h-2 w-2 rounded-full ${participant.isActive ? 'bg-neutral-950' : 'bg-neutral-300'}`}
                      aria-label={participant.isActive ? 'Active' : 'Inactive'}
                    />
                  </div>
                ))
              ) : null}
            </div>
          ) : null}
          {selectedTab === 'approval' ? (
            <div className="rounded-lg border border-neutral-200 bg-white p-3">
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-neutral-100 text-neutral-700">
                  <ShieldCheck className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-neutral-950">Approval mode</div>
                  <ChatApprovalSettings
                    key={sessionId}
                    sessionId={sessionId}
                    employeeId={identity.employeeId}
                    deviceId={deviceId}
                  />
                </div>
              </div>
            </div>
          ) : null}
          {selectedTab === 'audit' ? (
            <div className="space-y-2">
              <p className="text-[11px] leading-5 text-neutral-500">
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
                      deviceId={deviceId}
                      allowLiveWebRtcPreview={false}
                      onExpand={() => onOpenAuditStream?.(stream)}
                      onOpenAudit={() => onOpenAuditStream?.(stream)}
                    />
                  ))}
                </div>
              ) : (
                <div className="rounded-lg border border-neutral-200 bg-white p-4 text-center text-xs text-neutral-500">
                  No auditable stream activity has been recorded yet.
                </div>
              )}
            </div>
          ) : null}
          {selectedTab === 'reassign' && canReassign && sessionId && identity.employeeId && deviceId ? (
            <div className="space-y-2">
              <p className="text-[11px] leading-5 text-neutral-500">
                Hand this {identity.label.toLowerCase()} to another employee. They take over this chat with its full history and continue its remaining to-dos.
              </p>
              <TaskReassignForm key={identityScope} scope={{ deviceId, employeeId: identity.employeeId, sessionId }}
                taskId={identity.taskId || undefined} reason="Reassigned from chat settings. Take over this chat and continue its remaining to-dos."
                className="space-y-3 rounded-lg border border-neutral-200 bg-white p-3" />
            </div>
          ) : null}
          {selectedTab === 'tasks' && sessionId && identity.employeeId ? (
            <SessionSubtasksTab
              taskId={identity.taskId}
              sessionId={sessionId}
              employeeId={identity.employeeId}
              deviceId={deviceId}
              onClose={onClose}
            />
          ) : null}
          {selectedTab === 'name' || selectedTab === 'details' || selectedTab === 'session' ? (
            <div className="space-y-3">
              <SessionNameTab
                label={identity.label}
                displaySessionId={displaySessionId}
                chatTitle={chatTitle}
                onSaveChatTitle={onSaveChatTitle}
                renameSaving={renameSaving}
              />
              {onDeleteChat ? (
                <div className="border-t border-neutral-200 pt-4">
                  <button
                    type="button"
                    onClick={handleDeleteChatClick}
                    disabled={deleteDisabled}
                    className="rounded-lg bg-neutral-950 px-4 py-2 text-xs font-semibold text-white transition hover:bg-neutral-800 disabled:opacity-50"
                  >
                    Delete
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>
    </Dialog>
  );
});
