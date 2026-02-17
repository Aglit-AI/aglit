import { useCallback, useMemo } from 'react';

import type { ProviderModelSettings } from '@aglit-ai/types';

import type { ToolSummaryItem } from '../shared/ToolSummaryRow';
import { ChatSessionSettingsDialog } from './ChatSessionSettingsDialog';
import type { ChatConfigSection, VoiceControls } from './ChatSessionSettingsDialog';
import type { SessionProfilesSummary } from './SessionSecurityTab';
import { DEFAULT_SESSION_CONFIG_SUMMARY, useChatSettingsStore } from './chatSettingsStore';

interface ChatSettingsDialogPortalProps {
  sessionId?: string | null;
  onCloseResources?: () => void;
  onSaveChatTitle?: (title: string) => Promise<void>;
  onDeleteChat?: () => void;
  onToolClick?: (toolId: string) => void;
  onAutoApproveChange?: (value: boolean) => void;
  onAgentViewUserActionsChange?: (value: boolean) => void;
  onShowHiddenMessagesChange?: (value: boolean) => void;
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
}

const emptyProfiles: SessionProfilesSummary = {};

export function ChatSettingsDialogPortal({
  sessionId,
  onCloseResources,
  onSaveChatTitle,
  onDeleteChat,
  onToolClick,
  onAutoApproveChange,
  onAgentViewUserActionsChange,
  onShowHiddenMessagesChange,
  sessionProviderSettings,
  onProviderSettingsChange,
  providerSettingsDisabled,
  providerSettingsDisabledReason,
  voiceControls,
  analyticsContext,
}: ChatSettingsDialogPortalProps) {
  const resolvedSessionId = sessionId ?? null;
  const sessionState = useChatSettingsStore(
    useCallback(
      state => (resolvedSessionId ? (state.sessions[resolvedSessionId] ?? null) : null),
      [resolvedSessionId]
    )
  );
  const closeSettings = useChatSettingsStore(state => state.closeSettings);
  const setActiveTab = useChatSettingsStore(state => state.setActiveTab);
  const updateSession = useChatSettingsStore(state => state.updateSession);

  const sessionConfigSummary = sessionState?.sessionConfigSummary ?? DEFAULT_SESSION_CONFIG_SUMMARY;
  const sessionProfiles = sessionState?.sessionProfiles ?? emptyProfiles;
  const toolSummary: ToolSummaryItem[] = sessionState?.toolSummary ?? [];

  const handleClose = useCallback(() => {
    if (!resolvedSessionId) return;
    closeSettings(resolvedSessionId);
  }, [closeSettings, resolvedSessionId]);

  const handleConfigSectionChange = useCallback(
    (section: ChatConfigSection) => {
      if (!resolvedSessionId) return;
      updateSession(resolvedSessionId, { configSection: section });
    },
    [resolvedSessionId, updateSession]
  );

  const handleAutoApproveChange = useCallback(
    (value: boolean) => {
      if (!resolvedSessionId) return;
      updateSession(resolvedSessionId, { autoApproveTools: value });
      onAutoApproveChange?.(value);
    },
    [onAutoApproveChange, resolvedSessionId, updateSession]
  );

  const handleAgentViewUserActionsChange = useCallback(
    (value: boolean) => {
      if (!resolvedSessionId) return;
      updateSession(resolvedSessionId, { allowAgentViewUserActions: value });
      onAgentViewUserActionsChange?.(value);
    },
    [onAgentViewUserActionsChange, resolvedSessionId, updateSession]
  );

  const handleShowHiddenMessagesChange = useCallback(
    (value: boolean) => {
      if (!resolvedSessionId) return;
      updateSession(resolvedSessionId, { showHiddenMessages: value });
      onShowHiddenMessagesChange?.(value);
    },
    [onShowHiddenMessagesChange, resolvedSessionId, updateSession]
  );

  const dialogProps = useMemo(() => {
    if (!sessionState || !resolvedSessionId) {
      return null;
    }
    return {
      isOpen: sessionState.isOpen,
      activeTab: sessionState.activeTab,
      configSection: sessionState.configSection,
      autoApproveTools: sessionState.autoApproveTools,
      allowAgentViewUserActions: sessionState.allowAgentViewUserActions,
      showHiddenMessages: sessionState.showHiddenMessages,
      closeResourcesLoading: sessionState.closeResourcesLoading,
      chatTitle: sessionState.chatTitle ?? undefined,
      renameSaving: sessionState.renameSaving,
      deleteDisabled: sessionState.deleteDisabled,
    };
  }, [resolvedSessionId, sessionState]);

  if (!resolvedSessionId || !dialogProps || !dialogProps.isOpen) {
    return null;
  }

  return (
    <ChatSessionSettingsDialog
      isOpen={dialogProps.isOpen}
      onClose={handleClose}
      activeTab={dialogProps.activeTab}
      onTabChange={tab => setActiveTab(resolvedSessionId, tab)}
      sessionId={resolvedSessionId}
      sessionConfigSummary={sessionConfigSummary}
      configSection={dialogProps.configSection}
      onConfigSectionChange={handleConfigSectionChange}
      toolSummary={toolSummary}
      sessionProfiles={sessionProfiles}
      autoApproveTools={dialogProps.autoApproveTools}
      onAutoApproveChange={handleAutoApproveChange}
      allowAgentViewUserActions={dialogProps.allowAgentViewUserActions}
      onAgentViewUserActionsChange={handleAgentViewUserActionsChange}
      showHiddenMessages={dialogProps.showHiddenMessages}
      onShowHiddenMessagesChange={handleShowHiddenMessagesChange}
      onCloseResources={onCloseResources}
      closeResourcesLoading={dialogProps.closeResourcesLoading}
      chatTitle={dialogProps.chatTitle}
      onSaveChatTitle={onSaveChatTitle}
      renameSaving={dialogProps.renameSaving}
      onDeleteChat={onDeleteChat}
      deleteDisabled={dialogProps.deleteDisabled}
      onToolClick={onToolClick}
      sessionProviderSettings={sessionProviderSettings}
      onProviderSettingsChange={onProviderSettingsChange}
      providerSettingsDisabled={providerSettingsDisabled}
      providerSettingsDisabledReason={providerSettingsDisabledReason}
      voiceControls={voiceControls}
      analyticsContext={analyticsContext}
    />
  );
}
