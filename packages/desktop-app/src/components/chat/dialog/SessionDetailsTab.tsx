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
import { Bot, UserPlus, Zap } from 'lucide-react';

import analyticsService from '../../../analytics';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { getAssetPath } from '../../../utils/assets';
import { getDefaultModelForProvider } from '../../../utils/providerSettings';
import { GlassSelectMenu } from '../../shared/GlassSelectMenu';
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
  teamEnergy?: TeamEnergySummary | null;
}

export interface TeamEnergyWindowSummary {
  label: string;
  usedPercent?: number | null;
  remainingLabel?: string | null;
  resetLabel?: string | null;
}

export interface TeamEnergySummary {
  poolName?: string | null;
  allocatedLabel?: string | null;
  fiveHour?: TeamEnergyWindowSummary | null;
  weekly?: TeamEnergyWindowSummary | null;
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
    return toolApprovalMode === 'all' ? 'manual' : toolApprovalMode;
  }, [autoApproveTools, toolApprovalMode]);

  const handleApprovalModeChange = useCallback(
    (value: string) => {
      analyticsService.trackEvent('chat_approval_mode_changed', {
        session_id: displaySessionId,
        approval_mode: value,
        read_only_enabled: value === 'read_only' ? 1 : 0,
        intelligent_enabled: value === 'intelligent' ? 1 : 0,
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
      if (value === 'read_only' || value === 'intelligent' || value === 'none') {
        void setToolApprovalMode(value);
      }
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
  const [hireDialogOpen, setHireDialogOpen] = useState(false);

  useEffect(() => {
    if (providerDirty) return;
    setChatProvider(sessionProviderSettings?.chatProvider ?? null);
    setChatModel(sessionProviderSettings?.chatModel ?? '');
  }, [providerDirty, sessionProviderSettings]);

  const availableProviders = useMemo(() => Object.keys(PROVIDER_MODELS) as Provider[], []);
  const providerOptions = useMemo(
    () =>
      availableProviders.map(provider => ({
        value: provider,
        label: providerDisplayLabel(provider),
        icon: (
          <span className="flex h-5 w-5 items-center justify-center rounded-md bg-white/90 p-0.5 shadow-sm">
            <img
              src={getAssetPath(getProviderLogoFile(provider))}
              alt=""
              className="h-full w-full object-contain"
            />
          </span>
        ),
      })),
    [availableProviders]
  );
  const approvalModeOptions = useMemo(
    () => [
      {
        value: 'approve-all',
        label: t('common.sessionSettings.approveAll'),
      },
      {
        value: 'intelligent',
        label: t('common.sessionSettings.intelligent'),
      },
      {
        value: 'read_only',
        label: t('common.sessionSettings.perToolConfig'),
      },
      {
        value: 'manual',
        label: t('common.sessionSettings.manual'),
      },
    ],
    [t]
  );

  const chatModelSuggestions = useMemo(
    () => getProviderModels(chatProvider).map(model => model.id),
    [chatProvider]
  );
  const handleChatProviderChange = (nextProvider: Provider) => {
    analyticsService.trackEvent('chat_provider_selector_changed', {
      session_id: displaySessionId,
      target: 'chat_provider',
      value: nextProvider ?? '',
    });
    setChatProvider(nextProvider);
    setProviderDirty(true);
    setProviderError(null);
    if (!chatModel.trim()) {
      const nextProviderModels = getProviderModels(nextProvider).map(model => model.id);
      const fallback =
        getDefaultModelForProvider(nextProvider ?? undefined) ?? nextProviderModels[0];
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

  const teamEnergy = sessionConfigSummary.teamEnergy ?? null;
  const teamEnergyWindows: TeamEnergyWindowSummary[] = [
    teamEnergy?.fiveHour ?? {
      label: '5 hour',
      usedPercent: null,
      remainingLabel: 'Shared pool',
      resetLabel: null,
    },
    teamEnergy?.weekly ?? {
      label: 'Weekly',
      usedPercent: null,
      remainingLabel: 'Shared pool',
      resetLabel: null,
    },
  ];
  const allocatedLabel = teamEnergy?.allocatedLabel?.trim() || '1 team share';
  const poolName = teamEnergy?.poolName?.trim() || 'Default team pool';

  const formatPercent = (value: number | null | undefined): string =>
    typeof value === 'number' && Number.isFinite(value)
      ? `${Math.max(0, Math.min(100, Math.round(value)))}%`
      : 'Pending';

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
            <GlassSelectMenu
              value={chatProvider}
              options={providerOptions}
              onChange={handleChatProviderChange}
              disabled={providerSettingsDisabled}
              ariaLabel={t('common.sessionSettings.chatAiProvider')}
              placeholder={sessionConfigSummary.provider ?? t('common.sessionSettings.provider')}
              buttonClassName="w-full text-[11px] sm:text-xs"
              renderValue={selectedOption => {
                const iconProvider =
                  chatProvider ??
                  sessionConfigSummary.providerRaw ??
                  normalizeProviderInput(sessionConfigSummary.provider ?? undefined);
                return (
                  <span className="flex min-w-0 items-center gap-2">
                    {iconProvider ? (
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-white/90 p-0.5 shadow-sm">
                        <img
                          src={getAssetPath(getProviderLogoFile(iconProvider))}
                          alt=""
                          className="h-full w-full object-contain"
                        />
                      </span>
                    ) : null}
                    <span className="truncate">
                      {selectedOption?.label ??
                        sessionConfigSummary.provider ??
                        t('common.sessionSettings.provider')}
                    </span>
                  </span>
                );
              }}
            />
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
          <GlassSelectMenu
            value={approvalModeValue}
            options={approvalModeOptions}
            onChange={handleApprovalModeChange}
            ariaLabel={t('common.sessionSettings.approvalMode')}
            align="end"
            buttonClassName={`min-w-[11rem] justify-between px-2.5 py-1 text-[11px] sm:text-xs font-medium ${
              autoApproveTools ? 'border-sky-400/30 bg-sky-400/10 text-sky-50' : 'text-white'
            }`}
          />
        </div>
        {/* Team Energy row */}
        <div className="border-b border-slate-800/50 px-3 py-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-amber-300/20 bg-amber-300/10 text-amber-200">
                  <Zap className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold uppercase tracking-normal text-amber-100/90">
                    Team Energy
                  </div>
                  <div className="truncate text-[11px] text-slate-400">
                    {poolName} - {allocatedLabel}
                  </div>
                </div>
              </div>
              <p className="max-w-xl text-[11px] leading-5 text-slate-400">
                This employee uses shared team energy. You can get more energy by hiring more
                employees.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                analyticsService.trackEvent('team_energy_hire_clicked', {
                  session_id: displaySessionId,
                });
                setHireDialogOpen(true);
              }}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-amber-300/25 bg-amber-300/10 px-2.5 py-1.5 text-[11px] font-semibold text-amber-50 transition hover:bg-amber-300/15"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Hire
            </button>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {teamEnergyWindows.map(window => {
              const percentLabel = formatPercent(window.usedPercent);
              const progress =
                typeof window.usedPercent === 'number' && Number.isFinite(window.usedPercent)
                  ? Math.max(0, Math.min(100, window.usedPercent))
                  : 0;
              return (
                <div
                  key={window.label}
                  className="rounded-md border border-slate-800/70 bg-slate-950/50 px-2.5 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-200">{window.label}</span>
                    <span className="text-[11px] text-slate-400">{percentLabel} used</span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-amber-300"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-slate-500">
                    <span className="truncate">{window.remainingLabel ?? 'Shared pool'}</span>
                    {window.resetLabel ? (
                      <span className="shrink-0">{window.resetLabel}</span>
                    ) : null}
                  </div>
                </div>
              );
            })}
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
      {hireDialogOpen ? (
        <div className="fixed inset-0 z-[100020] flex items-center justify-center bg-slate-950/70 px-4">
          <div className="w-full max-w-sm rounded-lg border border-slate-700 bg-slate-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">Hire more employees</h3>
                <p className="mt-0.5 text-[11px] text-slate-400">Add capacity to {poolName}.</p>
              </div>
              <button
                type="button"
                onClick={() => setHireDialogOpen(false)}
                className="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                aria-label="Close hire dialog"
              >
                x
              </button>
            </div>
            <div className="space-y-3 px-4 py-4 text-xs text-slate-300">
              <p>
                Each employee contributes more shared team energy to the pool. The 5 hour and weekly
                limits will increase as the team grows.
              </p>
              <div className="rounded-md border border-slate-800 bg-slate-950/60 px-3 py-2">
                <div className="text-[11px] font-semibold text-slate-200">Coming next</div>
                <div className="mt-1 text-[11px] leading-5 text-slate-400">
                  Plan selection, checkout, and automatic pool allocation.
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-800 px-4 py-3">
              <button
                type="button"
                onClick={() => setHireDialogOpen(false)}
                className="rounded-md px-3 py-1.5 text-[11px] font-semibold text-slate-300 transition hover:bg-slate-800 hover:text-slate-100"
              >
                Close
              </button>
              <button
                type="button"
                disabled
                className="rounded-md bg-amber-300 px-3 py-1.5 text-[11px] font-semibold text-slate-950 opacity-60"
              >
                Hire employee
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
});
