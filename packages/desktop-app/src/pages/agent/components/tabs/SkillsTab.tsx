import { useMemo, useState } from 'react';

import { Save } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import type { Agent } from '../../../../stores/agentStore';

export interface AgentSkillOption {
  id: string;
  name: string;
  description?: string;
  kind?: 'website' | 'app' | 'general';
  website?: string;
  appId?: string;
  appDisplayName?: string;
  actions?: Array<{
    id?: string;
    name: string;
    displayName?: string;
    description?: string;
    content?: string;
  }>;
}

interface SkillsTabProps {
  item: Agent;
  readOnly?: boolean;
  skills: AgentSkillOption[];
  linkedSkillIds: string[];
  savedSkillIds: string[];
  loading: boolean;
  saving: boolean;
  error: string | null;
  onToggleSkill: (skillId: string) => void;
  onSave: () => void;
}

export function SkillsTab({
  item: _item,
  readOnly = false,
  skills,
  linkedSkillIds,
  savedSkillIds,
  loading,
  saving,
  error,
  onToggleSkill,
  onSave,
}: SkillsTabProps) {
  const [searchQuery, setSearchQuery] = useState('');

  const isDirty = useMemo(() => {
    const left = [...linkedSkillIds].sort().join('|');
    const right = [...savedSkillIds].sort().join('|');
    return left !== right;
  }, [linkedSkillIds, savedSkillIds]);

  const filteredSkills = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return skills;
    }
    return skills.filter(skill => {
      const actionText = Array.isArray(skill.actions)
        ? skill.actions
            .map(action =>
              [action.name, action.description, action.content].filter(Boolean).join(' ')
            )
            .join(' ')
        : '';
      const text = [
        skill.name,
        skill.description,
        skill.kind,
        skill.website,
        skill.appId,
        actionText,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return text.includes(query);
    });
  }, [searchQuery, skills]);

  const getSkillSubtitle = (skill: AgentSkillOption): string => {
    if (skill.description?.trim()) {
      return skill.description.trim();
    }
    if (skill.kind === 'website' && skill.website?.trim()) {
      return `Website: ${skill.website.trim()}`;
    }
    if (skill.kind === 'app' && skill.appId?.trim()) {
      if (skill.appDisplayName?.trim()) {
        return `App: ${skill.appDisplayName.trim()} (${skill.appId.trim()})`;
      }
      return `App: ${skill.appId.trim()}`;
    }
    return 'No description';
  };

  const getActionSummary = (skill: AgentSkillOption): string => {
    const actions = Array.isArray(skill.actions) ? skill.actions : [];
    if (actions.length === 0) {
      return '';
    }
    const labels = Array.from(
      new Set(
        actions
          .slice(0, 2)
          .map(action => (action.displayName || action.name || '').trim())
          .filter(Boolean)
      )
    );
    if (labels.length === 0) {
      return '';
    }
    return `Actions: ${labels.join(' · ')}`;
  };

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Skills"
        description="Attach global skills this agent should receive as recommended guidance."
        headerRight={
          <button
            type="button"
            onClick={onSave}
            disabled={saving || !isDirty || readOnly}
            className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-60"
          >
            <Save className="h-3.5 w-3.5" />
            Save
          </button>
        }
      >
        <div className="space-y-3">
          <input
            value={searchQuery}
            onChange={event => setSearchQuery(event.target.value)}
            placeholder="Search skills"
            className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
          />

          {loading ? (
            <div className="rounded-lg border border-slate-700/70 bg-slate-950/50 p-4 text-sm text-slate-400">
              Loading skills...
            </div>
          ) : error ? (
            <div className="rounded-lg border border-rose-700/70 bg-rose-950/30 p-4 text-sm text-rose-200">
              {error}
            </div>
          ) : filteredSkills.length === 0 ? (
            <div className="rounded-lg border border-slate-700/70 bg-slate-950/50 p-4 text-sm text-slate-400">
              No skills found.
            </div>
          ) : (
            <div className="max-h-[440px] space-y-2 overflow-y-auto rounded-lg border border-slate-700/70 bg-slate-950/50 p-3">
              {filteredSkills.map(skill => {
                const checked = linkedSkillIds.includes(skill.id);
                const subtitle = getSkillSubtitle(skill);
                const actionSummary = getActionSummary(skill);
                return (
                  <label
                    key={skill.id}
                    className="flex cursor-pointer items-start gap-3 rounded-md border border-slate-800/80 bg-slate-900/40 px-3 py-2 hover:border-slate-600"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        if (!readOnly) {
                          onToggleSkill(skill.id);
                        }
                      }}
                      disabled={readOnly}
                      className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-100">{skill.name}</p>
                      <p className="line-clamp-2 text-xs text-slate-400">{subtitle}</p>
                      {actionSummary ? (
                        <p className="line-clamp-1 text-[11px] text-slate-500">{actionSummary}</p>
                      ) : null}
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      </DetailSectionCard>
    </div>
  );
}
