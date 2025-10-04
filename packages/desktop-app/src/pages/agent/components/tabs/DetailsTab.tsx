import { Plus, X } from 'lucide-react';
import { typography } from '../../../../components/layouts';
import { Agent } from '../../../../stores/agentStore';
import type { AgentExamplePhrase } from '@aglit-ai/types';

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
    <div className={`${typography.container} bg-neutral-100 dark:bg-neutral-800 min-h-full`}>
      <div className={typography.section}>
        <div>
          {/* Agent Name */}
          <div className="mb-6">
            <h4 className={typography.subsectionHeader}>Agent Name</h4>
            <p className={typography.small}>
              Display name for this agent
            </p>
            <input
              type="text"
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed"
              value={formData.name}
              onChange={e => onFormChange('name', e.target.value)}
              placeholder="Enter agent name..."
              maxLength={50}
              disabled={item?.isDefault || false}
            />
          </div>

          {/* Profile Picture - Commented out for now */}
          {/* <div className="mb-6">
            <h4 className={typography.subsectionHeader}>Profile Picture</h4>
            <p className={typography.small}>
              Upload a profile picture for this agent
            </p>
            <div className="flex items-center gap-3">
              {formData.picture && (
                <div className="w-12 h-12 rounded-full overflow-hidden bg-neutral-100 dark:bg-neutral-700">
                  <img
                    src={formData.picture}
                    alt="Agent profile"
                    className="w-full h-full object-cover"
                    onError={e => {
                      const target = e.target as HTMLImageElement;
                      target.style.display = 'none';
                    }}
                  />
                </div>
              )}
              <div className="flex-1">
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  id="agent-picture-upload"
                  onChange={async e => {
                    const file = e.target.files?.[0];
                    if (file) {
                      const reader = new FileReader();
                      reader.onload = event => {
                        const dataUrl = event.target?.result as string;
                        onFormChange('picture', dataUrl);
                      };
                      reader.readAsDataURL(file);
                    }
                  }}
                />
                <label
                  htmlFor="agent-picture-upload"
                  className="inline-flex items-center px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-xs font-medium text-neutral-700 dark:text-neutral-300 bg-white dark:bg-neutral-800 hover:bg-sky-50/80 dark:hover:bg-slate-800/60 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500 cursor-pointer transition-colors"
                >
                  Choose
                </label>
                {formData.picture && (
                  <button
                    type="button"
                    onClick={() => onFormChange('picture', '')}
                    className="ml-2 text-xs text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-200"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
          </div> */}

          {/* Short Description */}
          <div className="mb-6">
            <h4 className={typography.subsectionHeader}>Short Description</h4>
            <p className={typography.small}>
              Brief summary displayed in the agent header and list
            </p>
            <input
              type="text"
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed"
              value={formData.shortDescription}
              onChange={e => onFormChange('shortDescription', e.target.value)}
              placeholder="Brief description of what this agent does..."
              maxLength={100}
              disabled={item?.isDefault || false}
            />
          </div>

          {/* Example Phrases */}
          <div className="mb-6">
            <h4 className={typography.subsectionHeader}>Example Phrases</h4>
            <p className={typography.small}>
              Sample prompts that demonstrate what this agent can help with
            </p>
            <div className="space-y-2">
              {(formData.examplePhrases || []).length === 0 && (
                <div className="text-sm text-neutral-500 dark:text-neutral-400 italic py-2">
                  {item?.isDefault
                    ? 'No example phrases defined for this agent.'
                    : 'No example phrases yet. Click "Add Example Phrase" to add some.'}
                </div>
              )}
              {(formData.examplePhrases || []).map((phraseEntry, index) => {
                const phrase = phraseEntry?.phrase || '';
                const safeForAutoLaunch = Boolean(phraseEntry?.safeForAutoLaunch);
                return (
                  <div
                    key={index}
                    className="flex flex-col gap-2 rounded-lg border border-neutral-200 dark:border-neutral-700 p-3"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        className="flex-1 px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed"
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
                          className="p-2 text-neutral-400 hover:text-red-600 dark:text-neutral-500 dark:hover:text-red-400 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded transition-colors"
                          title="Remove phrase"
                        >
                          <X size={16} />
                        </button>
                      )}
                    </div>
                    <div className="flex items-center justify-between text-xs text-neutral-600 dark:text-neutral-400">
                      <span className="italic">Mark safe example phrases to auto-run without additional confirmation.</span>
                      <label className="inline-flex items-center gap-2">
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
                        <span>Safe for auto launch</span>
                      </label>
                    </div>
                  </div>
                );
              })}
              {!item?.isDefault && (
                <button
                  type="button"
                  onClick={() => {
                    const newPhrases = [...(formData.examplePhrases || []), { phrase: '', safeForAutoLaunch: false }];
                    onFormChange('examplePhrases', newPhrases);
                  }}
                  className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-sky-600 dark:text-sky-400 hover:text-sky-700 dark:hover:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-900/20 rounded-lg transition-colors"
                >
                  <Plus size={16} />
                  Add Example Phrase
                </button>
              )}
            </div>
          </div>

          {/* System Prompt */}
          <div className="mb-6">
            <h4 className={typography.subsectionHeader}>System Prompt</h4>
            <p className={typography.small}>
              Detailed behavioral instructions for the agent
            </p>
            <textarea
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-xl min-h-[150px] resize-y focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-all shadow-sm hover:shadow-md focus:shadow-lg text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed"
              value={formData.systemPrompt}
              onChange={e => onFormChange('systemPrompt', e.target.value)}
              placeholder="Describe what this agent does, its purpose, and how it should behave..."
              disabled={item?.isDefault || false}
            />
          </div>

          {/* Start Directory */}
          <div className="mb-6">
            <h4 className={typography.subsectionHeader}>Start Directory</h4>
            <p className={typography.small}>
              Optional working directory used when this agent opens terminal sessions or executes shell-based tools
            </p>
            <input
              type="text"
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed"
              value={formData.startDirectory}
              onChange={e => onFormChange('startDirectory', e.target.value)}
              placeholder="~/Projects/my-app"
              disabled={item?.isDefault || false}
            />
          </div>

          {/* Categories */}
          <div className="mb-6">
            <h4 className={typography.subsectionHeader}>Categories</h4>
            <p className={typography.small}>
              Add categories to help organize and find this agent
            </p>
            <input
              type="text"
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed"
              value={formData.categories.join(', ')}
              onChange={e => onFormChange('categories', e.target.value.split(',').map(c => c.trim()).filter(Boolean))}
              placeholder="Enter categories separated by commas..."
              disabled={item?.isDefault || false}
            />
          </div>
        </div>

      </div>
    </div>
  );
}
