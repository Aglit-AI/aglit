import { useTypedTranslation } from '@/i18n';

import { memo, useCallback } from 'react';

import {
  ProviderModelSettings,
  normalizeProviderInput,
  providerDisplayLabel,
} from '@aglit-ai/types';
import { Download, Trash2, X } from 'lucide-react';

import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { buildSessionExportData, downloadJson } from '../../../utils/downloadUtils';
import { Dialog } from '../../Dialog';
import type { ToolSummaryItem } from '../shared/ToolSummaryRow';
import { ToolSummaryList } from '../shared/ToolSummaryRow';
import { SessionAudioTab } from './SessionAudioTab';
import type { SessionConfigSummary } from './SessionDetailsTab';
import { SessionDetailsTab } from './SessionDetailsTab';
import type { ProfileSecurityData, SessionProfilesSummary } from './SessionSecurityTab';
import { SessionSecurityTab } from './SessionSecurityTab';

// Re-export types for backwards compatibility
export type { SessionConfigSummary, ProfileSecurityData, SessionProfilesSummary };

export type ChatSessionSettingsTab = 'details' | 'audio' | 'session' | 'tools' | 'profiles';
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
}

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
}: ChatSessionSettingsDialogProps) {
  const { t } = useTypedTranslation();
  // Suppress unused variable warnings - these may be used in future iterations
  void _onNavigateToBrowserProfile;
  void _onNavigateToTerminalProfile;

  // Handle dialog close with optional resource cleanup
  const handleDialogClose = useCallback(() => {
    // If closeResourcesOnDialogClose is enabled and we have a cleanup function,
    // call it before closing the dialog
    if (closeResourcesOnDialogClose && onCloseResources) {
      onCloseResources();
    }
    onClose();
  }, [closeResourcesOnDialogClose, onCloseResources, onClose]);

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

  const tabs: { id: ChatSessionSettingsTab; label: string }[] = [
    { id: 'details', label: t('common.sessionSettings.tabs.details') },
    { id: 'audio', label: t('common.sessionSettings.tabs.audio') },
    { id: 'tools', label: t('common.sessionSettings.tabs.tools') },
    { id: 'profiles', label: t('common.sessionSettings.tabs.security') },
  ];

  const displaySessionId = sessionId ?? t('common.sessionSettings.unavailable');

  const renderToolsTab = () => (
    <div className="space-y-2 text-xs sm:text-sm text-slate-200">
      <ToolSummaryList
        tools={toolSummary}
        filterInternal
        pageSize={3}
        onToolClick={tool => onToolClick?.(tool.name)}
      />
    </div>
  );

  const customHeader = (
    <div className="flex items-center justify-between px-3 sm:px-4 py-2 sm:py-2.5 bg-slate-800/60 border-b border-slate-700/40 flex-shrink-0">
      <h2 className="text-[11px] sm:text-xs font-semibold text-slate-200">
        {t('common.sessionSettings.title')}
      </h2>
      <div className="flex items-center gap-1">
        {hasExportData && (
          <button
            type="button"
            onClick={handleDownloadExport}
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
            onClick={onDeleteChat}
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
          onClick={handleDialogClose}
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
      onClose={handleDialogClose}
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
                  onClick={() => onTabChange(tab.id)}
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

        {activeTab === 'details' || activeTab === 'session' ? (
          <SessionDetailsTab
            sessionConfigSummary={sessionConfigSummary}
            displaySessionId={displaySessionId}
            autoApproveTools={autoApproveTools}
            onAutoApproveChange={onAutoApproveChange}
            chatTitle={chatTitle}
            onSaveChatTitle={onSaveChatTitle}
            renameSaving={renameSaving}
            onCloseResources={onCloseResources}
            closeResourcesLoading={closeResourcesLoading}
            hasExportData={hasExportData}
            onDownloadExport={handleDownloadExport}
            onDeleteChat={onDeleteChat}
            deleteDisabled={deleteDisabled}
            sessionProviderSettings={sessionProviderSettings}
            onProviderSettingsChange={onProviderSettingsChange}
            providerSettingsDisabled={providerSettingsDisabled}
            providerSettingsDisabledReason={providerSettingsDisabledReason}
          />
        ) : null}
        {activeTab === 'audio' ? <SessionAudioTab voiceControls={voiceControls} /> : null}
        {activeTab === 'tools' ? renderToolsTab() : null}
        {activeTab === 'profiles' ? <SessionSecurityTab sessionProfiles={sessionProfiles} /> : null}
      </div>
    </Dialog>
  );
});
