import { useTypedTranslation } from '@/i18n';

import React from 'react';

import type {
  AgentAsset,
  AgentExamplePhrase,
  AgentSecurityConfig,
  AvatarTraitItem,
  ImportSource,
  Provider,
} from '@aglit-ai/types';
import { getProviderModels, getVisionModels, providerDisplayLabel } from '@aglit-ai/types';
import { Building, Building2, ChevronDown, ExternalLink, Plus, Users, X } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { Agent } from '../../../../stores/agentStore';
import { useProviderSettingsStore } from '../../../../stores/providerSettingsStore';
import { useSettingsStore } from '../../../../stores/settingsStore';
import { getAssetPath } from '../../../../utils/assets';
import {
  getDefaultModelForProvider,
  getDefaultVisionModelForProvider,
} from '../../../../utils/providerSettings';
import { AgentSecurity } from '../shared/AgentSecurity';
import { AgentVersions } from '../shared/AgentVersions';
import { AvatarTraitsSection } from '../shared/AvatarTraitsSection';
import { WakeWordUpsellDialog } from '../shared/WakeWordUpsellDialog';

/** Dialog showing import source details */
function ImportSourceDialog({
  isOpen,
  onClose,
  importSource,
}: {
  isOpen: boolean;
  onClose: () => void;
  importSource: ImportSource;
}) {
  const { t } = useTypedTranslation();

  if (!isOpen) return null;

  const formatDate = (isoDate: string) => {
    try {
      return new Date(isoDate).toLocaleString();
    } catch {
      return isoDate;
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="mx-4 w-full max-w-md rounded-2xl border border-slate-700/60 bg-slate-900 p-6 shadow-xl">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold text-slate-100">
            {t('agents.details.importSource')}
          </h3>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-500 mb-1">
              {t('agents.details.importedAt')}
            </label>
            <p className="text-sm text-slate-300">
              {importSource.importedAt
                ? formatDate(importSource.importedAt)
                : t('common.status.unknown')}
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-500 mb-1">
              {t('agents.details.originalAgentId')}
            </label>
            <p className="text-sm text-slate-300 font-mono break-all">{importSource.agentId}</p>
          </div>

          {importSource.sourceUrl && (
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-500 mb-1">
                {t('agents.details.sourceUrl')}
              </label>
              <a
                href={importSource.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-sky-400 hover:text-sky-300 break-all"
              >
                {importSource.sourceUrl}
                <ExternalLink size={14} />
              </a>
            </div>
          )}
        </div>

        <div className="mt-6 flex justify-end">
          <button
            onClick={onClose}
            className="rounded-xl border border-slate-700/60 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 transition-colors"
          >
            {t('common.action.close')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Imported pill badge - shows import source when clicked */
function ImportedPill({
  importSource,
  onShowDetails,
}: {
  importSource: ImportSource;
  onShowDetails: () => void;
}) {
  const { t } = useTypedTranslation();
  return (
    <button
      onClick={onShowDetails}
      className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-950/30 px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-wide text-amber-300 hover:bg-amber-950/50 hover:border-amber-500/70 transition-colors cursor-pointer"
      title={t('agents.detailsTab.importedPillTitle', {
        source: importSource.sourceUrl || t('agents.detailsTab.externalSource'),
      })}
    >
      <ExternalLink size={10} />
      {t('agents.detailsTab.imported')}
    </button>
  );
}

function ManagedScopePills({ labels }: { labels: string[] }) {
  const iconForLabel = (label: string) => {
    if (label.startsWith('Company ')) {
      return <Building2 size={10} />;
    }
    if (label.startsWith('Org ')) {
      return <Building size={10} />;
    }
    if (label.startsWith('Team ')) {
      return <Users size={10} />;
    }
    return null;
  };

  return (
    <div className="inline-flex flex-wrap items-center gap-1">
      {labels.map(label => (
        <span
          key={label}
          className="inline-flex items-center gap-1 rounded-full border border-cyan-500/50 bg-cyan-950/30 px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-wide text-cyan-200"
        >
          {iconForLabel(label)}
          {label}
        </span>
      ))}
    </div>
  );
}

const getManagedScopeLabels = (item: Agent): string[] => {
  const managedSource =
    (item as any)?.managedSource && typeof (item as any).managedSource === 'object'
      ? ((item as any).managedSource as Record<string, unknown>)
      : null;

  const importSource =
    (item as any)?.importSource && typeof (item as any).importSource === 'object'
      ? ((item as any).importSource as Record<string, unknown>)
      : null;

  const sourceUrl =
    (typeof managedSource?.sourceUrl === 'string' && managedSource.sourceUrl.trim()) ||
    (typeof importSource?.sourceUrl === 'string' && importSource.sourceUrl.trim()) ||
    '';

  const parseParam = (key: string): string | undefined => {
    if (!sourceUrl) {
      return undefined;
    }
    try {
      const value = new URL(sourceUrl).searchParams.get(key)?.trim();
      return value || undefined;
    } catch {
      const queryIndex = sourceUrl.indexOf('?');
      if (queryIndex < 0) {
        return undefined;
      }
      const value = new URLSearchParams(sourceUrl.slice(queryIndex + 1)).get(key)?.trim();
      return value || undefined;
    }
  };

  const companyName =
    (typeof managedSource?.companyName === 'string' && managedSource.companyName.trim()) ||
    parseParam('companyName');
  const companyId =
    (typeof managedSource?.companyId === 'string' && managedSource.companyId.trim()) ||
    parseParam('companyId');
  const organizationName =
    (typeof managedSource?.organizationName === 'string' &&
      managedSource.organizationName.trim()) ||
    parseParam('organizationName');
  const organizationId =
    (typeof managedSource?.organizationId === 'string' && managedSource.organizationId.trim()) ||
    parseParam('organizationId');
  const teamName =
    (typeof managedSource?.teamName === 'string' && managedSource.teamName.trim()) ||
    parseParam('teamName');
  const teamId =
    (typeof managedSource?.teamId === 'string' && managedSource.teamId.trim()) ||
    parseParam('teamId');

  const labels: string[] = [];
  if (companyName || companyId) {
    labels.push(`Company ${companyName || companyId}`);
  }
  if (organizationName || organizationId) {
    labels.push(`Org ${organizationName || organizationId}`);
  }
  if (teamName || teamId) {
    labels.push(`Team ${teamName || teamId}`);
  }
  return labels;
};

const isStoreImportSource = (item: Agent): boolean => {
  const sourceUrl = (item.importSource?.sourceUrl || '').trim();
  if (!sourceUrl) {
    return false;
  }
  try {
    return new URL(sourceUrl).host.toLowerCase() === 'store.aglit.ai';
  } catch {
    return sourceUrl.toLowerCase().includes('store.aglit.ai/');
  }
};

interface AgentDetailsFormData {
  name: string;
  systemPrompt: string;
  shortDescription: string;
  picture: string;
  categories: string[];
  startDirectory: string;
  examplePhrases: AgentExamplePhrase[];
  introductionPhrases: string[];
  fillerPhrases: string[];
  wakeWords: string[];
  avatarEmotions: AvatarTraitItem[];
  avatarActions: AvatarTraitItem[];
  assets: AgentAsset[];
  chatProvider: 'system' | Provider;
  chatModel: string;
  visionProvider: 'system' | Provider;
  visionModel: string;
  avatarPath: string;
}

interface DetailsTabProps {
  item: Agent;
  readOnly?: boolean;
  formData: AgentDetailsFormData;
  onFormChange: (
    field: string,
    value: string | string[] | AgentExamplePhrase[] | AgentAsset[] | AvatarTraitItem[]
  ) => void;
  onSave: () => void;
  onRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';
  onSystemPromptChange: (systemPrompt: string) => void;
  systemChatProvider: Provider;
  systemVisionProvider: Provider;
  systemAvatarEmotions: readonly string[];
  systemAvatarActions: readonly string[];
  onSecurityConfigChange: (config: AgentSecurityConfig) => void;
  onSecuritySave: () => void;
  onSecurityRevert: () => void;
  securitySaveStatus: 'idle' | 'saving' | 'saved';
  securityConfigOverride?: AgentSecurityConfig | null;
}

export function DetailsTab({
  item,
  readOnly,
  formData,
  onFormChange,
  onSave: _onSave,
  onRevert: _onRevert,
  saveStatus: _saveStatus,
  onSystemPromptChange: _onSystemPromptChange,
  systemChatProvider,
  systemVisionProvider,
  systemAvatarEmotions,
  systemAvatarActions,
  onSecurityConfigChange,
  onSecuritySave,
  onSecurityRevert,
  securitySaveStatus,
  securityConfigOverride,
}: DetailsTabProps) {
  const isManagedAgent = readOnly === true;
  const isSystemAgent =
    (Array.isArray(item?.categories) ? item.categories.includes('System') : false) ||
    isManagedAgent;
  const [providerMenuOpen, setProviderMenuOpen] = React.useState(false);
  const [visionProviderMenuOpen, setVisionProviderMenuOpen] = React.useState(false);
  const [chatModelMenuOpen, setChatModelMenuOpen] = React.useState(false);
  const [visionModelMenuOpen, setVisionModelMenuOpen] = React.useState(false);
  const [exampleTagDrafts, setExampleTagDrafts] = React.useState<Record<number, string>>({});
  const [showImportSourceDialog, setShowImportSourceDialog] = React.useState(false);
  const [showWakeWordUpsell, setShowWakeWordUpsell] = React.useState(false);
  const wakeWordUpsellShownRef = React.useRef(false);
  const { t } = useTypedTranslation();
  const { openSettings } = useSettingsStore();
  const wakeWordSummonEnabled = useProviderSettingsStore(state => state.wakeWordSummonEnabled);
  const setWakeWordSummonEnabled = useProviderSettingsStore(
    state => state.setWakeWordSummonEnabled
  );

  // Ensure we have valid system providers with fallbacks
  const effectiveSystemChatProvider: Provider = systemChatProvider || 'claude';
  const effectiveSystemVisionProvider: Provider = systemVisionProvider || 'gemini';

  const [examplePhrasesPage, setExamplePhrasesPage] = React.useState(1);
  const EXAMPLE_PHRASES_PER_PAGE = 5;

  // Get effective providers for models
  const effectiveChatProvider =
    formData.chatProvider === 'system' || !formData.chatProvider
      ? effectiveSystemChatProvider
      : formData.chatProvider;
  const effectiveVisionProvider =
    formData.visionProvider === 'system' || !formData.visionProvider
      ? effectiveSystemVisionProvider
      : formData.visionProvider;

  // Get default models
  const defaultChatModel = getDefaultModelForProvider(effectiveChatProvider);
  const defaultVisionModel = getDefaultVisionModelForProvider(effectiveVisionProvider);
  const managedLabels = React.useMemo(() => getManagedScopeLabels(item), [item]);

  // Display values for model dropdowns
  const chatModelDisplayValue =
    formData.chatModel || defaultChatModel || t('agents.detailsTab.systemDefault');
  const visionModelDisplayValue =
    formData.visionModel || defaultVisionModel || t('agents.detailsTab.systemDefault');

  const maybeShowWakeWordUpsell = React.useCallback(() => {
    if (wakeWordSummonEnabled || wakeWordUpsellShownRef.current) return;
    wakeWordUpsellShownRef.current = true;
    setShowWakeWordUpsell(true);
  }, [wakeWordSummonEnabled]);

  const getProviderIcon = (provider: Provider): string => {
    const iconMap: Record<Provider, string> = {
      claude: 'anthropic.png',
      codex: 'chat-gpt.png',
      gemini: 'google.png',
      qwen: 'qwen.png',
      ollama: 'ollama.png',
      mock: 'chat-gpt.png',
      custom: 'logo.png',
    };
    return getAssetPath(iconMap[provider] || 'chat-gpt.png');
  };

  const getProviderLabel = (
    provider: 'system' | Provider | undefined,
    useVision = false
  ): string => {
    if (!provider || provider === 'system') {
      const labelMap: Record<Provider, string> = {
        claude: 'Anthropic',
        codex: 'OpenAI',
        gemini: 'Google',
        qwen: 'Qwen',
        ollama: 'Ollama',
        mock: 'Mock',
        custom: 'Custom',
      };
      const systemProv = useVision ? effectiveSystemVisionProvider : effectiveSystemChatProvider;
      return labelMap[systemProv] || providerDisplayLabel(systemProv);
    }
    const labelMap: Record<Provider, string> = {
      claude: 'Anthropic',
      codex: 'OpenAI',
      gemini: 'Google',
      qwen: 'Qwen',
      ollama: 'Ollama',
      mock: 'Mock',
      custom: 'Custom',
    };
    return labelMap[provider] || providerDisplayLabel(provider);
  };

  const getAvailableModels = (provider: Provider | 'system', useVision = false): string[] => {
    const effectiveProvider =
      provider === 'system'
        ? useVision
          ? effectiveSystemVisionProvider
          : effectiveSystemChatProvider
        : provider;

    const models = useVision
      ? getVisionModels(effectiveProvider)
      : getProviderModels(effectiveProvider);

    return models.map(m => m.id);
  };

  const createBlankAsset = (): AgentAsset => {
    const generateId = () => {
      if (typeof crypto !== 'undefined' && typeof (crypto as any).randomUUID === 'function') {
        return (crypto as any).randomUUID();
      }
      return `asset_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    };

    return {
      id: generateId(),
      label: '',
      type: 'file',
      uri: '',
      description: '',
    };
  };

  const handleAssetChange = (index: number, updates: Partial<AgentAsset>) => {
    const existing = [...(formData.assets || [])];
    if (!existing[index]) {
      return;
    }
    existing[index] = {
      ...existing[index],
      ...updates,
    };
    onFormChange('assets', existing);
  };

  const handleRemoveAsset = (index: number) => {
    const existing = formData.assets || [];
    const next = existing.filter((_, i) => i !== index);
    onFormChange('assets', next);
  };

  const handleAddAsset = () => {
    const existing = formData.assets || [];
    onFormChange('assets', [...existing, createBlankAsset()]);
  };

  const totalExamplePhrases = (formData.examplePhrases || []).length;
  const totalExamplePhrasePages = Math.max(
    1,
    Math.ceil(totalExamplePhrases / EXAMPLE_PHRASES_PER_PAGE)
  );

  const paginatedExamplePhrases = React.useMemo(() => {
    const phrases = formData.examplePhrases || [];
    const startIndex = (examplePhrasesPage - 1) * EXAMPLE_PHRASES_PER_PAGE;
    const endIndex = startIndex + EXAMPLE_PHRASES_PER_PAGE;
    return phrases.slice(startIndex, endIndex);
  }, [formData.examplePhrases, examplePhrasesPage]);

  React.useEffect(() => {
    if (examplePhrasesPage > totalExamplePhrasePages) {
      setExamplePhrasesPage(totalExamplePhrasePages);
    }
  }, [examplePhrasesPage, totalExamplePhrasePages]);

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title={t('agents.detailsTab.agentOverview.title')}
        description={t('agents.detailsTab.agentOverview.description')}
        titleBadge={
          managedLabels.length > 0 ? (
            <ManagedScopePills labels={managedLabels} />
          ) : item.importSource && isStoreImportSource(item) ? (
            <ImportedPill
              importSource={item.importSource}
              onShowDetails={() => setShowImportSourceDialog(true)}
            />
          ) : undefined
        }
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              {t('agents.name')}
            </label>
            <input
              type="text"
              className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
              value={formData.name}
              onChange={e => onFormChange('name', e.target.value)}
              placeholder={t('agents.detailsTab.agentOverview.placeholders.name')}
              maxLength={50}
              disabled={isSystemAgent}
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              {t('agents.detailsTab.shortDescription')}
            </label>
            <textarea
              className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
              value={formData.shortDescription}
              onChange={e => onFormChange('shortDescription', e.target.value)}
              placeholder={t('agents.detailsTab.agentOverview.placeholders.shortDescription')}
              maxLength={100}
              disabled={isSystemAgent}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                {t('agents.detailsTab.startDirectory')}
              </label>
              <input
                type="text"
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                value={formData.startDirectory}
                onChange={e => onFormChange('startDirectory', e.target.value)}
                placeholder={t('agents.detailsTab.agentOverview.placeholders.startDirectory')}
                disabled={isSystemAgent}
              />
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                {t('agents.detailsTab.categories')}
              </label>
              <input
                type="text"
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                value={formData.categories.join(', ')}
                onChange={e =>
                  onFormChange(
                    'categories',
                    e.target.value
                      .split(',')
                      .map(c => c.trim())
                      .filter(Boolean)
                  )
                }
                placeholder={t('agents.detailsTab.agentOverview.placeholders.categories')}
                disabled={isSystemAgent}
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                {t('agents.detailsTab.chatProvider')}
              </label>
              <div className="relative mt-1">
                <button
                  type="button"
                  onClick={() => !isSystemAgent && setProviderMenuOpen(open => !open)}
                  disabled={isSystemAgent}
                  className="flex w-full items-center justify-between rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="flex items-center gap-2">
                    <img
                      src={
                        formData.chatProvider === 'system'
                          ? getProviderIcon(effectiveSystemChatProvider)
                          : getProviderIcon(formData.chatProvider)
                      }
                      alt={t('agents.detailsTab.providerIconAlt')}
                      className="h-4 w-4 object-contain"
                    />
                    {getProviderLabel(formData.chatProvider, false)}
                  </span>
                  <ChevronDown size={14} className="text-slate-400" />
                </button>
                {providerMenuOpen && !isSystemAgent && (
                  <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-slate-700/60 bg-slate-950/80 shadow-xl">
                    {(
                      [
                        { value: 'system' as const },
                        { value: 'claude' as const },
                        { value: 'codex' as const },
                        { value: 'gemini' as const },
                        { value: 'qwen' as const },
                      ] as const
                    ).map(option => (
                      <button
                        type="button"
                        key={option.value}
                        onClick={() => {
                          onFormChange('chatProvider', option.value);
                          setProviderMenuOpen(false);
                        }}
                        className={`flex w-full items-center gap-2 px-3 py-2 text-sm ${
                          formData.chatProvider === option.value
                            ? 'bg-sky-500/10 text-sky-200'
                            : 'text-slate-200 hover:bg-slate-900/40'
                        }`}
                      >
                        <img
                          src={
                            option.value === 'system'
                              ? getProviderIcon(effectiveSystemChatProvider)
                              : getProviderIcon(option.value)
                          }
                          alt=""
                          className="h-4 w-4 object-contain"
                        />
                        <span>{getProviderLabel(option.value, false)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <p className="mt-2 text-xs text-slate-400">
                {formData.chatProvider === 'system' || isSystemAgent ? (
                  <>
                    {t('agents.detailsTab.uses')}{' '}
                    <button
                      type="button"
                      onClick={() => openSettings('ai')}
                      className="text-sky-400 hover:text-sky-300 hover:underline"
                    >
                      {t('agents.detailsTab.systemDefaultLower')}
                    </button>{' '}
                    ({providerDisplayLabel(effectiveSystemChatProvider)}).
                  </>
                ) : (
                  <>
                    {t('agents.detailsTab.overrides')}{' '}
                    <button
                      type="button"
                      onClick={() => openSettings('ai')}
                      className="text-sky-400 hover:text-sky-300 hover:underline"
                    >
                      {t('agents.detailsTab.systemDefaultLower')}
                    </button>{' '}
                    ({providerDisplayLabel(effectiveSystemChatProvider)}).
                  </>
                )}
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                {t('agents.detailsTab.chatModel')}
              </label>
              <div className="relative mt-1">
                <button
                  type="button"
                  onClick={() => !isSystemAgent && setChatModelMenuOpen(open => !open)}
                  disabled={isSystemAgent}
                  className="flex w-full items-center justify-between rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="truncate">{chatModelDisplayValue}</span>
                  <ChevronDown size={14} className="text-slate-400 flex-shrink-0 ml-2" />
                </button>
                {chatModelMenuOpen && !isSystemAgent && (
                  <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-slate-700/60 bg-slate-950/80 shadow-xl max-h-60 overflow-y-auto">
                    <button
                      type="button"
                      onClick={() => {
                        onFormChange('chatModel', '');
                        setChatModelMenuOpen(false);
                      }}
                      className={`flex w-full items-center px-3 py-2 text-sm ${
                        !formData.chatModel
                          ? 'bg-sky-500/10 text-sky-200'
                          : 'text-slate-200 hover:bg-slate-900/40'
                      }`}
                    >
                      <span>
                        {t('agents.detailsTab.systemDefault')}
                        {defaultChatModel ? ` (${defaultChatModel})` : ''}
                      </span>
                    </button>
                    {getAvailableModels(formData.chatProvider || 'system', false).map(model => (
                      <button
                        type="button"
                        key={model}
                        onClick={() => {
                          onFormChange('chatModel', model);
                          setChatModelMenuOpen(false);
                        }}
                        className={`flex w-full items-center px-3 py-2 text-sm ${
                          formData.chatModel === model
                            ? 'bg-sky-500/10 text-sky-200'
                            : 'text-slate-200 hover:bg-slate-900/40'
                        }`}
                      >
                        <span>{model}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <p className="mt-2 text-xs text-slate-400">
                {!formData.chatModel || formData.chatModel.trim() === ''
                  ? t('agents.detailsTab.usesSystemDefault')
                  : t('agents.detailsTab.overridesSystemDefault')}
              </p>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                {t('agents.detailsTab.visionProvider')}
              </label>
              <div className="relative mt-1">
                <button
                  type="button"
                  onClick={() => !isSystemAgent && setVisionProviderMenuOpen(open => !open)}
                  disabled={isSystemAgent}
                  className="flex w-full items-center justify-between rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="flex items-center gap-2">
                    <img
                      src={
                        formData.visionProvider === 'system'
                          ? getProviderIcon(effectiveSystemVisionProvider)
                          : getProviderIcon(formData.visionProvider)
                      }
                      alt={t('agents.detailsTab.visionProviderIconAlt')}
                      className="h-4 w-4 object-contain"
                    />
                    {getProviderLabel(formData.visionProvider, true)}
                  </span>
                  <ChevronDown size={14} className="text-slate-400" />
                </button>
                {visionProviderMenuOpen && !isSystemAgent && (
                  <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-slate-700/60 bg-slate-950/80 shadow-xl">
                    {(
                      [
                        { value: 'system' as const },
                        { value: 'claude' as const },
                        { value: 'codex' as const },
                        { value: 'gemini' as const },
                        { value: 'qwen' as const },
                      ] as const
                    ).map(option => (
                      <button
                        type="button"
                        key={option.value}
                        onClick={() => {
                          onFormChange('visionProvider', option.value);
                          setVisionProviderMenuOpen(false);
                        }}
                        className={`flex w-full items-center gap-2 px-3 py-2 text-sm ${
                          formData.visionProvider === option.value
                            ? 'bg-sky-500/10 text-sky-200'
                            : 'text-slate-200 hover:bg-slate-900/40'
                        }`}
                      >
                        <img
                          src={
                            option.value === 'system'
                              ? getProviderIcon(effectiveSystemVisionProvider)
                              : getProviderIcon(option.value)
                          }
                          alt=""
                          className="h-4 w-4 object-contain"
                        />
                        <span>{getProviderLabel(option.value, true)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <p className="mt-2 text-xs text-slate-400">
                {formData.visionProvider === 'system' || isSystemAgent ? (
                  <>
                    {t('agents.detailsTab.uses')}{' '}
                    <button
                      type="button"
                      onClick={() => openSettings('ai')}
                      className="text-sky-400 hover:text-sky-300 hover:underline"
                    >
                      {t('agents.detailsTab.systemDefaultLower')}
                    </button>{' '}
                    ({providerDisplayLabel(effectiveSystemVisionProvider)}).
                  </>
                ) : (
                  <>
                    {t('agents.detailsTab.overrides')}{' '}
                    <button
                      type="button"
                      onClick={() => openSettings('ai')}
                      className="text-sky-400 hover:text-sky-300 hover:underline"
                    >
                      {t('agents.detailsTab.systemDefaultLower')}
                    </button>{' '}
                    ({providerDisplayLabel(effectiveSystemVisionProvider)}).
                  </>
                )}
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                {t('agents.detailsTab.visionModel')}
              </label>
              <div className="relative mt-1">
                <button
                  type="button"
                  onClick={() => !isSystemAgent && setVisionModelMenuOpen(open => !open)}
                  disabled={isSystemAgent}
                  className="flex w-full items-center justify-between rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="truncate">{visionModelDisplayValue}</span>
                  <ChevronDown size={14} className="text-slate-400 flex-shrink-0 ml-2" />
                </button>
                {visionModelMenuOpen && !isSystemAgent && (
                  <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-slate-700/60 bg-slate-950/80 shadow-xl max-h-60 overflow-y-auto">
                    <button
                      type="button"
                      onClick={() => {
                        onFormChange('visionModel', '');
                        setVisionModelMenuOpen(false);
                      }}
                      className={`flex w-full items-center px-3 py-2 text-sm ${
                        !formData.visionModel
                          ? 'bg-sky-500/10 text-sky-200'
                          : 'text-slate-200 hover:bg-slate-900/40'
                      }`}
                    >
                      <span>
                        {t('agents.detailsTab.systemDefault')}
                        {defaultVisionModel ? ` (${defaultVisionModel})` : ''}
                      </span>
                    </button>
                    {getAvailableModels(formData.visionProvider || 'system', true).map(model => (
                      <button
                        type="button"
                        key={model}
                        onClick={() => {
                          onFormChange('visionModel', model);
                          setVisionModelMenuOpen(false);
                        }}
                        className={`flex w-full items-center px-3 py-2 text-sm ${
                          formData.visionModel === model
                            ? 'bg-sky-500/10 text-sky-200'
                            : 'text-slate-200 hover:bg-slate-900/40'
                        }`}
                      >
                        <span>{model}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <p className="mt-2 text-xs text-slate-400">
                {!formData.visionModel || formData.visionModel.trim() === ''
                  ? t('agents.detailsTab.usesSystemDefault')
                  : t('agents.detailsTab.overridesSystemDefault')}
              </p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              {t('agents.detailsTab.avatarFile')}
            </label>
            <input
              type="text"
              className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50 font-mono"
              value={formData.avatarPath || ''}
              onChange={e => onFormChange('avatarPath', e.target.value)}
              placeholder={t('agents.detailsTab.avatarFilePlaceholder')}
              disabled={isSystemAgent}
            />
            <p className="mt-2 text-xs text-slate-400">{t('agents.detailsTab.avatarFileHint')}</p>
          </div>
        </div>
      </DetailSectionCard>

      <div className="space-y-2">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            {t('agents.detailsTab.securityProfiles.title')}
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {t('agents.detailsTab.securityProfiles.description')}
          </p>
        </div>
        <AgentSecurity
          agent={item}
          onSecurityConfigChange={onSecurityConfigChange}
          onSave={onSecuritySave}
          onRevert={onSecurityRevert}
          saveStatus={securitySaveStatus}
          securityConfigOverride={securityConfigOverride}
          disabled={isSystemAgent}
        />
      </div>

      <DetailSectionCard
        title={t('agents.detailsTab.assets.title')}
        description={t('agents.detailsTab.assets.description')}
      >
        <div className="space-y-4">
          {(formData.assets || []).length === 0 && (
            <p className="text-xs text-slate-400">
              {isSystemAgent
                ? t('agents.detailsTab.assets.empty.systemAgent')
                : t('agents.detailsTab.assets.empty.userAgent')}
            </p>
          )}

          <div className="space-y-4">
            {(formData.assets || []).map((asset, index) => {
              const isUrl = asset.type === 'url';
              const descriptionValue =
                typeof asset.description === 'string' ? asset.description : '';

              return (
                <div
                  key={asset.id || index}
                  className="rounded-xl border border-slate-700/70 bg-slate-950/50 p-4 shadow-sm"
                >
                  <div className="grid gap-3 sm:grid-cols-[1fr_minmax(120px,140px)] sm:items-end">
                    <div>
                      <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                        {t('agents.detailsTab.assets.fields.label')}
                      </label>
                      <input
                        type="text"
                        className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                        value={asset.label}
                        onChange={e => handleAssetChange(index, { label: e.target.value })}
                        placeholder={t('agents.detailsTab.assets.placeholders.label')}
                        disabled={isSystemAgent}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                        {t('agents.detailsTab.assets.fields.type')}
                      </label>
                      <select
                        className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                        value={asset.type}
                        onChange={e =>
                          handleAssetChange(index, { type: e.target.value as AgentAsset['type'] })
                        }
                        disabled={isSystemAgent}
                      >
                        <option value="file">{t('agents.detailsTab.assets.types.file')}</option>
                        <option value="url">{t('agents.detailsTab.assets.types.url')}</option>
                      </select>
                    </div>
                  </div>

                  <div className="mt-3">
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      {isUrl
                        ? t('agents.detailsTab.assets.fields.url')
                        : t('agents.detailsTab.assets.fields.filePath')}
                    </label>
                    <input
                      type="text"
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                      value={asset.uri}
                      onChange={e => handleAssetChange(index, { uri: e.target.value })}
                      placeholder={
                        isUrl
                          ? t('agents.detailsTab.assets.placeholders.url')
                          : t('agents.detailsTab.assets.placeholders.filePath')
                      }
                      disabled={isSystemAgent}
                    />
                  </div>

                  <div className="mt-3">
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      {t('agents.detailsTab.assets.fields.description')}
                    </label>
                    <textarea
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                      value={descriptionValue}
                      onChange={e => handleAssetChange(index, { description: e.target.value })}
                      placeholder={t('agents.detailsTab.assets.placeholders.description')}
                      rows={2}
                      disabled={isSystemAgent}
                    />
                  </div>

                  {!isSystemAgent && (
                    <div className="mt-3 flex justify-end">
                      <button
                        type="button"
                        onClick={() => handleRemoveAsset(index)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700/60 px-3 py-1.5 text-xs text-slate-300 hover:text-red-400 hover:border-red-500"
                      >
                        <X size={14} />
                        {t('agents.detailsTab.assets.removeAsset')}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {!isSystemAgent && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleAddAsset}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700/60 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-900/40"
              >
                <Plus size={14} />
                {t('agents.detailsTab.assets.addAsset')}
              </button>
            </div>
          )}
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title={t('agents.detailsTab.examplePhrases.title')}
        description={t('agents.detailsTab.examplePhrases.description')}
      >
        <div className="space-y-4">
          {(formData.examplePhrases || []).length === 0 && (
            <p className="text-xs text-slate-400">{t('agents.detailsTab.examplePhrases.empty')}</p>
          )}

          {(formData.examplePhrases || []).length > 0 && (
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>
                Showing{' '}
                <span className="font-medium text-slate-200">
                  {Math.min(
                    (examplePhrasesPage - 1) * EXAMPLE_PHRASES_PER_PAGE + 1,
                    totalExamplePhrases
                  )}{' '}
                  - {Math.min(examplePhrasesPage * EXAMPLE_PHRASES_PER_PAGE, totalExamplePhrases)}
                </span>{' '}
                {t('agents.detailsTab.examplePhrases.of')}{' '}
                <span className="font-medium text-slate-200">{totalExamplePhrases}</span>{' '}
                {totalExamplePhrases === 1
                  ? t('agents.detailsTab.examplePhrases.phraseSingular')
                  : t('agents.detailsTab.examplePhrases.phrasePlural')}
              </span>

              {totalExamplePhrasePages > 1 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={examplePhrasesPage === 1}
                    onClick={() => setExamplePhrasesPage(page => Math.max(1, page - 1))}
                    className="rounded-lg border border-slate-700/60 px-2 py-1 text-xs text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-900/40"
                  >
                    {t('common.action.previous')}
                  </button>
                  <span className="tabular-nums">
                    {t('agents.detailsTab.examplePhrases.pageOf', {
                      page: examplePhrasesPage,
                      total: totalExamplePhrasePages,
                    })}
                  </span>
                  <button
                    type="button"
                    disabled={examplePhrasesPage === totalExamplePhrasePages}
                    onClick={() =>
                      setExamplePhrasesPage(page => Math.min(totalExamplePhrasePages, page + 1))
                    }
                    className="rounded-lg border border-slate-700/60 px-2 py-1 text-xs text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-900/40"
                  >
                    {t('common.action.next')}
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="space-y-2">
            {paginatedExamplePhrases.map((phraseEntry, pageIndex) => {
              const globalIndex = (examplePhrasesPage - 1) * EXAMPLE_PHRASES_PER_PAGE + pageIndex;
              const phrase = phraseEntry?.phrase || '';
              const tagsValue = Array.isArray(phraseEntry?.tags) ? phraseEntry.tags.join(', ') : '';
              const tagsInputValue = exampleTagDrafts[globalIndex] ?? tagsValue;
              return (
                <div
                  key={globalIndex}
                  className="flex flex-col gap-2 rounded-xl border border-slate-800/70 bg-slate-950/40 p-2 sm:flex-row sm:items-center"
                >
                  <div className="w-full sm:flex-1">
                    <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      {t('agents.detailsTab.examplePhrases.fields.prompt')}
                    </label>
                    <input
                      type="text"
                      className="w-full rounded-lg border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm"
                      value={phrase}
                      onChange={e => {
                        const newPhrases = [...(formData.examplePhrases || [])];
                        newPhrases[globalIndex] = {
                          ...newPhrases[globalIndex],
                          phrase: e.target.value,
                        };
                        onFormChange('examplePhrases', newPhrases);
                      }}
                      placeholder={t('agents.detailsTab.examplePhrases.placeholders.prompt')}
                    />
                  </div>
                  <div className="w-full sm:w-44">
                    <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      {t('agents.detailsTab.examplePhrases.fields.tags')}
                    </label>
                    <input
                      type="text"
                      className="w-full rounded-lg border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-xs text-slate-100"
                      value={tagsInputValue}
                      onChange={e => {
                        const rawInput = e.target.value;
                        setExampleTagDrafts(prev => ({
                          ...prev,
                          [globalIndex]: rawInput,
                        }));

                        const raw = rawInput
                          .split(',')
                          .map(tag => tag.trim())
                          .filter(Boolean);
                        const newPhrases = [...(formData.examplePhrases || [])];
                        newPhrases[globalIndex] = {
                          ...newPhrases[globalIndex],
                          tags: raw,
                        };
                        onFormChange('examplePhrases', newPhrases);
                      }}
                      onBlur={() => {
                        const normalized = (formData.examplePhrases?.[globalIndex]?.tags || [])
                          .filter((tag): tag is string => typeof tag === 'string')
                          .join(', ');
                        setExampleTagDrafts(prev => ({
                          ...prev,
                          [globalIndex]: normalized,
                        }));
                      }}
                      placeholder={t('agents.detailsTab.examplePhrases.placeholders.tags')}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const newPhrases = (formData.examplePhrases || []).filter(
                        (_, i) => i !== globalIndex
                      );
                      onFormChange('examplePhrases', newPhrases);
                      setExampleTagDrafts(prev => {
                        const next: Record<number, string> = {};
                        Object.entries(prev).forEach(([key, value]) => {
                          const index = Number(key);
                          if (!Number.isFinite(index) || index === globalIndex) {
                            return;
                          }
                          next[index > globalIndex ? index - 1 : index] = value;
                        });
                        return next;
                      });
                    }}
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center self-end rounded-lg border border-slate-700/60 text-slate-300 hover:text-red-400 disabled:opacity-50 disabled:cursor-not-allowed sm:self-auto"
                    title={t('agents.detailsTab.removePhraseTitle')}
                  >
                    <X size={14} />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={() => {
                const newPhrases = [...(formData.examplePhrases || []), { phrase: '', tags: [] }];
                onFormChange('examplePhrases', newPhrases);
                setExamplePhrasesPage(totalExamplePhrasePages);
              }}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-700/60 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-900/40"
            >
              <Plus size={14} /> {t('agents.detailsTab.examplePhrases.add')}
            </button>
          </div>
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title={t('agents.detailsTab.introductionPhrases.title')}
        description={t('agents.detailsTab.introductionPhrases.description')}
      >
        <div className="space-y-4">
          {(formData.introductionPhrases || []).length === 0 && (
            <p className="text-xs text-slate-400">
              {isSystemAgent
                ? t('agents.detailsTab.introductionPhrases.empty.systemAgent')
                : t('agents.detailsTab.introductionPhrases.empty.userAgent')}
            </p>
          )}

          <div className="space-y-2">
            {(formData.introductionPhrases || []).map((phrase, index) => (
              <div key={index} className="flex items-center gap-2">
                <input
                  type="text"
                  className="flex-1 rounded-lg border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm"
                  value={phrase}
                  onChange={e => {
                    const newPhrases = [...(formData.introductionPhrases || [])];
                    newPhrases[index] = e.target.value;
                    onFormChange('introductionPhrases', newPhrases);
                  }}
                  placeholder={t('agents.detailsTab.introductionPhrases.placeholder')}
                  disabled={isSystemAgent}
                />
                {!isSystemAgent && (
                  <button
                    type="button"
                    onClick={() => {
                      const newPhrases = (formData.introductionPhrases || []).filter(
                        (_, i) => i !== index
                      );
                      onFormChange('introductionPhrases', newPhrases);
                    }}
                    disabled={isSystemAgent}
                    className="inline-flex items-center justify-center rounded-lg border border-slate-700/60 px-2 py-2 text-slate-300 hover:text-red-400 disabled:opacity-50 disabled:cursor-not-allowed"
                    title={t('agents.detailsTab.removePhraseTitle')}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>

          {!isSystemAgent && (
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() => {
                  const newPhrases = [...(formData.introductionPhrases || []), ''];
                  onFormChange('introductionPhrases', newPhrases);
                }}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700/60 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-900/40"
                disabled={isSystemAgent}
              >
                <Plus size={14} /> {t('agents.detailsTab.introductionPhrases.add')}
              </button>
            </div>
          )}
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title={t('agents.detailsTab.avatarTraits.title')}
        description={t('agents.detailsTab.avatarTraits.description')}
      >
        <div className="space-y-6">
          <AvatarTraitsSection
            title={t('agents.detailsTab.avatarTraits.emotionsTitle')}
            description={t('agents.detailsTab.avatarTraits.emotionsDescription')}
            items={formData.avatarEmotions || []}
            systemDefaults={systemAvatarEmotions}
            onChange={next => onFormChange('avatarEmotions', next)}
            disabled={isSystemAgent}
            addPlaceholder={t('agents.detailsTab.avatarTraits.addEmotionPlaceholder')}
            addLabel={t('agents.detailsTab.avatarTraits.addEmotion')}
          />
          <AvatarTraitsSection
            title={t('agents.detailsTab.avatarTraits.actionsTitle')}
            description={t('agents.detailsTab.avatarTraits.actionsDescription')}
            items={formData.avatarActions || []}
            systemDefaults={systemAvatarActions}
            onChange={next => onFormChange('avatarActions', next)}
            disabled={isSystemAgent}
            addPlaceholder={t('agents.detailsTab.avatarTraits.addActionPlaceholder')}
            addLabel={t('agents.detailsTab.avatarTraits.addAction')}
          />
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title={t('agents.detailsTab.wakeWords.title')}
        description={t('agents.detailsTab.wakeWords.description')}
      >
        <div className="space-y-4">
          {(formData.wakeWords || []).length === 0 && (
            <p className="text-xs text-slate-400">
              {isSystemAgent
                ? t('agents.detailsTab.wakeWords.empty.systemAgent')
                : t('agents.detailsTab.wakeWords.empty.userAgent')}
            </p>
          )}

          <div className="space-y-2">
            {(formData.wakeWords || []).map((phrase, index) => (
              <div key={index} className="flex items-center gap-2">
                <input
                  type="text"
                  className="flex-1 rounded-lg border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm"
                  value={phrase}
                  onChange={e => {
                    const newPhrases = [...(formData.wakeWords || [])];
                    newPhrases[index] = e.target.value;
                    onFormChange('wakeWords', newPhrases);
                  }}
                  onFocus={maybeShowWakeWordUpsell}
                  placeholder={t('agents.detailsTab.wakeWords.placeholder')}
                  disabled={isSystemAgent}
                />
                {!isSystemAgent && (
                  <button
                    type="button"
                    onClick={() => {
                      const newPhrases = (formData.wakeWords || []).filter((_, i) => i !== index);
                      onFormChange('wakeWords', newPhrases);
                    }}
                    disabled={isSystemAgent}
                    className="inline-flex items-center justify-center rounded-lg border border-slate-700/60 px-2 py-2 text-slate-300 hover:text-red-400 disabled:opacity-50 disabled:cursor-not-allowed"
                    title={t('agents.detailsTab.wakeWords.removeTitle')}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>

          {!isSystemAgent && (
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() => {
                  maybeShowWakeWordUpsell();
                  const newPhrases = [...(formData.wakeWords || []), ''];
                  onFormChange('wakeWords', newPhrases);
                }}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700/60 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-900/40"
                disabled={isSystemAgent}
              >
                <Plus size={14} /> {t('agents.detailsTab.wakeWords.add')}
              </button>
            </div>
          )}
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title={t('agents.detailsTab.fillerPhrases.title')}
        description={t('agents.detailsTab.fillerPhrases.description')}
      >
        <div className="space-y-4">
          {(formData.fillerPhrases || []).length === 0 && (
            <p className="text-xs text-slate-400">
              {isSystemAgent
                ? t('agents.detailsTab.fillerPhrases.empty.systemAgent')
                : t('agents.detailsTab.fillerPhrases.empty.userAgent')}
            </p>
          )}

          <div className="space-y-2">
            {(formData.fillerPhrases || []).map((phrase, index) => (
              <div key={index} className="flex items-center gap-2">
                <input
                  type="text"
                  className="flex-1 rounded-lg border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm"
                  value={phrase}
                  onChange={e => {
                    const newPhrases = [...(formData.fillerPhrases || [])];
                    newPhrases[index] = e.target.value;
                    onFormChange('fillerPhrases', newPhrases);
                  }}
                  placeholder={t('agents.detailsTab.fillerPhrases.placeholder')}
                  disabled={isSystemAgent}
                />
                {!isSystemAgent && (
                  <button
                    type="button"
                    onClick={() => {
                      const newPhrases = (formData.fillerPhrases || []).filter(
                        (_, i) => i !== index
                      );
                      onFormChange('fillerPhrases', newPhrases);
                    }}
                    disabled={isSystemAgent}
                    className="inline-flex items-center justify-center rounded-lg border border-slate-700/60 px-2 py-2 text-slate-300 hover:text-red-400 disabled:opacity-50 disabled:cursor-not-allowed"
                    title={t('agents.detailsTab.removePhraseTitle')}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>

          {!isSystemAgent && (
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() => {
                  const newPhrases = [...(formData.fillerPhrases || []), ''];
                  onFormChange('fillerPhrases', newPhrases);
                }}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700/60 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-900/40"
                disabled={isSystemAgent}
              >
                <Plus size={14} /> {t('agents.detailsTab.fillerPhrases.add')}
              </button>
            </div>
          )}
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title={t('agents.systemPrompt')}
        description={t('agents.detailsTab.systemPromptDescription')}
      >
        <textarea
          className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-3 text-sm text-slate-100 shadow-inner focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
          value={formData.systemPrompt}
          onChange={e => onFormChange('systemPrompt', e.target.value)}
          placeholder={t('agents.detailsTab.systemPromptPlaceholder')}
          disabled={isSystemAgent}
          rows={8}
        />
      </DetailSectionCard>

      <DetailSectionCard
        title={t('agents.detailsTab.versionHistory.title')}
        description={t('agents.detailsTab.versionHistory.description')}
      >
        <AgentVersions agent={item} />
      </DetailSectionCard>

      <WakeWordUpsellDialog
        isOpen={showWakeWordUpsell}
        onClose={() => setShowWakeWordUpsell(false)}
        onEnable={() => {
          void setWakeWordSummonEnabled(true);
          setShowWakeWordUpsell(false);
        }}
        onOpenSettings={() => {
          setShowWakeWordUpsell(false);
          openSettings('system');
        }}
      />

      {/* Import Source Dialog */}
      {item.importSource && (
        <ImportSourceDialog
          isOpen={showImportSourceDialog}
          onClose={() => setShowImportSourceDialog(false)}
          importSource={item.importSource}
        />
      )}
    </div>
  );
}
