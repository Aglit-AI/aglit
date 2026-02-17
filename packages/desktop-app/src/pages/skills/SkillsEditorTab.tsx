import { Plus, Trash2 } from 'lucide-react';

import { DetailSectionCard } from '../../components/DetailSectionCard';

export type SkillKind = 'website' | 'app' | 'general';

export interface SkillActionDraft {
  id: string;
  name: string;
  description: string;
  content: string;
  tagsInput: string;
}

export interface SkillDraft {
  name: string;
  description: string;
  kind: SkillKind;
  website: string;
  appId: string;
  tagsInput: string;
  content: string;
  actions: SkillActionDraft[];
  agentIds: string[];
}

interface SkillsTabItem {
  skill: {
    createdAt?: string;
  };
}

interface SkillsBaseTabProps {
  draft: SkillDraft;
}

interface SkillsDetailsTabProps extends SkillsBaseTabProps {
  item: SkillsTabItem;
  onDraftChange: (updates: Partial<SkillDraft>) => void;
}

interface SkillsActionsTabProps extends SkillsBaseTabProps {
  onActionChange: (actionId: string, updates: Partial<SkillActionDraft>) => void;
  onAddAction: () => void;
  onRemoveAction: (actionId: string) => void;
}

interface SkillsNotesTabProps extends SkillsBaseTabProps {
  onDraftChange: (updates: Partial<SkillDraft>) => void;
}

interface SkillsAgentsTabProps extends SkillsBaseTabProps {
  sortedAgents: Array<{ id: string; name: string }>;
  onToggleAgentLink: (agentId: string) => void;
}

const formatDate = (value?: string): string => {
  if (!value) {
    return 'Never';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Never';
  }
  return date.toLocaleString();
};

export function SkillsDetailsTab({ item, draft, onDraftChange }: SkillsDetailsTabProps) {
  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard title="Details" description="Skill metadata and scope.">
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block md:col-span-2">
            <span className="mb-1 block text-xs text-slate-300">Name</span>
            <input
              value={draft.name}
              onChange={event => onDraftChange({ name: event.target.value })}
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </label>

          <label className="block md:col-span-2">
            <span className="mb-1 block text-xs text-slate-300">Description</span>
            <input
              value={draft.description}
              onChange={event => onDraftChange({ description: event.target.value })}
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-xs text-slate-300">Kind</span>
            <select
              value={draft.kind}
              onChange={event => onDraftChange({ kind: event.target.value as SkillKind })}
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              <option value="general">General</option>
              <option value="website">Website</option>
              <option value="app">App</option>
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block text-xs text-slate-300">Website</span>
            <input
              value={draft.website}
              onChange={event => onDraftChange({ website: event.target.value })}
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-xs text-slate-300">App ID</span>
            <input
              value={draft.appId}
              onChange={event => onDraftChange({ appId: event.target.value })}
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-xs text-slate-300">Tags</span>
            <input
              value={draft.tagsInput}
              onChange={event => onDraftChange({ tagsInput: event.target.value })}
              placeholder="meshy, image-editing, upload"
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </label>
        </div>
      </DetailSectionCard>

      <div className="text-[11px] text-slate-500">Created {formatDate(item.skill.createdAt)}</div>
    </div>
  );
}

export function SkillsActionsTab({
  draft,
  onActionChange,
  onAddAction,
  onRemoveAction,
}: SkillsActionsTabProps) {
  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title="Actions"
        description="Define individual actions so search and recommendations can target exact workflows."
        headerRight={
          <button
            type="button"
            onClick={onAddAction}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 hover:border-slate-500"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Action
          </button>
        }
      >
        {draft.actions.length === 0 ? (
          <div className="rounded-lg border border-slate-700/70 bg-slate-950/40 p-3 text-xs text-slate-400">
            No actions yet. Add at least one action workflow.
          </div>
        ) : (
          <div className="space-y-3">
            {draft.actions.map((action, index) => (
              <div
                key={action.id}
                className="rounded-lg border border-slate-700/70 bg-slate-950/40 p-3"
              >
                <div className="mb-2 flex items-center gap-2">
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                    Action {index + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveAction(action.id)}
                    className="ml-auto inline-flex items-center gap-1 rounded-md border border-rose-800/70 bg-rose-900/30 px-2 py-0.5 text-[11px] text-rose-200 hover:border-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove
                  </button>
                </div>

                <div className="grid gap-3 md:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block text-xs text-slate-300">Action Name</span>
                    <input
                      value={action.name}
                      onChange={event => onActionChange(action.id, { name: event.target.value })}
                      placeholder="create_3d_from_image"
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs text-slate-300">Action Tags</span>
                    <input
                      value={action.tagsInput}
                      onChange={event =>
                        onActionChange(action.id, { tagsInput: event.target.value })
                      }
                      placeholder="upload, generate, download"
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                    />
                  </label>

                  <label className="block md:col-span-2">
                    <span className="mb-1 block text-xs text-slate-300">Action Description</span>
                    <input
                      value={action.description}
                      onChange={event =>
                        onActionChange(action.id, { description: event.target.value })
                      }
                      placeholder="Uploads an image and generates a textured 3D model"
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                    />
                  </label>

                  <label className="block md:col-span-2">
                    <span className="mb-1 block text-xs text-slate-300">Action Steps</span>
                    <textarea
                      value={action.content}
                      onChange={event => onActionChange(action.id, { content: event.target.value })}
                      placeholder="1. p1_browser navigate https://www.meshy.ai/workspace\n2. p1_browser select_file ..."
                      className="min-h-[140px] w-full resize-y rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>
        )}
      </DetailSectionCard>
    </div>
  );
}

export function SkillsNotesTab({ draft, onDraftChange }: SkillsNotesTabProps) {
  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title="Notes"
        description="Optional top-level context shared by all actions."
      >
        <textarea
          value={draft.content}
          onChange={event => onDraftChange({ content: event.target.value })}
          className="min-h-[140px] w-full resize-y rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
        />
      </DetailSectionCard>
    </div>
  );
}

export function SkillsLinkedAgentsTab({
  draft,
  sortedAgents,
  onToggleAgentLink,
}: SkillsAgentsTabProps) {
  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title="Agents"
        description="Agents linked here receive this skill for recommendation and macro injection."
      >
        <div className="grid gap-1 md:grid-cols-2">
          {sortedAgents.map(agent => {
            const checked = draft.agentIds.includes(agent.id);
            return (
              <label
                key={agent.id}
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs text-slate-200 hover:bg-slate-900"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggleAgentLink(agent.id)}
                  className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900"
                />
                <span className="truncate">{agent.name || agent.id}</span>
              </label>
            );
          })}
        </div>
      </DetailSectionCard>
    </div>
  );
}
