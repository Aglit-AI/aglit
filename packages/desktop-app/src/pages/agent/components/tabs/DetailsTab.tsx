import type { AgentExamplePhrase } from '@aglit-ai/types';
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
}

interface DetailsTabProps {
  item: Agent;
  formData: AgentDetailsFormData;
  onFormChange: (field: string, value: string | string[] | AgentExamplePhrase[]) => void;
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
                          const newPhrases = (formData.examplePhrases || []).filter((_, i) => i !== index);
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
                  <label className="inline-flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400 ml-1" title="Mark safe example phrases to auto-run on click.">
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

      <DetailSectionCard title="System Prompt" description="Define the behavior and responsibilities of this agent.">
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
