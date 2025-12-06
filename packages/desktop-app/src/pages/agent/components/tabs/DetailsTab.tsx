import React from 'react';

import type { AgentAsset, AgentExamplePhrase, ImportSource, Provider } from '@aglit-ai/types';
import { providerDisplayLabel } from '@aglit-ai/types';
import { ChevronDown, ExternalLink, Plus, X } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { Agent } from '../../../../stores/agentStore';
import { AgentVersions } from '../shared/AgentVersions';
import { useSettingsStore } from '../../../../stores/settingsStore';
import { getAssetPath } from '../../../../utils/assets';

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
          <h3 className="text-lg font-semibold text-slate-100">Import Source</h3>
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
              Imported At
            </label>
            <p className="text-sm text-slate-300">{formatDate(importSource.importedAt)}</p>
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-500 mb-1">
              Original Agent ID
            </label>
            <p className="text-sm text-slate-300 font-mono break-all">{importSource.agentId}</p>
          </div>

          {importSource.sourceUrl && (
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-500 mb-1">
                Source URL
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
            Close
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
  return (
    <button
      onClick={onShowDetails}
      className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-950/30 px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-wide text-amber-300 hover:bg-amber-950/50 hover:border-amber-500/70 transition-colors cursor-pointer"
      title={`Imported from ${importSource.sourceUrl || 'external source'}`}
    >
      <ExternalLink size={10} />
      Imported
    </button>
  );
}

interface AgentDetailsFormData {
  name: string;
  systemPrompt: string;
  shortDescription: string;
  picture: string;
  categories: string[];
  startDirectory: string;
  examplePhrases: AgentExamplePhrase[];
  assets: AgentAsset[];
  provider: 'system' | Provider;
  model: string;
}

interface DetailsTabProps {
  item: Agent;
  formData: AgentDetailsFormData;
  onFormChange: (
    field: string,
    value: string | string[] | AgentExamplePhrase[] | AgentAsset[]
  ) => void;
  onSave: () => void;
  onRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';
  onSystemPromptChange: (systemPrompt: string) => void;
  systemProvider: Provider;
}

export function DetailsTab({
  item,
  formData,
  onFormChange,
  onSave: _onSave,
  onRevert: _onRevert,
  saveStatus: _saveStatus,
  onSystemPromptChange: _onSystemPromptChange,
  systemProvider,
}: DetailsTabProps) {
  const isSystemAgent = item?.categories?.includes('System') ?? false;
  const [providerMenuOpen, setProviderMenuOpen] = React.useState(false);
  const [showImportSourceDialog, setShowImportSourceDialog] = React.useState(false);
  const { openSettings } = useSettingsStore();

  // System agents always use system default; other agents use system default if provider is 'system'
  const isUsingSystemDefault = isSystemAgent || formData.provider === 'system';
  const [examplePhrasesPage, setExamplePhrasesPage] = React.useState(1);
  const EXAMPLE_PHRASES_PER_PAGE = 5;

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
        title="Agent Overview"
        description="Update how teammates discover and launch this agent."
      >
        <div className="space-y-4">
          <div>
            <div className="flex items-center gap-2">
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                Name
              </label>
              {item.importSource && (
                <ImportedPill
                  importSource={item.importSource}
                  onShowDetails={() => setShowImportSourceDialog(true)}
                />
              )}
            </div>
            <input
              type="text"
              className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
              value={formData.name}
              onChange={e => onFormChange('name', e.target.value)}
              placeholder="Enter agent name..."
              maxLength={50}
              disabled={isSystemAgent}
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              Short Description
            </label>
            <textarea
              className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
              value={formData.shortDescription}
              onChange={e => onFormChange('shortDescription', e.target.value)}
              placeholder="Brief description of what this agent does..."
              maxLength={100}
              disabled={isSystemAgent}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                Start Directory
              </label>
              <input
                type="text"
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                value={formData.startDirectory}
                onChange={e => onFormChange('startDirectory', e.target.value)}
                placeholder="~/Projects/my-app"
                disabled={isSystemAgent}
              />
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                Categories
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
                placeholder="Support, Development"
                disabled={isSystemAgent}
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                Provider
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
                        formData.provider === 'system'
                          ? getAssetPath(
                              systemProvider === 'claude'
                                ? 'anthropic.png'
                                : systemProvider === 'gemini'
                                  ? 'google.png'
                                  : 'chat-gpt.png'
                            )
                          : getAssetPath(
                              formData.provider === 'claude'
                                ? 'anthropic.png'
                                : formData.provider === 'gemini'
                                  ? 'google.png'
                                  : 'chat-gpt.png'
                            )
                      }
                      alt="Provider"
                      className="h-4 w-4 object-contain"
                    />
                    {formData.provider === 'system'
                      ? `System Default (${providerDisplayLabel(systemProvider)})`
                      : formData.provider === 'claude'
                        ? 'Anthropic'
                        : formData.provider === 'gemini'
                          ? 'Google'
                          : formData.provider === 'qwen'
                            ? 'Qwen'
                            : 'OpenAI'}
                  </span>
                  <ChevronDown size={14} className="text-slate-400" />
                </button>
                {providerMenuOpen && !isSystemAgent && (
                  <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-slate-700/60 bg-slate-950/80 shadow-xl">
                    {[
                      {
                        value: 'system',
                        label: `System Default (${providerDisplayLabel(systemProvider)})`,
                        image: getAssetPath(
                          systemProvider === 'claude'
                            ? 'anthropic.png'
                            : systemProvider === 'gemini'
                              ? 'google.png'
                              : 'chat-gpt.png'
                        ),
                      },
                      {
                        value: 'claude',
                        label: 'Anthropic',
                        image: getAssetPath('anthropic.png'),
                      },
                      {
                        value: 'codex',
                        label: 'OpenAI',
                        image: getAssetPath('chat-gpt.png'),
                      },
                      {
                        value: 'gemini',
                        label: 'Google',
                        image: getAssetPath('google.png'),
                      },
                      {
                        value: 'qwen',
                        label: 'Qwen',
                        image: getAssetPath('qwen.png'),
                      },
                    ].map(option => (
                      <button
                        type="button"
                        key={option.value}
                        onClick={() => {
                          onFormChange('provider', option.value);
                          setProviderMenuOpen(false);
                        }}
                        className={`flex w-full items-center gap-2 px-3 py-2 text-sm ${
                          formData.provider === option.value
                            ? 'bg-sky-500/10 text-sky-200'
                            : 'text-slate-200 hover:bg-slate-900/40'
                        }`}
                      >
                        <img src={option.image} alt="" className="h-4 w-4 object-contain" />
                        <span>{option.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <p className="mt-2 text-xs text-slate-400">
                {isUsingSystemDefault ? (
                  <>
                    Uses{' '}
                    <button
                      type="button"
                      onClick={() => openSettings('system')}
                      className="text-sky-400 hover:text-sky-300 hover:underline"
                    >
                      system default
                    </button>{' '}
                    ({providerDisplayLabel(systemProvider)}).
                  </>
                ) : (
                  <>
                    Overrides{' '}
                    <button
                      type="button"
                      onClick={() => openSettings('system')}
                      className="text-sky-400 hover:text-sky-300 hover:underline"
                    >
                      system default
                    </button>{' '}
                    ({providerDisplayLabel(systemProvider)}).
                  </>
                )}
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                Model
              </label>
              <input
                type="text"
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                value={formData.model}
                onChange={e => onFormChange('model', e.target.value)}
                placeholder="e.g. gemini-pro"
                disabled={isSystemAgent}
              />
              <p className="mt-2 text-xs text-slate-400">
                Leave blank to let the provider choose its standard model.
              </p>
            </div>
          </div>
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title="Assets"
        description="Provide files or URLs that the agent should reference when it starts working. Include a short description so the model knows how to use each asset."
      >
        <div className="space-y-4">
          {(formData.assets || []).length === 0 && (
            <p className="text-xs text-slate-400">
              {isSystemAgent
                ? 'System agents ship without editable assets.'
                : 'Attach relevant files or URLs so the agent can reference them in its initial prompt.'}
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
                        Label
                      </label>
                      <input
                        type="text"
                        className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                        value={asset.label}
                        onChange={e => handleAssetChange(index, { label: e.target.value })}
                        placeholder="Design Brief"
                        disabled={isSystemAgent}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                        Type
                      </label>
                      <select
                        className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                        value={asset.type}
                        onChange={e =>
                          handleAssetChange(index, { type: e.target.value as AgentAsset['type'] })
                        }
                        disabled={isSystemAgent}
                      >
                        <option value="file">File</option>
                        <option value="url">URL</option>
                      </select>
                    </div>
                  </div>

                  <div className="mt-3">
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      {isUrl ? 'URL' : 'File Path'}
                    </label>
                    <input
                      type="text"
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                      value={asset.uri}
                      onChange={e => handleAssetChange(index, { uri: e.target.value })}
                      placeholder={isUrl ? 'https://example.com/handbook' : '~/Projects/brief.pdf'}
                      disabled={isSystemAgent}
                    />
                  </div>

                  <div className="mt-3">
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      Description
                    </label>
                    <textarea
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                      value={descriptionValue}
                      onChange={e => handleAssetChange(index, { description: e.target.value })}
                      placeholder="Explain how this asset should be used."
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
                        Remove asset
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
                Add asset
              </button>
            </div>
          )}
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title="Example Phrases"
        description="Provide ready-made prompts so teammates can launch the agent quickly."
      >
        <div className="space-y-4">
          {(formData.examplePhrases || []).length === 0 && (
            <p className="text-xs text-slate-400">
              {isSystemAgent
                ? 'System agents do not expose example phrases.'
                : 'No example phrases yet. Add one to help teammates launch this agent quickly.'}
            </p>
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
                of <span className="font-medium text-slate-200">{totalExamplePhrases}</span> example{' '}
                {totalExamplePhrases === 1 ? 'phrase' : 'phrases'}
              </span>

              {totalExamplePhrasePages > 1 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={examplePhrasesPage === 1}
                    onClick={() => setExamplePhrasesPage(page => Math.max(1, page - 1))}
                    className="rounded-lg border border-slate-700/60 px-2 py-1 text-xs text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-900/40"
                  >
                    Prev
                  </button>
                  <span className="tabular-nums">
                    Page {examplePhrasesPage} of {totalExamplePhrasePages}
                  </span>
                  <button
                    type="button"
                    disabled={examplePhrasesPage === totalExamplePhrasePages}
                    onClick={() =>
                      setExamplePhrasesPage(page => Math.min(totalExamplePhrasePages, page + 1))
                    }
                    className="rounded-lg border border-slate-700/60 px-2 py-1 text-xs text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-900/40"
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="space-y-2">
            {paginatedExamplePhrases.map((phraseEntry, pageIndex) => {
              const globalIndex = (examplePhrasesPage - 1) * EXAMPLE_PHRASES_PER_PAGE + pageIndex;
              const phrase = phraseEntry?.phrase || '';
              return (
                <div key={globalIndex} className="space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      className="flex-1 rounded-lg border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm"
                      value={phrase}
                      onChange={e => {
                        const newPhrases = [...(formData.examplePhrases || [])];
                        newPhrases[globalIndex] = {
                          ...newPhrases[globalIndex],
                          phrase: e.target.value,
                        };
                        onFormChange('examplePhrases', newPhrases);
                      }}
                      placeholder="Enter an example prompt..."
                      disabled={isSystemAgent}
                    />
                    {!isSystemAgent && (
                      <button
                        type="button"
                        onClick={() => {
                          const newPhrases = (formData.examplePhrases || []).filter(
                            (_, i) => i !== globalIndex
                          );
                          onFormChange('examplePhrases', newPhrases);
                        }}
                        disabled={isSystemAgent}
                        className="inline-flex items-center justify-center rounded-lg border border-slate-700/60 px-2 py-2 text-slate-300 hover:text-red-400 disabled:opacity-50 disabled:cursor-not-allowed"
                        title="Remove phrase"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {!isSystemAgent && (
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() => {
                  const newPhrases = [...(formData.examplePhrases || []), { phrase: '' }];
                  onFormChange('examplePhrases', newPhrases);
                  setExamplePhrasesPage(totalExamplePhrasePages);
                }}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700/60 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-900/40"
                disabled={isSystemAgent}
              >
                <Plus size={14} /> Add example phrase
              </button>
            </div>
          )}
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title="System Prompt"
        description="Define the behavior and responsibilities of this agent."
      >
        <textarea
          className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-3 text-sm text-slate-100 shadow-inner focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
          value={formData.systemPrompt}
          onChange={e => onFormChange('systemPrompt', e.target.value)}
          placeholder="Describe what this agent does, its purpose, and how it should behave..."
          disabled={isSystemAgent}
          rows={8}
        />
      </DetailSectionCard>

      <DetailSectionCard
        title="Version History"
        description="Review previous drafts of this agent and compare changes between versions."
      >
        <AgentVersions agent={item} />
      </DetailSectionCard>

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
