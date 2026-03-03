import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import type { Provider, ProviderModelSettings } from '@aglit-ai/types';
import {
  PROVIDER_MODELS,
  getProviderLogoFile,
  getProviderModels,
  normalizeProviderInput,
  providerDisplayLabel,
} from '@aglit-ai/types';
import { Bot, ChevronDown } from 'lucide-react';

import analyticsService from '../../../analytics';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { getAssetPath } from '../../../utils/assets';
import { getDefaultModelForProvider } from '../../../utils/providerSettings';
import { stripPastedTags } from '../PastedContentInput';

export interface SessionConfigSummary {
  /** Display label for the provider (e.g., "Google", "Anthropic") */
  provider: string | null;
  /** Raw provider type for logo lookup (e.g., "gemini", "claude") */
  providerRaw: Provider | null;
  model: string | null;
  visionProvider: string | null;
  visionProviderRaw: Provider | null;
  visionModel: string | null;
  agentVersion: string | null;
  agentName: string | null;
}

interface SessionDetailsTabProps {
  sessionConfigSummary: SessionConfigSummary;
  displaySessionId: string;
  autoApproveTools: boolean;
  onAutoApproveChange: (value: boolean) => void;
  chatTitle?: string;
  onSaveChatTitle?: (title: string) => Promise<void>;
  renameSaving?: boolean;
  onCloseResources?: () => void;
  closeResourcesLoading?: boolean;
  hasExportData: boolean;
  onDownloadExport: () => void;
  onDeleteChat?: () => void;
  deleteDisabled?: boolean;
  sessionProviderSettings?: ProviderModelSettings | null;
  onProviderSettingsChange?: (settings: ProviderModelSettings) => Promise<void>;
  providerSettingsDisabled?: boolean;
  providerSettingsDisabledReason?: string;
}

export const SessionDetailsTab = memo(function SessionDetailsTab({
  sessionConfigSummary,
  displaySessionId,
  autoApproveTools,
  onAutoApproveChange,
  chatTitle,
  onSaveChatTitle,
  renameSaving = false,
  onCloseResources,
  closeResourcesLoading = false,
  hasExportData,
  onDownloadExport,
  onDeleteChat,
  deleteDisabled = false,
  sessionProviderSettings,
  onProviderSettingsChange,
  providerSettingsDisabled = false,
  providerSettingsDisabledReason,
}: SessionDetailsTabProps) {
  const { t } = useTypedTranslation();
  const resolvedProviderSettingsDisabledReason =
    providerSettingsDisabledReason ?? t('chat.dialogErrors.stopSessionBeforeChangingProviders');

  // Suppress unused prop warnings - these are handled in the parent dialog header now
  void onCloseResources;
  void closeResourcesLoading;
  void hasExportData;
  void onDownloadExport;
  void onDeleteChat;
  void deleteDisabled;

  // Local state for chat title editing
  const [localTitle, setLocalTitle] = useState(stripPastedTags(chatTitle ?? ''));
  const [titleDirty, setTitleDirty] = useState(false);

  // Sync local title when chatTitle prop changes (e.g., after save)
  useEffect(() => {
    if (!titleDirty) {
      setLocalTitle(stripPastedTags(chatTitle ?? ''));
    }
  }, [chatTitle, titleDirty]);

  const handleTitleChange = useCallback((value: string) => {
    setLocalTitle(value);
    setTitleDirty(true);
  }, []);

  const handleSaveTitle = useCallback(async () => {
    const nextTitle = localTitle.trim();
    if (!onSaveChatTitle || !nextTitle) return;
    analyticsService.trackEvent('chat_title_save_clicked', {
      session_id: displaySessionId,
      title_length: nextTitle.length,
    });
    try {
      await onSaveChatTitle(nextTitle);
      analyticsService.trackEvent('chat_title_save_succeeded', {
        session_id: displaySessionId,
      });
      setTitleDirty(false);
    } catch (error) {
      analyticsService.trackEvent('chat_title_save_failed', {
        session_id: displaySessionId,
        error_message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }, [displaySessionId, localTitle, onSaveChatTitle]);

  const handleAutoApproveChange = (nextValue: boolean) => {
    onAutoApproveChange(nextValue);
  };

  const toolApprovalMode = useProviderSettingsStore(state => state.toolApprovalMode);
  const setToolApprovalMode = useProviderSettingsStore(state => state.setToolApprovalMode);

  const approvalModeValue = useMemo(() => {
    if (autoApproveTools) {
      return 'approve-all';
    }
    return toolApprovalMode === 'all' ? 'manual' : 'read_only';
  }, [autoApproveTools, toolApprovalMode]);

  const handleApprovalModeChange = useCallback(
    (value: string) => {
      analyticsService.trackEvent('chat_approval_mode_changed', {
        session_id: displaySessionId,
        approval_mode: value,
        read_only_enabled: value === 'read_only' ? 1 : 0,
        autopilot_enabled: value === 'approve-all' ? 1 : 0,
      });
      if (value === 'approve-all') {
        handleAutoApproveChange(true);
        return;
      }
      handleAutoApproveChange(false);
      if (value === 'manual') {
        void setToolApprovalMode('all');
        return;
      }
      void setToolApprovalMode('read_only');
    },
    [displaySessionId, handleAutoApproveChange, setToolApprovalMode]
  );

  const [chatProvider, setChatProvider] = useState<Provider | null>(
    sessionProviderSettings?.chatProvider ?? null
  );
  const [chatModel, setChatModel] = useState(sessionProviderSettings?.chatModel ?? '');
  const [providerDirty, setProviderDirty] = useState(false);
  const [providerSaving, setProviderSaving] = useState(false);
  const [providerError, setProviderError] = useState<string | null>(null);

  useEffect(() => {
    if (providerDirty) return;
    setChatProvider(sessionProviderSettings?.chatProvider ?? null);
    setChatModel(sessionProviderSettings?.chatModel ?? '');
  }, [providerDirty, sessionProviderSettings]);

  const availableProviders = useMemo(() => Object.keys(PROVIDER_MODELS) as Provider[], []);

  const chatModelSuggestions = useMemo(
    () => getProviderModels(chatProvider).map(model => model.id),
    [chatProvider]
  );
  const handleChatProviderChange = (value: string) => {
    const nextProvider = (value || null) as Provider | null;
    analyticsService.trackEvent('chat_provider_selector_changed', {
      session_id: displaySessionId,
      target: 'chat_provider',
      value: nextProvider ?? '',
    });
    setChatProvider(nextProvider);
    setProviderDirty(true);
    setProviderError(null);
    if (!chatModel.trim()) {
      const fallback =
        getDefaultModelForProvider(nextProvider ?? undefined) ?? chatModelSuggestions[0];
      if (fallback) {
        setChatModel(fallback);
      }
    }
  };

  const handleChatModelBlur = useCallback(() => {
    const value = chatModel.trim();
    analyticsService.trackEvent('chat_provider_model_changed', {
      session_id: displaySessionId,
      target: 'chat_model',
      value: value || undefined,
    });
  }, [chatModel, displaySessionId]);

  const handleProviderSave = async () => {
    if (!onProviderSettingsChange) return;
    analyticsService.trackEvent('chat_provider_settings_save_clicked', {
      session_id: displaySessionId,
      chat_provider: chatProvider ?? undefined,
      chat_model: chatModel.trim() || undefined,
      vision_provider: sessionProviderSettings?.visionProvider ?? undefined,
      vision_model: sessionProviderSettings?.visionModel ?? undefined,
    });
    setProviderSaving(true);
    setProviderError(null);
    try {
      await onProviderSettingsChange({
        chatProvider: chatProvider ?? undefined,
        chatModel: chatModel.trim() || undefined,
        // Preserve existing vision settings when hidden in the session dialog.
        visionProvider: sessionProviderSettings?.visionProvider ?? undefined,
        visionModel: sessionProviderSettings?.visionModel ?? undefined,
      });
      analyticsService.trackEvent('chat_provider_settings_save_succeeded', {
        session_id: displaySessionId,
      });
      setProviderDirty(false);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : t('chat.dialogErrors.failedUpdateProviderSettings');
      analyticsService.trackEvent('chat_provider_settings_save_failed', {
        session_id: displaySessionId,
        error_message: message,
      });
      setProviderError(message);
    } finally {
      setProviderSaving(false);
    }
  };

  return (
    <div className="space-y-3 text-xs sm:text-sm text-slate-200">
      {/* Chat name field */}
      {onSaveChatTitle ? (
        <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2 flex items-center gap-2">
          <span className="text-[11px] sm:text-xs text-slate-400 shrink-0">
            {t('common.sessionSettings.chatName')}
          </span>
          <input
            type="text"
            value={localTitle}
            onChange={e => handleTitleChange(e.target.value)}
            onFocus={() => {
              analyticsService.trackEvent('chat_title_edit_started', {
                session_id: displaySessionId,
              });
            }}
            disabled={renameSaving}
            placeholder={t('common.sessionSettings.namePlaceholder')}
            className="flex-1 rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-[11px] sm:text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 disabled:opacity-60"
          />
          {titleDirty && localTitle.trim() ? (
            <button
              type="button"
              onClick={() => void handleSaveTitle()}
              disabled={renameSaving}
              className="rounded-md bg-sky-600 px-2.5 py-1.5 text-[11px] sm:text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
            >
              {renameSaving ? t('common.sessionSettings.saving') : t('common.sessionSettings.save')}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Compact session info */}
      <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 overflow-hidden">
        {/* Agent + Version row */}
        <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800/50">
          <span className="text-[11px] sm:text-xs text-slate-400">
            {t('common.sessionSettings.agent')}
          </span>
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-cyan-400" />
            <span className="text-sm font-semibold text-slate-100">
              {sessionConfigSummary.agentName ?? t('common.sessionSettings.agent')}
            </span>
            {sessionConfigSummary.agentVersion && (
              <span className="text-[11px] text-slate-500 font-mono">
                v{sessionConfigSummary.agentVersion}
              </span>
            )}
          </div>
        </div>
        {/* Chat AI row */}
        <div className="px-3 py-2 border-b border-slate-800/50">
          <div className="space-y-1.5">
            <span className="text-[11px] sm:text-xs text-slate-400">
              {t('common.sessionSettings.chatAiProvider')}
            </span>
            <div className="flex items-center gap-1.5">
              {(() => {
                const iconProvider =
                  chatProvider ??
                  sessionConfigSummary.providerRaw ??
                  normalizeProviderInput(sessionConfigSummary.provider ?? undefined);
                if (!iconProvider) {
                  return null;
                }
                return (
                  <div className="h-4 w-4 rounded bg-white/90 p-0.5 flex items-center justify-center shrink-0">
                    <img
                      src={getAssetPath(getProviderLogoFile(iconProvider))}
                      alt=""
                      className="h-full w-full object-contain"
                    />
                  </div>
                );
              })()}
              <select
                value={chatProvider ?? ''}
                onChange={event => handleChatProviderChange(event.target.value)}
                disabled={providerSettingsDisabled}
                className="flex-1 min-w-0 appearance-none rounded-md border border-slate-700/70 bg-slate-950/60 px-2 py-1 text-[11px] sm:text-xs text-slate-100 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 disabled:opacity-60 cursor-pointer"
              >
                <option value="">
                  {sessionConfigSummary.provider ?? t('common.sessionSettings.provider')}
                </option>
                {availableProviders.map((provider: Provider) => (
                  <option key={provider} value={provider}>
                    {providerDisplayLabel(provider)}
                  </option>
                ))}
              </select>
            </div>
            <input
              type="text"
              value={chatModel}
              onChange={event => {
                setChatModel(event.target.value);
                setProviderDirty(true);
                setProviderError(null);
              }}
              onBlur={handleChatModelBlur}
              disabled={providerSettingsDisabled || !chatProvider}
              placeholder={sessionConfigSummary.model ?? t('agents.model')}
              list={chatProvider ? `chat-model-options-${chatProvider}` : undefined}
              className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2 py-1 text-[11px] sm:text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 disabled:opacity-60"
            />
            {chatProvider && chatModelSuggestions.length > 0 ? (
              <datalist id={`chat-model-options-${chatProvider}`}>
                {chatModelSuggestions.map((model: string) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            ) : null}
          </div>
        </div>
        {/* Provider save row (only shown when dirty) */}
        {providerDirty && (
          <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800/50">
            {providerError ? (
              <span className="text-[11px] text-rose-300">{providerError}</span>
            ) : providerSettingsDisabled ? (
              <span className="text-[11px] text-slate-500">
                {resolvedProviderSettingsDisabledReason}
              </span>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => void handleProviderSave()}
              disabled={providerSettingsDisabled || providerSaving || !onProviderSettingsChange}
              className="rounded-md bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
            >
              {providerSaving
                ? t('common.sessionSettings.saving')
                : t('common.sessionSettings.save')}
            </button>
          </div>
        )}
        {/* Approval Mode row */}
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-800/50">
          <span className="text-[11px] sm:text-xs text-slate-400 shrink-0">
            {t('common.sessionSettings.approvalMode')}
          </span>
          <div className="relative inline-flex items-center">
            <select
              value={approvalModeValue}
              onChange={e => handleApprovalModeChange(e.target.value)}
              className={`z-0 appearance-none rounded-md border bg-slate-900 px-2.5 py-1 pr-7 text-[11px] sm:text-xs font-medium text-white transition focus:outline-none focus:ring-1 ${
                autoApproveTools
                  ? 'border-sky-500/50 focus:ring-sky-500/50'
                  : 'border-slate-700/70 focus:border-slate-600 focus:ring-slate-500/50'
              }`}
            >
              <option value="approve-all" className="bg-slate-900 text-slate-100">
                {t('common.sessionSettings.approveAll')}
              </option>
              <option value="read_only" className="bg-slate-900 text-slate-100">
                {t('common.sessionSettings.perToolConfig')}
              </option>
              <option value="manual" className="text-slate-900">
                {t('common.sessionSettings.manual')}
              </option>
            </select>
            <ChevronDown
              size={14}
              className="pointer-events-none absolute right-2 top-1/2 z-10 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
          </div>
        </div>
        {/* Session ID row */}
        <div className="flex items-center justify-between gap-2 px-3 py-2">
          <span className="text-[11px] sm:text-xs text-slate-400 shrink-0">
            {t('common.sessionSettings.sessionId')}
          </span>
          <div className="flex items-center gap-1 min-w-0">
            <code className="font-mono text-[11px] sm:text-xs text-slate-100 truncate sm:whitespace-nowrap">
              {displaySessionId}
            </code>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard
                  .writeText(displaySessionId)
                  .then(() => {
                    analyticsService.trackEvent('chat_session_id_copied', {
                      session_id: displaySessionId,
                    });
                  })
                  .catch(error => {
                    analyticsService.trackEvent('chat_session_id_copy_failed', {
                      session_id: displaySessionId,
                      error_message: error instanceof Error ? error.message : String(error),
                    });
                  });
              }}
              className="shrink-0 text-slate-400 hover:text-sky-400 transition-colors p-1"
              title={t('common.sessionSettings.copySessionId')}
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
