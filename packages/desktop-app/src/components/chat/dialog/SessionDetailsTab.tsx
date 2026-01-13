import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import type { Provider, ProviderModelSettings } from '@aglit-ai/types';
import {
  PROVIDER_MODELS,
  getProviderLogoFile,
  getProviderModels,
  getVisionModels,
  providerDisplayLabel,
} from '@aglit-ai/types';
import { Bot, Download } from 'lucide-react';

import { getAssetPath } from '../../../utils/assets';
import {
  getDefaultModelForProvider,
  getDefaultVisionModelForProvider,
} from '../../../utils/providerSettings';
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
  providerSettingsDisabledReason = 'Stop the session before changing providers.',
}: SessionDetailsTabProps) {
  const { t } = useTypedTranslation();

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
    if (!onSaveChatTitle || !localTitle.trim()) return;
    await onSaveChatTitle(localTitle.trim());
    setTitleDirty(false);
  }, [onSaveChatTitle, localTitle]);

  const handleAutoApproveChange = (nextValue: boolean) => {
    onAutoApproveChange(nextValue);
  };

  const [chatProvider, setChatProvider] = useState<Provider | null>(
    sessionProviderSettings?.chatProvider ?? null
  );
  const [chatModel, setChatModel] = useState(sessionProviderSettings?.chatModel ?? '');
  const [visionProvider, setVisionProvider] = useState<Provider | null>(
    sessionProviderSettings?.visionProvider ?? null
  );
  const [visionModel, setVisionModel] = useState(sessionProviderSettings?.visionModel ?? '');
  const [providerDirty, setProviderDirty] = useState(false);
  const [providerSaving, setProviderSaving] = useState(false);
  const [providerError, setProviderError] = useState<string | null>(null);

  useEffect(() => {
    if (providerDirty) return;
    setChatProvider(sessionProviderSettings?.chatProvider ?? null);
    setChatModel(sessionProviderSettings?.chatModel ?? '');
    setVisionProvider(sessionProviderSettings?.visionProvider ?? null);
    setVisionModel(sessionProviderSettings?.visionModel ?? '');
  }, [providerDirty, sessionProviderSettings]);

  const availableProviders = useMemo(() => Object.keys(PROVIDER_MODELS) as Provider[], []);

  const chatModelSuggestions = useMemo(
    () => getProviderModels(chatProvider).map(model => model.id),
    [chatProvider]
  );
  const visionModelSuggestions = useMemo(
    () => getVisionModels(visionProvider).map(model => model.id),
    [visionProvider]
  );

  const handleChatProviderChange = (value: string) => {
    const nextProvider = (value || null) as Provider | null;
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

  const handleVisionProviderChange = (value: string) => {
    const nextProvider = (value || null) as Provider | null;
    setVisionProvider(nextProvider);
    setProviderDirty(true);
    setProviderError(null);
    if (!visionModel.trim()) {
      const fallback =
        getDefaultVisionModelForProvider(nextProvider ?? undefined) ?? visionModelSuggestions[0];
      if (fallback) {
        setVisionModel(fallback);
      }
    }
  };

  const handleProviderSave = async () => {
    if (!onProviderSettingsChange) return;
    setProviderSaving(true);
    setProviderError(null);
    try {
      await onProviderSettingsChange({
        chatProvider: chatProvider ?? undefined,
        chatModel: chatModel.trim() || undefined,
        visionProvider: visionProvider ?? undefined,
        visionModel: visionModel.trim() || undefined,
      });
      setProviderDirty(false);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to update provider settings.';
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
        {/* Provider + Model row */}
        <div className="flex flex-col border-b border-slate-800/50">
          <div className="flex items-start justify-between px-3 py-2">
            <span className="text-[11px] sm:text-xs text-slate-400">
              {t('common.sessionSettings.chatAiProvider')}
            </span>
            <div className="flex items-start gap-2 text-left text-right justify-end w-full max-w-[260px]">
              {sessionConfigSummary.providerRaw && (
                <div className="mt-0.5 h-4 w-4 rounded bg-white/90 p-0.5 flex items-center justify-center">
                  <img
                    src={getAssetPath(getProviderLogoFile(sessionConfigSummary.providerRaw))}
                    alt={sessionConfigSummary.provider ?? t('common.sessionSettings.provider')}
                    className="h-full w-full object-contain"
                  />
                </div>
              )}
              <div className="flex flex-col items-end gap-0.5 max-w-[220px]">
                <span className="text-xs sm:text-sm font-semibold text-slate-100 leading-tight">
                  {sessionConfigSummary.provider ?? t('common.sessionSettings.unknown')}
                </span>
                <span className="text-[11px] sm:text-xs text-slate-300 truncate w-full text-right">
                  {sessionConfigSummary.model ?? t('common.sessionSettings.notRecorded')}
                </span>
              </div>
            </div>
          </div>
          <div className="flex items-start justify-between px-3 py-2">
            <span className="text-[11px] sm:text-xs text-slate-400">
              {t('common.sessionSettings.visionAiProvider')}
            </span>
            <div className="flex items-start gap-2 text-left text-right justify-end w-full max-w-[260px]">
              {sessionConfigSummary.visionProviderRaw && (
                <div className="mt-0.5 h-4 w-4 rounded bg-white/90 p-0.5 flex items-center justify-center">
                  <img
                    src={getAssetPath(getProviderLogoFile(sessionConfigSummary.visionProviderRaw))}
                    alt={
                      sessionConfigSummary.visionProvider ??
                      t('common.sessionSettings.visionProvider')
                    }
                    className="h-full w-full object-contain"
                  />
                </div>
              )}
              <div className="flex flex-col items-end gap-0.5 max-w-[220px]">
                <span className="text-xs sm:text-sm font-semibold text-slate-100 leading-tight">
                  {sessionConfigSummary.visionProvider ?? t('common.sessionSettings.unknown')}
                </span>
                <span className="text-[11px] sm:text-xs text-slate-300 truncate w-full text-right">
                  {sessionConfigSummary.visionModel ?? t('common.sessionSettings.notRecorded')}
                </span>
              </div>
            </div>
          </div>
        </div>
        {/* Approval Mode row */}
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-800/50">
          <span className="text-[11px] sm:text-xs text-slate-400 shrink-0">
            {t('common.sessionSettings.approvalMode')}
          </span>
          <select
            value={autoApproveTools ? 'approve-all' : 'per-tool'}
            onChange={e => handleAutoApproveChange(e.target.value === 'approve-all')}
            className={`appearance-none rounded-md border px-2.5 py-1 text-[11px] sm:text-xs font-medium transition focus:outline-none focus:ring-1 ${
              autoApproveTools
                ? 'border-sky-500/50 bg-slate-800 text-slate-100 focus:ring-sky-500/50'
                : 'border-slate-700/70 bg-slate-900 text-slate-300 focus:border-slate-600 focus:ring-slate-500/50'
            }`}
          >
            <option value="approve-all" className="text-slate-900">
              {t('common.sessionSettings.approveAll')}
            </option>
            <option value="per-tool" className="text-slate-900">
              {t('common.sessionSettings.perToolConfig')}
            </option>
          </select>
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
                navigator.clipboard.writeText(displaySessionId);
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

      <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-3 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[11px] sm:text-xs text-slate-400">
            {t('common.sessionSettings.chatAiProvider')} /{' '}
            {t('common.sessionSettings.visionAiProvider')}
          </div>
          {providerSettingsDisabled ? (
            <span className="text-[11px] text-slate-500">{providerSettingsDisabledReason}</span>
          ) : null}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <div className="text-[11px] sm:text-xs text-slate-400">Chat provider</div>
            <select
              value={chatProvider ?? ''}
              onChange={event => handleChatProviderChange(event.target.value)}
              disabled={providerSettingsDisabled}
              className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-[11px] sm:text-xs text-slate-100 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 disabled:opacity-60"
            >
              <option value="">Use default</option>
              {availableProviders.map((provider: Provider) => (
                <option key={provider} value={provider}>
                  {providerDisplayLabel(provider)}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={chatModel}
              onChange={event => {
                setChatModel(event.target.value);
                setProviderDirty(true);
                setProviderError(null);
              }}
              disabled={providerSettingsDisabled || !chatProvider}
              placeholder="Model"
              list={chatProvider ? `chat-model-options-${chatProvider}` : undefined}
              className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-[11px] sm:text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 disabled:opacity-60"
            />
            {chatProvider && chatModelSuggestions.length > 0 ? (
              <datalist id={`chat-model-options-${chatProvider}`}>
                {chatModelSuggestions.map((model: string) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            ) : null}
          </div>
          <div className="space-y-2">
            <div className="text-[11px] sm:text-xs text-slate-400">Vision provider</div>
            <select
              value={visionProvider ?? ''}
              onChange={event => handleVisionProviderChange(event.target.value)}
              disabled={providerSettingsDisabled}
              className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-[11px] sm:text-xs text-slate-100 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 disabled:opacity-60"
            >
              <option value="">Use default</option>
              {availableProviders.map((provider: Provider) => (
                <option key={provider} value={provider}>
                  {providerDisplayLabel(provider)}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={visionModel}
              onChange={event => {
                setVisionModel(event.target.value);
                setProviderDirty(true);
                setProviderError(null);
              }}
              disabled={providerSettingsDisabled || !visionProvider}
              placeholder="Vision model"
              list={visionProvider ? `vision-model-options-${visionProvider}` : undefined}
              className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-[11px] sm:text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 disabled:opacity-60"
            />
            {visionProvider && visionModelSuggestions.length > 0 ? (
              <datalist id={`vision-model-options-${visionProvider}`}>
                {visionModelSuggestions.map((model: string) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            ) : null}
          </div>
        </div>
        {providerError ? <div className="text-[11px] text-rose-300">{providerError}</div> : null}
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => void handleProviderSave()}
            disabled={
              providerSettingsDisabled ||
              providerSaving ||
              !providerDirty ||
              !onProviderSettingsChange
            }
            className="rounded-md bg-sky-600 px-3 py-1.5 text-[11px] sm:text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
          >
            {providerSaving ? 'Saving…' : 'Save providers'}
          </button>
        </div>
      </div>
      {/* Download and Delete buttons */}
      <div className="flex flex-wrap sm:flex-row gap-2 mt-1">
        {onCloseResources ? (
          <button
            type="button"
            onClick={onCloseResources}
            disabled={closeResourcesLoading}
            className="inline-flex flex-1 min-w-[140px] items-center justify-center gap-2 rounded-lg border border-slate-700/70 bg-slate-900/70 px-3 py-2 text-xs sm:text-sm font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-white disabled:opacity-60"
          >
            {closeResourcesLoading
              ? t('common.sessionSettings.closing')
              : t('common.sessionSettings.closeResources')}
          </button>
        ) : null}
        {hasExportData ? (
          <button
            type="button"
            onClick={onDownloadExport}
            className="inline-flex flex-1 min-w-[140px] items-center justify-center gap-2 rounded-lg border border-slate-700/70 bg-slate-900/70 px-3 py-2 text-xs sm:text-sm font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-white"
          >
            <Download size={16} />
            {t('common.sessionSettings.download')}
          </button>
        ) : (
          <p className="text-xs sm:text-sm text-slate-400 flex-1">
            {t('common.sessionSettings.noExportData')}
          </p>
        )}
        {onDeleteChat ? (
          <button
            type="button"
            onClick={onDeleteChat}
            disabled={deleteDisabled}
            className="inline-flex flex-1 min-w-[140px] items-center justify-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/10 px-3 py-2 text-xs sm:text-sm font-semibold text-rose-100 transition hover:bg-rose-500/20 disabled:opacity-60"
          >
            {t('common.sessionSettings.delete')}
          </button>
        ) : null}
      </div>
    </div>
  );
});
