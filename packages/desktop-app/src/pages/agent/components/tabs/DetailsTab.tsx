import type { AgentAsset, AgentExamplePhrase } from '@aglit-ai/types';
import { Plus, X } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { Agent } from '../../../../stores/agentStore';

interface AgentDetailsFormData {
  name: string;
  systemPrompt: string;
  shortDescription: string;
  picture: string;
  categories: string[];
  startDirectory: string;
  examplePhrases: AgentExamplePhrase[];
  assets: AgentAsset[];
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
}

export function DetailsTab({
  item,
  formData,
  onFormChange,
  onSave,
  onRevert,
  saveStatus,
  onSystemPromptChange,
}: DetailsTabProps) {
  const hasChanges = true; // TODO: Implement change detection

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
              disabled={item?.isDefault || false}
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
              disabled={item?.isDefault || false}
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
                disabled={item?.isDefault || false}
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
                disabled={item?.isDefault || false}
              />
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
              {item?.isDefault
                ? 'No assets are associated with this agent.'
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
                        disabled={item?.isDefault || false}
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
                        disabled={item?.isDefault || false}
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
                      disabled={item?.isDefault || false}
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
                      disabled={item?.isDefault || false}
                    />
                  </div>

                  {!item?.isDefault && (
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

          {!item?.isDefault && (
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
              {item?.isDefault
                ? 'No example phrases defined for this agent.'
                : 'No example phrases yet. Add one to help teammates launch this agent quickly.'}
            </p>
          )}

          <div className="space-y-2">
            {(formData.examplePhrases || []).map((phraseEntry, index) => {
              const phrase = phraseEntry?.phrase || '';
              const safeForAutoLaunch = Boolean(phraseEntry?.safeForAutoLaunch);
              return (
                <div key={index} className="space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      className="flex-1 rounded-lg border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm"
                      value={phrase}
                      onChange={e => {
                        const newPhrases = [...(formData.examplePhrases || [])];
                        newPhrases[index] = {
                          ...newPhrases[index],
                          phrase: e.target.value,
                        };
                        onFormChange('examplePhrases', newPhrases);
                      }}
                      placeholder="Enter an example prompt..."
                      disabled={item?.isDefault || false}
                    />
                    {!item?.isDefault && (
                      <button
                        type="button"
                        onClick={() => {
                          const newPhrases = (formData.examplePhrases || []).filter(
                            (_, i) => i !== index
                          );
                          onFormChange('examplePhrases', newPhrases);
                        }}
                        disabled={item?.isDefault || false}
                        className="inline-flex items-center justify-center rounded-lg border border-neutral-300 dark:border-neutral-600 px-2 py-2 text-neutral-500 hover:text-red-500 disabled:opacity-50 disabled:cursor-not-allowed"
                        title="Remove phrase"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                  <label
                    className="inline-flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400 ml-1"
                    title="Mark safe example phrases to auto-run on click."
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 rounded border-neutral-300 text-sky-500 focus:ring-sky-500"
                      checked={safeForAutoLaunch}
                      onChange={e => {
                        const newPhrases = [...(formData.examplePhrases || [])];
                        newPhrases[index] = {
                          ...newPhrases[index],
                          phrase,
                          safeForAutoLaunch: e.target.checked,
                        };
                        onFormChange('examplePhrases', newPhrases);
                      }}
                      disabled={item?.isDefault || false}
                    />
                    <span>Enable 1-click launch</span>
                  </label>
                </div>
              );
            })}
          </div>

          {!item?.isDefault && (
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() => {
                  const newPhrases = [
                    ...(formData.examplePhrases || []),
                    { phrase: '', safeForAutoLaunch: false },
                  ];
                  onFormChange('examplePhrases', newPhrases);
                }}
                className="inline-flex items-center gap-2 rounded-xl border border-neutral-300 dark:border-neutral-600 px-3 py-1.5 text-sm text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                disabled={item?.isDefault || false}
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
          disabled={item?.isDefault || false}
          rows={8}
        />
      </DetailSectionCard>
    </div>
  );
}
