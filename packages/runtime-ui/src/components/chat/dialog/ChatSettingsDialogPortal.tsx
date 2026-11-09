import { useCallback, useMemo } from 'react';

import type { LiveStream, P1ChatInput, ProviderModelSettings } from '@aglit-ai/types';

import analyticsService from '../../../analytics';
import { executeTool } from '../../../hooks/useToolsAPI';
import { usePageStore } from '../../../stores/pageStore';
import {
  selectScopedConversation,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import type { ToolSummaryItem } from '../shared/ToolSummaryRow';
import { ChatSessionSettingsDialog } from './ChatSessionSettingsDialog';
import type {
  ChatConfigSection,
  ChatSettingsParticipant,
  SessionConfigSummary,
  VoiceControls,
} from './ChatSessionSettingsDialog';
import type { SessionProfilesSummary } from './SessionSecurityTab';
import { DEFAULT_SESSION_CONFIG_SUMMARY, useChatSettingsStore } from './chatSettingsStore';

interface ChatSettingsDialogPortalProps {
  sessionId?: string | null;
  employeeId?: string | null;
  allowSessionActions?: boolean;
  sessionIsActive?: boolean;
  onCloseResources?: () => void;
  onSaveChatTitle?: (title: string) => Promise<void>;
  onDeleteChat?: () => void;
  onToolClick?: (toolId: string) => void;
  onAutoApproveChange?: (value: boolean) => void;
  onAgentViewUserActionsChange?: (value: boolean) => void;
  onShowHiddenMessagesChange?: (value: boolean) => void;
  sessionConfigSummary?: SessionConfigSummary;
  toolSummary?: ToolSummaryItem[];
  sessionProfiles?: SessionProfilesSummary;
  autoApproveTools?: boolean;
  allowAgentViewUserActions?: boolean;
  showHiddenMessages?: boolean;
  chatTitle?: string | null;
  renameSaving?: boolean;
  sessionProviderSettings?: ProviderModelSettings | null;
  onProviderSettingsChange?: (settings: ProviderModelSettings) => Promise<void>;
  providerSettingsDisabled?: boolean;
  providerSettingsDisabledReason?: string;
  onTrackInteraction?: (eventName: string, params?: Record<string, unknown>) => void;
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

const emptyProfiles: SessionProfilesSummary = {};
type SetProviderSettingsInput = Extract<P1ChatInput, { action: 'set_provider_settings' }>;

const normalizeModelValue = (value?: string | null): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  const normalized = trimmed.toLowerCase();
  if (normalized === 'not recorded' || normalized === 'unknown') {
    return undefined;
  }
  return trimmed;
};

export function ChatSettingsDialogPortal({
  sessionId,
  employeeId,
  allowSessionActions,
  sessionIsActive,
  onCloseResources,
  onSaveChatTitle,
  onDeleteChat,
  onToolClick,
  onAutoApproveChange,
  onAgentViewUserActionsChange,
  onShowHiddenMessagesChange,
  sessionConfigSummary: sessionConfigSummaryOverride,
  toolSummary: toolSummaryOverride,
  sessionProfiles: sessionProfilesOverride,
  autoApproveTools: autoApproveToolsOverride,
  allowAgentViewUserActions: allowAgentViewUserActionsOverride,
  showHiddenMessages: showHiddenMessagesOverride,
  chatTitle: chatTitleOverride,
  renameSaving: renameSavingOverride,
  sessionProviderSettings,
  onProviderSettingsChange,
  providerSettingsDisabled,
  providerSettingsDisabledReason,
  onTrackInteraction,
  voiceControls,
  analyticsContext,
  participants,
  auditStreams,
  onOpenAuditStream,
  deviceId,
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
  const currentSession = useSessionConversationStore(
    useCallback(
      state => resolvedSessionId
        ? selectScopedConversation(state.conversations, resolvedSessionId, { employeeId, deviceId })
        : null,
      [resolvedSessionId, employeeId, deviceId]
    )
  );
  const updateConversation = useSessionConversationStore(state => state.updateConversation);
  const setCurrentView = usePageStore(state => state.setCurrentView);

  const sessionConfigSummary =
    sessionConfigSummaryOverride ??
    sessionState?.sessionConfigSummary ??
    DEFAULT_SESSION_CONFIG_SUMMARY;
  const sessionProfiles = sessionProfilesOverride ?? sessionState?.sessionProfiles ?? emptyProfiles;
  const toolSummary: ToolSummaryItem[] = toolSummaryOverride ?? sessionState?.toolSummary ?? [];
  const autoApproveTools = autoApproveToolsOverride ?? sessionState?.autoApproveTools ?? false;
  const allowAgentViewUserActions =
    allowAgentViewUserActionsOverride ?? sessionState?.allowAgentViewUserActions ?? false;
  const showHiddenMessages =
    showHiddenMessagesOverride ?? sessionState?.showHiddenMessages ?? false;
  const chatTitle = chatTitleOverride ?? sessionState?.chatTitle ?? null;
  const renameSaving = renameSavingOverride ?? sessionState?.renameSaving ?? false;
  const effectiveSessionProviderSettings = useMemo<ProviderModelSettings>(() => {
    if (sessionProviderSettings) {
      return sessionProviderSettings;
    }
    const providerSettings = currentSession?.sessionContext?.providerSettings;
    const hasChatProvider = providerSettings && 'chatProvider' in providerSettings;
    const hasChatModel = providerSettings && 'chatModel' in providerSettings;
    const hasVisionProvider = providerSettings && 'visionProvider' in providerSettings;
    const hasVisionModel = providerSettings && 'visionModel' in providerSettings;

    return {
      chatProvider: hasChatProvider
        ? (providerSettings?.chatProvider ?? undefined)
        : (sessionConfigSummary.providerRaw ?? undefined),
      chatModel: hasChatModel
        ? (providerSettings?.chatModel ?? undefined)
        : normalizeModelValue(sessionConfigSummary.model),
      visionProvider: hasVisionProvider
        ? (providerSettings?.visionProvider ?? undefined)
        : (sessionConfigSummary.visionProviderRaw ?? undefined),
      visionModel: hasVisionModel
        ? (providerSettings?.visionModel ?? undefined)
        : normalizeModelValue(sessionConfigSummary.visionModel),
    };
  }, [
    currentSession?.sessionContext?.providerSettings,
    sessionConfigSummary.model,
    sessionConfigSummary.providerRaw,
    sessionConfigSummary.visionModel,
    sessionConfigSummary.visionProviderRaw,
    sessionProviderSettings,
  ]);
  const effectiveProviderSettingsDisabled =
    providerSettingsDisabled ?? Boolean(sessionIsActive || allowSessionActions === false);
  const effectiveProviderSettingsDisabledReason =
    providerSettingsDisabledReason ??
    (sessionIsActive
      ? 'Stop the session before changing providers.'
      : 'Session is not ready for provider updates.');

  const handleClose = useCallback(() => {
    if (!resolvedSessionId) return;
    closeSettings(resolvedSessionId);
  }, [closeSettings, resolvedSessionId]);

  const handleOpenAuditStream = useCallback(
    (stream: LiveStream) => {
      if (resolvedSessionId) {
        closeSettings(resolvedSessionId);
      }
      onOpenAuditStream?.(stream);
    },
    [closeSettings, onOpenAuditStream, resolvedSessionId]
  );

  const handleConfigSectionChange = useCallback(
    (section: ChatConfigSection) => {
      if (!resolvedSessionId) return;
      updateSession(resolvedSessionId, { configSection: section });
    },
    [resolvedSessionId, updateSession]
  );

  const handleAutoApproveChange = useCallback(
    (value: boolean) => {
      if (resolvedSessionId && autoApproveToolsOverride === undefined) {
        updateSession(resolvedSessionId, { autoApproveTools: value });
      }
      onAutoApproveChange?.(value);
    },
    [autoApproveToolsOverride, onAutoApproveChange, resolvedSessionId, updateSession]
  );

  const handleAgentViewUserActionsChange = useCallback(
    (value: boolean) => {
      if (resolvedSessionId && allowAgentViewUserActionsOverride === undefined) {
        updateSession(resolvedSessionId, { allowAgentViewUserActions: value });
      }
      onTrackInteraction?.('chat_read_only_mode_changed', {
        allow_agent_view_user_actions: value ? 1 : 0,
        read_only_enabled: value ? 0 : 1,
      });
      onAgentViewUserActionsChange?.(value);
    },
    [
      allowAgentViewUserActionsOverride,
      onAgentViewUserActionsChange,
      onTrackInteraction,
      resolvedSessionId,
      updateSession,
    ]
  );

  const handleShowHiddenMessagesChange = useCallback(
    (value: boolean) => {
      if (resolvedSessionId && showHiddenMessagesOverride === undefined) {
        updateSession(resolvedSessionId, { showHiddenMessages: value });
      }
      onTrackInteraction?.('chat_hidden_messages_visibility_changed', {
        show_hidden_messages: value ? 1 : 0,
      });
      onShowHiddenMessagesChange?.(value);
    },
    [
      onShowHiddenMessagesChange,
      onTrackInteraction,
      resolvedSessionId,
      showHiddenMessagesOverride,
      updateSession,
    ]
  );

  const handleToolClick = useCallback(
    (toolId: string) => {
      if (onToolClick) {
        onToolClick(toolId);
        return;
      }
      setCurrentView('new-chat');
    },
    [onToolClick, setCurrentView]
  );

  const handleDeleteChat = useCallback(() => {
    onTrackInteraction?.('chat_delete_dialog_opened', {
      source: 'settings_dialog',
    });
    onDeleteChat?.();
  }, [onDeleteChat, onTrackInteraction]);
  const resolvedDeleteChatHandler = onDeleteChat ? handleDeleteChat : undefined;

  const handleProviderSettingsChange = useCallback(
    async (nextSettings: ProviderModelSettings) => {
      if (onProviderSettingsChange) {
        await onProviderSettingsChange(nextSettings);
        return;
      }
      if (!resolvedSessionId) {
        throw new Error('Session must exist before updating provider settings.');
      }
      if (sessionIsActive) {
        throw new Error('Stop the session before changing providers.');
      }
      const normalizedEmployeeId = currentSession?.employeeId ?? employeeId;
      if (!normalizedEmployeeId) {
        throw new Error('Agent ID is required to update provider settings.');
      }
      const cleanedSettings: ProviderModelSettings = {
        chatProvider: nextSettings.chatProvider ?? undefined,
        chatModel: normalizeModelValue(nextSettings.chatModel) ?? undefined,
        visionProvider: nextSettings.visionProvider ?? undefined,
        visionModel: normalizeModelValue(nextSettings.visionModel) ?? undefined,
      };
      const previousSettings: ProviderModelSettings = {
        chatProvider: effectiveSessionProviderSettings.chatProvider ?? undefined,
        chatModel: normalizeModelValue(effectiveSessionProviderSettings.chatModel) ?? undefined,
        visionProvider: effectiveSessionProviderSettings.visionProvider ?? undefined,
        visionModel: normalizeModelValue(effectiveSessionProviderSettings.visionModel) ?? undefined,
      };
      const setProviderSettingsArgs: SetProviderSettingsInput = {
        action: 'set_provider_settings',
        session_id: resolvedSessionId,
        employee_id: normalizedEmployeeId,
        provider_settings: cleanedSettings,
      };
      const result = await executeTool({
        toolName: 'p1_chat',
        deviceId: deviceId ?? undefined,
        args: setProviderSettingsArgs,
        employeeId: 'root-agent',
        x_aglit_ai_tool_reason: 'UI: Update session providers',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to update provider settings.');
      }

      const storeSnapshot = useSessionConversationStore.getState().conversations;
      const baseConversation = selectScopedConversation(storeSnapshot, resolvedSessionId, {
        employeeId: normalizedEmployeeId, deviceId,
      }) ?? currentSession;
      if (!baseConversation) {
        return;
      }
      updateConversation(resolvedSessionId, {
        ...baseConversation,
        sessionContext: {
          ...baseConversation.sessionContext,
          providerSettings: cleanedSettings,
        },
      });

      const changed =
        previousSettings.chatProvider !== cleanedSettings.chatProvider ||
        previousSettings.chatModel !== cleanedSettings.chatModel ||
        previousSettings.visionProvider !== cleanedSettings.visionProvider ||
        previousSettings.visionModel !== cleanedSettings.visionModel;

      if (changed) {
        analyticsService.trackEvent('session_provider_settings_changed', {
          employee_id: normalizedEmployeeId,
          session_id: resolvedSessionId,
          previous_chat_provider: previousSettings.chatProvider ?? undefined,
          previous_chat_model: previousSettings.chatModel ?? undefined,
          previous_vision_provider: previousSettings.visionProvider ?? undefined,
          previous_vision_model: previousSettings.visionModel ?? undefined,
          chat_provider: cleanedSettings.chatProvider ?? undefined,
          chat_model: cleanedSettings.chatModel ?? undefined,
          vision_provider: cleanedSettings.visionProvider ?? undefined,
          vision_model: cleanedSettings.visionModel ?? undefined,
        });
      }
    },
    [
      employeeId,
      deviceId,
      currentSession,
      effectiveSessionProviderSettings.chatModel,
      effectiveSessionProviderSettings.chatProvider,
      effectiveSessionProviderSettings.visionModel,
      effectiveSessionProviderSettings.visionProvider,
      onProviderSettingsChange,
      resolvedSessionId,
      sessionIsActive,
      updateConversation,
    ]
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
      autoApproveTools={autoApproveTools}
      onAutoApproveChange={handleAutoApproveChange}
      allowAgentViewUserActions={allowAgentViewUserActions}
      onAgentViewUserActionsChange={handleAgentViewUserActionsChange}
      showHiddenMessages={showHiddenMessages}
      onShowHiddenMessagesChange={handleShowHiddenMessagesChange}
      onCloseResources={onCloseResources}
      closeResourcesLoading={dialogProps.closeResourcesLoading}
      chatTitle={chatTitle ?? undefined}
      onSaveChatTitle={onSaveChatTitle}
      renameSaving={renameSaving}
      onDeleteChat={resolvedDeleteChatHandler}
      deleteDisabled={dialogProps.deleteDisabled}
      onToolClick={handleToolClick}
      sessionProviderSettings={effectiveSessionProviderSettings}
      onProviderSettingsChange={handleProviderSettingsChange}
      providerSettingsDisabled={effectiveProviderSettingsDisabled}
      providerSettingsDisabledReason={effectiveProviderSettingsDisabledReason}
      voiceControls={voiceControls}
      analyticsContext={analyticsContext}
      participants={participants}
      auditStreams={auditStreams}
      onOpenAuditStream={handleOpenAuditStream}
      deviceId={deviceId}
    />
  );
}
