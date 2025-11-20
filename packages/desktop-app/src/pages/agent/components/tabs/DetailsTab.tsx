import React from 'react';

import type { AgentAsset, AgentExamplePhrase, Provider } from '@aglit-ai/types';
import { providerDisplayLabel } from '@aglit-ai/types';
import { ChevronDown, Plus, X } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { Agent } from '../../../../stores/agentStore';
import { getAssetPath } from '../../../../utils/assets';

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
  onSave,
  onRevert,
  saveStatus,
  onSystemPromptChange,
  systemProvider,
}: DetailsTabProps) {
  const isSystemAgent = item?.categories?.includes('System') ?? false;
  const hasChanges = true; // TODO: Implement change detection
  const [providerMenuOpen, setProviderMenuOpen] = React.useState(false);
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
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Name
            </label>
            <input
              type="text"
              className="mt-1 w-full rounded-xl border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
              value={formData.name}
              onChange={e => onFormChange('name', e.target.value)}
              placeholder="Enter agent name..."
              maxLength={50}
              disabled={isSystemAgent}
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Short Description
            </label>
            <textarea
              className="mt-1 w-full rounded-xl border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
              value={formData.shortDescription}
              onChange={e => onFormChange('shortDescription', e.target.value)}
              placeholder="Brief description of what this agent does..."
              maxLength={100}
              disabled={isSystemAgent}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Start Directory
              </label>
              <input
                type="text"
                className="mt-1 w-full rounded-xl border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                value={formData.startDirectory}
                onChange={e => onFormChange('startDirectory', e.target.value)}
                placeholder="~/Projects/my-app"
                disabled={isSystemAgent}
              />
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Categories
              </label>
              <input
                type="text"
                className="mt-1 w-full rounded-xl border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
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
              <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Default Provider
              </label>
              <div className="relative mt-1">
                <button
                  type="button"
                  onClick={() => !isSystemAgent && setProviderMenuOpen(open => !open)}
                  disabled={isSystemAgent}
                  className="flex w-full items-center justify-between rounded-xl border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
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
                          : formData.provider === 'mock'
                            ? 'Mock (Dev)'
                            : 'OpenAI'}
                  </span>
                  <ChevronDown size={14} className="text-neutral-400 dark:text-neutral-500" />
                </button>
                {providerMenuOpen && !isSystemAgent && (
                  <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-900 shadow-xl">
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
                      {
                        value: 'mock',
                        label: 'Mock (Dev)',
                        image: getAssetPath('logo.png'),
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
                            ? 'bg-blue-500/10 text-blue-600 dark:text-blue-200'
                            : 'text-neutral-700 hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-800/70'
                        }`}
                      >
                        <img src={option.image} alt="" className="h-4 w-4 object-contain" />
                        <span>{option.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
                {formData.provider === 'system'
                  ? 'Uses the system default provider.'
                  : `Overrides system default (${providerDisplayLabel(systemProvider)}).`}
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Default Model
              </label>
              <input
                type="text"
                className="mt-1 w-full rounded-xl border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                value={formData.model}
                onChange={e => onFormChange('model', e.target.value)}
                placeholder="e.g. gemini-pro"
                disabled={isSystemAgent}
              />
              <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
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
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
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
                  className="rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900/40 p-4 shadow-sm"
                >
                  <div className="grid gap-3 sm:grid-cols-[1fr_minmax(120px,140px)] sm:items-end">
                    <div>
                      <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                        Label
                      </label>
                      <input
                        type="text"
                        className="mt-1 w-full rounded-xl border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                        value={asset.label}
                        onChange={e => handleAssetChange(index, { label: e.target.value })}
                        placeholder="Design Brief"
                        disabled={isSystemAgent}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                        Type
                      </label>
                      <select
                        className="mt-1 w-full rounded-xl border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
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
                    <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                      {isUrl ? 'URL' : 'File Path'}
                    </label>
                    <input
                      type="text"
                      className="mt-1 w-full rounded-xl border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                      value={asset.uri}
                      onChange={e => handleAssetChange(index, { uri: e.target.value })}
                      placeholder={isUrl ? 'https://example.com/handbook' : '~/Projects/brief.pdf'}
                      disabled={isSystemAgent}
                    />
                  </div>

                  <div className="mt-3">
                    <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                      Description
                    </label>
                    <textarea
                      className="mt-1 w-full rounded-xl border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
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
                        className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 dark:border-neutral-600 px-3 py-1.5 text-xs text-neutral-600 dark:text-neutral-300 hover:text-red-500 hover:border-red-400"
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
                className="inline-flex items-center gap-2 rounded-xl border border-neutral-300 dark:border-neutral-600 px-3 py-1.5 text-sm text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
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
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              {isSystemAgent
                ? 'System agents do not expose example phrases.'
                : 'No example phrases yet. Add one to help teammates launch this agent quickly.'}
            </p>
          )}

          {(formData.examplePhrases || []).length > 0 && (
            <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
              <span>
                Showing{' '}
                <span className="font-medium text-neutral-700 dark:text-neutral-200">
                  {Math.min(
                    (examplePhrasesPage - 1) * EXAMPLE_PHRASES_PER_PAGE + 1,
                    totalExamplePhrases
                  )}{' '}
                  - {Math.min(examplePhrasesPage * EXAMPLE_PHRASES_PER_PAGE, totalExamplePhrases)}
                </span>{' '}
                of{' '}
                <span className="font-medium text-neutral-700 dark:text-neutral-200">
                  {totalExamplePhrases}
                </span>{' '}
                example {totalExamplePhrases === 1 ? 'phrase' : 'phrases'}
              </span>

              {totalExamplePhrasePages > 1 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={examplePhrasesPage === 1}
                    onClick={() => setExamplePhrasesPage(page => Math.max(1, page - 1))}
                    className="rounded-lg border border-neutral-300 dark:border-neutral-600 px-2 py-1 text-xs disabled:opacity-40 disabled:cursor-not-allowed hover:bg-neutral-100 dark:hover:bg-neutral-800"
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
                    className="rounded-lg border border-neutral-300 dark:border-neutral-600 px-2 py-1 text-xs disabled:opacity-40 disabled:cursor-not-allowed hover:bg-neutral-100 dark:hover:bg-neutral-800"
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
                      className="flex-1 rounded-lg border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm"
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
                        className="inline-flex items-center justify-center rounded-lg border border-neutral-300 dark:border-neutral-600 px-2 py-2 text-neutral-500 hover:text-red-500 disabled:opacity-50 disabled:cursor-not-allowed"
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
                className="inline-flex items-center gap-2 rounded-xl border border-neutral-300 dark:border-neutral-600 px-3 py-1.5 text-sm text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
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
          className="mt-1 w-full rounded-xl border border-neutral-300 bg-white px-3 py-3 text-sm text-neutral-900 shadow-inner focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
          value={formData.systemPrompt}
          onChange={e => onFormChange('systemPrompt', e.target.value)}
          placeholder="Describe what this agent does, its purpose, and how it should behave..."
          disabled={isSystemAgent}
          rows={8}
        />
      </DetailSectionCard>
    </div>
  );
}
